import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import yazl from "yazl";
import { cleanDescription, htmlToText } from "./html.ts";
import { describe, HttpError } from "./http.ts";
import { FileNamer, makeThumbnail, prepareImage } from "./images.ts";
import { notFound, openStore, type ScrapeOptions, type Store } from "./scrape.ts";
import { finishZip, type Row, toWooCommerceCsv, writeWorkbook } from "./sheets.ts";
import { type Product, StoreError } from "./types.ts";

const IMAGES_PER_FOLDER = 250;
const MAX_FAILURES_IN_A_ROW = 10;

export interface ExportOptions extends Omit<ScrapeOptions, "warn"> {
  /** Folder that receives the ZIP. */
  outputDir: string;
  limit: number;
  onProgress?: (progress: Progress) => void;
}

export interface Progress {
  /** Products this export will include; null if unknown. */
  total: number | null;
  /** Products in the whole store; null if unknown. */
  storeTotal: number | null;
  products: number;
  images: number;
  failedImages: number;
  current: string | null;
  /** Photo of the product just finished. */
  thumbnail: Buffer | null;
  packing: boolean;
}

export interface ExportResult {
  path: string;
  fileName: string;
  bytes: number;
  products: number;
  images: number;
  currency: string | null;
  problems: string[];
  /** Why the export ended before the last product, if it did. */
  endedEarly: "stopped" | "store" | null;
}

/**
 * Exports a store to a ZIP. If it is stopped or the store fails part-way,
 * the products finished so far are still packed.
 */
export async function exportStore(url: URL, options: ExportOptions): Promise<ExportResult> {
  const problems: string[] = [];
  const store = await openStore(url, { ...options, warn: (m) => problems.push(m) });
  await mkdir(options.outputDir, { recursive: true });
  const workDir = await mkdtemp(join(options.outputDir, ".work-"));
  try {
    return await new Exporter(store, options, workDir, problems).run();
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

class Exporter {
  private readonly rows: Row[] = [];
  private readonly files: string[] = [];
  private readonly namer = new FileNamer();
  private failedImages = 0;
  private failuresInARow = 0;
  private readonly store: Store;
  private readonly options: ExportOptions;
  private readonly workDir: string;
  private readonly problems: string[];

  constructor(store: Store, options: ExportOptions, workDir: string, problems: string[]) {
    this.store = store;
    this.options = options;
    this.workDir = workDir;
    this.problems = problems;
  }

  async run(): Promise<ExportResult> {
    const { limit, signal } = this.options;
    let endedEarly: ExportResult["endedEarly"] = null;
    this.report(null);
    try {
      for await (const product of this.store.products) {
        this.report(product.title);
        const thumbnail = await this.addProduct(product);
        this.report(product.title, thumbnail);
        if (this.rows.length >= limit) break;
      }
    } catch (error) {
      if (!signal?.aborted && isDiskError(error)) throw error;
      // Products that lost every photo to the same outage are not finished.
      while (!signal?.aborted && this.rows.at(-1)?.images.length === 0) this.rows.pop();
      if (this.rows.length === 0) {
        signal?.throwIfAborted();
        throw error instanceof StoreError ? error : new StoreError("unreachable", describe(error));
      }
      endedEarly = signal?.aborted ? "stopped" : "store";
      if (endedEarly === "store") this.problems.push(`The store stopped responding: ${describe(error)}`);
    }
    if (this.rows.length === 0) throw notFound(this.store.client);
    this.report(null, null, true);
    return this.pack(endedEarly);
  }

  private async addProduct(product: Product): Promise<Buffer | null> {
    const prefix = this.namer.prefix(product.title);
    const images: string[] = [];
    let thumbnail: Buffer | null = null;
    for (const url of new Set(product.images)) {
      try {
        const raw = await this.store.client.getImage(url);
        const { data, extension } = await prepareImage(raw);
        const thumb: Buffer = thumbnail ?? (await makeThumbnail(data));
        const name = `${prefix}-${images.length + 1}.${extension}`;
        await writeFile(join(this.workDir, name), data);
        thumbnail = thumb;
        images.push(name);
        this.failuresInARow = 0;
      } catch (error) {
        this.options.signal?.throwIfAborted();
        if (isDiskError(error)) throw error;
        this.failedImages++;
        const reason = error instanceof HttpError ? `HTTP ${error.status}` : describe(error);
        this.problems.push(`Image not saved for "${product.title}": ${url} (${reason})`);
        if (++this.failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          throw new StoreError("unreachable", `${this.failuresInARow} images in a row failed`);
        }
      }
    }
    if (images.length === 0) this.problems.push(`No photo for "${product.title}": ${product.url}`);
    if (product.price === null) this.problems.push(`No price for "${product.title}": ${product.url}`);

    const thumbnailPath = join(this.workDir, `${this.rows.length}.thumb`);
    if (thumbnail) await writeFile(thumbnailPath, thumbnail);
    this.files.push(...images);
    this.rows.push({
      sku: `${this.store.name.split(".")[0]}-${product.id}`,
      title: product.title,
      descriptionHtml: cleanDescription(product.descriptionHtml),
      descriptionText: htmlToText(product.descriptionHtml),
      price: product.price,
      currency: product.currency,
      images,
      thumbnail: thumbnail ? thumbnailPath : null,
    });
    return thumbnail;
  }

  private async pack(endedEarly: ExportResult["endedEarly"]): Promise<ExportResult> {
    const workbook = join(this.workDir, "products.xlsx");
    await writeWorkbook(workbook, this.rows);
    const zip = new yazl.ZipFile();
    zip.addFile(workbook, "products.xlsx", { compress: false });
    zip.addBuffer(Buffer.from(toWooCommerceCsv(this.rows)), "woocommerce-import.csv");
    if (this.problems.length) {
      zip.addBuffer(Buffer.from(this.problems.join("\r\n") + "\r\n"), "problems.txt");
    }
    this.files.forEach((name, i) => {
      const folder = String(Math.floor(i / IMAGES_PER_FOLDER) + 1).padStart(2, "0");
      zip.addFile(join(this.workDir, name), `images-${folder}/${name}`, { compress: false });
    });

    const { path, fileName } = await this.freeName();
    try {
      await finishZip(zip, path);
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    return {
      path,
      fileName,
      bytes: (await stat(path)).size,
      products: this.rows.length,
      images: this.files.length,
      currency: this.rows.find((r) => r.currency)?.currency ?? null,
      problems: this.problems,
      endedEarly,
    };
  }

  /** Never overwrites an earlier export. */
  private async freeName() {
    const day = new Date().toLocaleDateString("sv"); // YYYY-MM-DD, local time
    const base = `${this.store.name.replace(/[^a-z0-9.-]/gi, "-")}-${day}`;
    for (let n = 1; ; n++) {
      const fileName = `${base}${n > 1 ? `-${n}` : ""}.zip`;
      const path = join(this.options.outputDir, fileName);
      const exists = await stat(path).then(() => true, () => false);
      if (!exists) return { path, fileName };
    }
  }

  private report(current: string | null, thumbnail: Buffer | null = null, packing = false): void {
    const { total } = this.store;
    const { limit } = this.options;
    this.options.onProgress?.({
      total: total === null ? (Number.isFinite(limit) ? limit : null) : Math.min(total, limit),
      storeTotal: total,
      products: this.rows.length,
      images: this.files.length,
      failedImages: this.failedImages,
      current,
      thumbnail,
      packing,
    });
  }
}

const isDiskError = (error: unknown) =>
  ["ENOSPC", "EACCES", "EPERM", "EROFS", "EIO", "EDQUOT", "EMFILE", "ENOENT"].includes(
    (error as NodeJS.ErrnoException)?.code ?? "",
  );
