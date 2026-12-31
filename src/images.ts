import sharp from "sharp";

// WordPress renames anything larger, which would break matching by file name.
const MAX_SIDE = 2560;
const EXTENSIONS: Record<string, string> = {
  jpeg: "jpg", png: "png", webp: "webp", gif: "gif", heif: "avif",
};

export interface SavedImage {
  data: Buffer;
  extension: string;
}

/** Checks that the bytes really are a photo and makes it safe to upload. */
export async function prepareImage(input: Buffer): Promise<SavedImage> {
  const { width, height, format, orientation = 1 } = await sharp(input).metadata();
  const extension = EXTENSIONS[format];
  if (!extension) throw new Error(`Unsupported image type: ${format}`);
  // WordPress also renames photos that rely on a rotation flag.
  if (Math.max(width, height) <= MAX_SIDE && orientation === 1) return { data: input, extension };
  const data = await sharp(input, { animated: format === "gif" || format === "webp" })
    .autoOrient()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .toBuffer();
  return { data, extension };
}

/** Small JPEG for Excel and the progress view; Excel cannot show WebP. */
export function makeThumbnail(input: Buffer): Promise<Buffer> {
  return sharp(input)
    .autoOrient()
    .resize(160, 160, { fit: "contain", background: "#ffffff" })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 78 })
    .toBuffer();
}

/** Gives every product its own readable, WordPress-safe file name prefix. */
export class FileNamer {
  private readonly used = new Set<string>();

  prefix(title: string): string {
    const slug =
      title
        .normalize("NFKD")
        .replace(/[\u0300-\u036f'’]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 70)
        .replace(/^-+|-+$/g, "") || "product";
    let name = slug;
    for (let n = 2; this.used.has(name); n++) name = `${slug}-v${n}`;
    this.used.add(name);
    return name;
  }
}
