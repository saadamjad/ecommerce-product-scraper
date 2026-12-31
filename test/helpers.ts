import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import sharp from "sharp";
import yauzl from "yauzl";

export type Route = string | Buffer | number | ((req: IncomingMessage, res: ServerResponse) => void);

/** Starts a throwaway store. Numbers are status codes; unknown paths are 404. */
export async function fakeStore(t: TestContext, routes: (origin: string) => Record<string, Route>) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    const route = routes(`http://${req.headers.host}`)[req.url!] ?? 404;
    if (typeof route === "function") route(req, res);
    else if (typeof route === "number") res.writeHead(route).end();
    else res.end(route);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`), hits };
}

export async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scraper-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export const list = (dir: string) => readdir(dir);

export const photo = (width = 40, height = 50, format: "jpeg" | "webp" = "webp") =>
  sharp({ create: { width, height, channels: 3, background: "#8a1c3b" } }).toFormat(format).toBuffer();

export async function unzip(source: string | Buffer): Promise<Map<string, Buffer>> {
  const zip = typeof source === "string" ? await yauzl.openPromise(source) : await yauzl.fromBufferPromise(source);
  const files = new Map<string, Buffer>();
  for await (const entry of zip.eachEntry()) {
    const chunks: Buffer[] = [];
    for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk as Buffer);
    files.set(entry.fileName, Buffer.concat(chunks));
  }
  return files;
}
