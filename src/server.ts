#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe } from "./http.ts";
import { JobRunner, previewStore, type Settings } from "./jobs.ts";
import { parseStoreUrl } from "./scrape.ts";
import { StoreError } from "./types.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FILES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html"],
  "/app.css": ["app.css", "text/css"],
  "/app.js": ["app.js", "text/javascript"],
};
const HEADERS = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data: http: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
};

class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function createApp(jobs: JobRunner, settings: Settings): Server {
  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.destroyed) return void res.destroy();
      if (error instanceof RequestError) return json(res, error.status, { code: error.code });
      if (error instanceof StoreError) return json(res, 422, { code: error.code, detail: error.message });
      console.error(error);
      json(res, 500, { code: "internal", detail: describe(error) });
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Only this page may talk to the app, not other sites open in the browser.
    const { port } = server.address() as AddressInfo;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const { host = "", origin } = req.headers;
    if (!hosts.includes(host) || (origin && origin !== `http://${host}`)) {
      throw new RequestError(403, "forbidden");
    }
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (req.method === "GET" || req.method === "HEAD") {
      const file = FILES[path];
      if (file) return send(res, 200, `${file[1]}; charset=utf-8`, await readFile(join(ROOT, "public", file[0])));
      if (path === "/api/status") return json(res, 200, jobs.getStatus());
      if (path === "/api/download") return download(res, req.method === "HEAD");
      const photo = path.match(/^\/api\/photos\/(\d+)$/)?.[1];
      const image = photo && jobs.getPhoto(Number(photo));
      if (image) return send(res, 200, "image/jpeg", image);
    }
    if (req.method === "POST") {
      const body = await readJson(req);
      if (path === "/api/check") {
        const gone = new AbortController();
        res.on("close", () => gone.abort());
        return json(res, 200, await previewStore(storeUrl(body), settings, gone.signal));
      }
      if (path === "/api/start") {
        const { limit = null } = body;
        if (limit !== null && (!Number.isInteger(limit) || (limit as number) < 1)) {
          throw new RequestError(400, "bad-request");
        }
        const url = storeUrl(body);
        if (jobs.running) throw new RequestError(409, "busy");
        jobs.start(url, limit as number | null);
        return json(res, 200, jobs.getStatus());
      }
      if (path === "/api/stop") {
        void jobs.stop();
        return json(res, 200, jobs.getStatus());
      }
      if (path === "/api/reset") {
        jobs.reset();
        return json(res, 200, jobs.getStatus());
      }
    }
    throw new RequestError(404, "not-found");
  }

  async function download(res: ServerResponse, headOnly: boolean): Promise<void> {
    const file = jobs.download;
    const info = file && (await stat(file.path).catch(() => null));
    if (!file || !info) throw new RequestError(404, "file-missing");
    res.writeHead(200, {
      ...HEADERS,
      "content-type": "application/zip",
      "content-length": info.size,
      "content-disposition": `attachment; filename="${file.fileName}"`,
    });
    if (headOnly) return void res.end();
    await pipeline(createReadStream(file.path), res);
  }
  return server;
}

function storeUrl(body: Record<string, unknown>): URL {
  const url = typeof body.url === "string" ? parseStoreUrl(body.url) : null;
  if (!url) throw new RequestError(400, "invalid-link");
  return url;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new RequestError(415, "bad-request");
  let text = "";
  for await (const chunk of req.setEncoding("utf8")) {
    text += chunk;
    if (text.length > 10_000) throw new RequestError(413, "bad-request");
  }
  try {
    const data = JSON.parse(text);
    if (typeof data === "object" && data !== null) return data;
  } catch {
    // Reported below.
  }
  throw new RequestError(400, "bad-request");
}

function send(res: ServerResponse, status: number, type: string, body: Buffer | string): void {
  res.writeHead(status, { ...HEADERS, "content-type": type }).end(body);
}

function json(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, "application/json", JSON.stringify(data));
}

function main(): void {
  const settings = { outputDir: join(ROOT, "output"), delayMs: 1000, imageDelayMs: 300 };
  const jobs = new JobRunner(settings);
  const server = createApp(jobs, settings);
  const port = Number(process.env.PORT ?? 3000);

  server.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    console.error(`Port ${port} is already in use. If Product Exporter is already running, open http://127.0.0.1:${port}`);
    console.error(`Otherwise choose another port: PORT=${port + 1} npm start`);
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () => {
    const address = `http://127.0.0.1:${port}`;
    console.log(`Product Exporter is running at ${address}\nPress Ctrl+C to quit.`);
    if (process.env.NO_OPEN) return;
    const opener = { darwin: "open", win32: "explorer" }[process.platform as string] ?? "xdg-open";
    spawn(opener, [address], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, async () => {
      if (jobs.running) console.log("\nSaving the products finished so far. Press Ctrl+C again to quit now.");
      await jobs.stop();
      if (jobs.download) console.log(`Saved ${jobs.download.path}`);
      process.exit();
    });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
