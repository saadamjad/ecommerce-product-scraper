import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import robotsParser from "robots-parser";
import { StoreError } from "./types.ts";

const USER_AGENT = "ProductScraper/0.1";
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const BLOCKED_STATUSES = new Set([401, 403, 429]);
const MAX_RETRY_WAIT_MS = 60_000;
const MAX_PAGE_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
  }
}

export class RobotsError extends Error {}

export interface ClientOptions {
  /** Minimum wait between page requests. */
  delayMs: number;
  /** Minimum wait between image requests. */
  imageDelayMs: number;
  signal?: AbortSignal;
}

export interface Page {
  url: string;
  body: string;
  headers: Headers;
}

/** A polite client for one store: one request at a time, robots.txt obeyed. */
export class StoreClient {
  readonly origin: string;
  readonly sitemaps: string[];
  /** Set once the store has refused a request, to explain an empty result. */
  refused = false;
  private readonly robots: ReturnType<typeof robotsParser>;
  private readonly crawlDelayMs: number;
  private readonly options: ClientOptions;
  private lastRequest = Date.now();

  private constructor(origin: string, robotsTxt: string, options: ClientOptions) {
    this.origin = origin;
    this.options = options;
    this.robots = robotsParser(`${origin}/robots.txt`, robotsTxt);
    this.sitemaps = this.robots.getSitemaps();
    this.crawlDelayMs = (this.robots.getCrawlDelay(USER_AGENT) ?? 0) * 1000;
  }

  static async connect(url: URL, options: ClientOptions): Promise<StoreClient> {
    let res: Response;
    let body: string;
    try {
      res = await request(`${url.origin}/robots.txt`, options.signal);
      body = (await readBody(res, MAX_PAGE_BYTES)).toString("utf8");
    } catch (error) {
      options.signal?.throwIfAborted();
      throw new StoreError("unreachable", `Could not reach ${url.host}: ${describe(error)}`);
    }
    if (res.status === 429) throw new StoreError("blocked", `HTTP 429 from ${url.host}`);
    // A 4xx means there are no rules. A 5xx means we cannot know them.
    if (res.status >= 500) throw new StoreError("unreachable", `HTTP ${res.status} from ${url.host}`);
    const final = new URL(res.url || url);
    const origin = sameSite(final, url) ? final.origin : url.origin;
    return new StoreClient(origin, res.ok ? body : "", options);
  }

  get signal(): AbortSignal | undefined {
    return this.options.signal;
  }

  async get(url: string): Promise<Page> {
    if (!sameSite(new URL(url), new URL(this.origin))) {
      throw new Error(`Refusing to leave the store: ${url}`);
    }
    this.checkRobots(url);
    return this.paced(Math.max(this.options.delayMs, this.crawlDelayMs), async () => {
      const res = await request(url, this.signal);
      this.checkStatus(res, url);
      const bytes = await readBody(res, MAX_PAGE_BYTES);
      const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
      const body = gzipped ? gunzipSync(bytes, { maxOutputLength: MAX_PAGE_BYTES }) : bytes;
      return { url: res.url || url, body: body.toString("utf8"), headers: res.headers };
    });
  }

  /** Images may live on another host, but never on the user's own network. */
  async getImage(url: string): Promise<Buffer> {
    const store = new URL(this.origin);
    const own = sameSite(new URL(url), store);
    if (own) this.checkRobots(url);
    const delay = Math.max(this.options.imageDelayMs, own ? this.crawlDelayMs : 0);
    return this.paced(delay, async () => {
      let target = new URL(url);
      for (let hop = 0; hop < 5; hop++) {
        if (!/^https?:$/.test(target.protocol)) throw new Error("Unsupported image address");
        if (!sameSite(target, store)) await assertPublic(target.hostname);
        const res = await request(target.href, this.signal, "manual");
        const location = res.status >= 300 && res.status < 400 && res.headers.get("location");
        if (!location) {
          this.checkStatus(res, url);
          return readBody(res, MAX_IMAGE_BYTES);
        }
        await res.body?.cancel();
        target = new URL(location, target);
      }
      throw new Error("Too many redirects");
    });
  }

  private checkRobots(url: string): void {
    if (this.robots.isAllowed(url, USER_AGENT) !== false) return;
    this.refused = true;
    throw new RobotsError(`robots.txt disallows ${url}`);
  }

  private checkStatus(res: Response, url: string): void {
    if (res.ok) return;
    if (BLOCKED_STATUSES.has(res.status)) this.refused = true;
    void res.body?.cancel().catch(() => {});
    throw new HttpError(res.status, url);
  }

  private async paced<T>(delayMs: number, task: () => Promise<T>): Promise<T> {
    await sleep(Math.max(0, this.lastRequest + delayMs - Date.now()), null, { signal: this.signal });
    try {
      return await task();
    } finally {
      this.lastRequest = Date.now();
    }
  }
}

async function request(
  url: string,
  signal?: AbortSignal,
  redirect: "follow" | "manual" = "follow",
  attempts = 3,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let retryAfter = NaN;
    try {
      const timeout = AbortSignal.timeout(30_000);
      const res = await fetch(url, {
        headers: { "user-agent": USER_AGENT },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect,
      });
      if (!RETRY_STATUSES.has(res.status) || attempt >= attempts) return res;
      retryAfter = Number(res.headers.get("retry-after") ?? NaN) * 1000;
      // Never retry sooner than the store asked; give up if that is too long.
      if (retryAfter > MAX_RETRY_WAIT_MS) return res;
      await res.body?.cancel();
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt >= attempts) throw error;
    }
    const wait = Number.isNaN(retryAfter) ? 1000 * 2 ** (attempt - 1) : Math.max(0, retryAfter);
    await sleep(wait, null, { signal });
  }
}

async function readBody(res: Response, maxBytes: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`Larger than ${maxBytes / 1024 / 1024} MB`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const privateRanges = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3],
] as const) privateRanges.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) privateRanges.addSubnet(net, prefix, "ipv6");

async function assertPublic(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  for (const { address } of addresses) {
    if (privateRanges.check(address, isIP(address) === 6 ? "ipv6" : "ipv4")) {
      throw new Error("Image is on a private network address");
    }
  }
}

/** Same host, ignoring a leading "www.". */
export function sameSite(a: URL, b: URL): boolean {
  const host = (u: URL) => u.host.replace(/^www\./, "");
  return host(a) === host(b);
}

/** fetch hides the useful part of a network error in `cause`. */
export function describe(error: unknown): string {
  const { message, cause } = error as Error;
  return cause instanceof Error && cause.message ? cause.message : message;
}

/** True when the store answered, so the failure is about this address only. */
export function isAnswer(error: unknown): boolean {
  return error instanceof HttpError || error instanceof RobotsError || error instanceof SyntaxError;
}
