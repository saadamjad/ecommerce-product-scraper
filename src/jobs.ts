import { exportStore, type ExportResult, type Progress } from "./export.ts";
import { htmlToText } from "./html.ts";
import { describe } from "./http.ts";
import { notFound, openStore } from "./scrape.ts";
import { type ErrorCode, type Product, StoreError } from "./types.ts";

export interface Settings {
  outputDir: string;
  delayMs: number;
  imageDelayMs: number;
}

export interface Preview {
  url: string;
  name: string;
  total: number | null;
  /** The link was not a home page, so this covers the whole store. */
  widened: boolean;
  samples: { title: string; price: number | null; currency: string | null; image: string | null }[];
  secondsPerProduct: number;
}

type Failure = { code: ErrorCode | "internal"; detail: string };

export type Status =
  | { phase: "idle" }
  | {
      phase: "running" | "done" | "failed";
      url: string;
      name: string;
      limit: number | null;
      progress: Omit<Progress, "thumbnail"> | null;
      /** Ids of the latest product photos, oldest first. */
      photos: number[];
      secondsLeft: number | null;
      stopping: boolean;
      result: Omit<ExportResult, "path"> | null;
      error: Failure | null;
    };

const SAMPLE_SIZE = 20;
const SHOWN_SAMPLES = 3;
const PREVIEW_PAGES = 30;
const KEPT_PHOTOS = 24;
/** Typical download time per image, on top of the wait between images. */
const SECONDS_PER_IMAGE = 0.5;

/** Reads a few products so the person can confirm it is the right store. */
export async function previewStore(url: URL, settings: Settings, signal: AbortSignal): Promise<Preview> {
  const store = await openStore(url, { ...settings, maxPages: PREVIEW_PAGES, signal, warn: () => {} });
  // Feeds return many products at once; elsewhere each one is a page visit.
  const wanted = store.total === null ? SHOWN_SAMPLES : SAMPLE_SIZE;
  const products: Product[] = [];
  try {
    for await (const product of store.products) if (products.push(product) >= wanted) break;
  } catch (error) {
    signal.throwIfAborted();
    if (products.length === 0) throw new StoreError("unreachable", describe(error));
  }
  if (products.length === 0) throw notFound(store.client);
  const images = products.reduce((sum, p) => sum + p.images.length, 0) / products.length;
  return {
    url: url.href,
    name: store.name,
    total: store.total,
    widened: store.widened ?? false,
    samples: products.slice(0, SHOWN_SAMPLES).map((p) => ({
      title: p.title,
      price: p.price,
      currency: p.currency,
      image: p.images[0] ?? null,
    })),
    secondsPerProduct: images * (settings.imageDelayMs / 1000 + SECONDS_PER_IMAGE),
  };
}

/** Runs one export at a time, independently of any open browser tab. */
export class JobRunner {
  private status: Status = { phase: "idle" };
  private readonly settings: Settings;
  private photos = new Map<number, Buffer>();
  private controller = new AbortController();
  private finished: Promise<void> = Promise.resolve();
  private path: string | null = null;

  constructor(settings: Settings) {
    this.settings = settings;
  }

  get running(): boolean {
    return this.status.phase === "running";
  }

  get download(): { path: string; fileName: string } | null {
    const result = this.status.phase === "done" ? this.status.result : null;
    return this.path && result ? { path: this.path, fileName: result.fileName } : null;
  }

  getStatus(): Status {
    return this.status;
  }

  getPhoto(id: number): Buffer | undefined {
    return this.photos.get(id);
  }

  start(url: URL, limit: number | null): void {
    if (this.running) throw new Error("An export is already running");
    this.photos = new Map();
    this.path = null;
    this.controller = new AbortController();
    const status: Status = {
      phase: "running", url: url.href, name: url.host.replace(/^www\./, ""), limit,
      progress: null, photos: [], secondsLeft: null, stopping: false, result: null, error: null,
    };
    this.status = status;
    let firstProductAt = 0;

    this.finished = exportStore(url, {
      ...this.settings,
      limit: limit ?? Infinity,
      maxPages: 5000,
      signal: this.controller.signal,
      onProgress: ({ thumbnail, ...progress }) => {
        status.progress = progress;
        if (thumbnail) {
          this.photos.set(progress.products, thumbnail);
          if (this.photos.size > KEPT_PHOTOS) this.photos.delete(this.photos.keys().next().value!);
          status.photos = [...this.photos.keys()];
        }
        firstProductAt ||= Date.now();
        // Early estimates jump around too much to be useful.
        if (progress.total !== null && progress.products >= 3) {
          const each = (Date.now() - firstProductAt) / progress.products;
          status.secondsLeft = Math.round((each * (progress.total - progress.products)) / 1000);
        }
      },
    }).then(
      ({ path, ...result }) => {
        this.path = path;
        status.result = result;
        status.phase = "done";
      },
      (error) => {
        if (this.controller.signal.aborted) {
          this.status = { phase: "idle" }; // Stopped before anything was finished.
          return;
        }
        const code = error instanceof StoreError ? error.code : "internal";
        if (code === "internal") console.error(error);
        status.error = { code, detail: htmlToText(describe(error)) };
        status.phase = "failed";
      },
    );
  }

  /** Ends the export; products finished so far are still packed. */
  stop(): Promise<void> {
    if (this.status.phase === "running") this.status.stopping = true;
    this.controller.abort();
    return this.finished;
  }

  /** Clears a finished export from the page. The ZIP stays on disk. */
  reset(): void {
    if (!this.running) this.status = { phase: "idle" };
  }
}
