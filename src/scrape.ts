import { type ClientOptions, isAnswer, StoreClient } from "./http.ts";
import { parseProductPage } from "./page.ts";
import { openShopify } from "./shopify.ts";
import { discoverProductUrls } from "./sitemap.ts";
import { type Product, StoreError } from "./types.ts";
import { openWooCommerce } from "./woocommerce.ts";

export interface Catalog {
  /** null when the store does not say how many products it has. */
  total: number | null;
  products: AsyncGenerator<Product>;
  /** True when the link was some other page, so the whole store is used instead. */
  widened?: boolean;
}

export interface Store extends Catalog {
  client: StoreClient;
  /** Host name without "www.". */
  name: string;
}

export interface ScrapeOptions extends ClientOptions {
  /** Pages to try on stores without a product feed. */
  maxPages: number;
  warn: (message: string) => void;
}

/** Turns what a person typed into a store address, or null. */
export function parseStoreUrl(input: string): URL | null {
  const text = input.trim();
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full);
  const plausible = url.hostname.includes(".") || url.hostname === "localhost";
  return /^https?:$/.test(url.protocol) && plausible && !url.username ? url : null;
}

/** Opens a Shopify collection, a single product page, or (from any other page) the whole store. */
export async function openStore(url: URL, options: ScrapeOptions): Promise<Store> {
  const client = await StoreClient.connect(url, options);
  const name = url.host.replace(/^www\./, "");
  const catalog = await openCatalog(client, url, options).catch((error) => {
    options.signal?.throwIfAborted();
    if (error instanceof StoreError) throw error;
    throw isAnswer(error) ? notFound(client) : new StoreError("unreachable", error.message);
  });
  return { ...catalog, client, name, products: unique(catalog.products) };
}

/** The error for a store that yielded nothing. */
export function notFound(client: StoreClient): StoreError {
  return client.refused
    ? new StoreError("blocked", `${client.origin} refused access`)
    : new StoreError("no-products", `No product data found on ${client.origin}`);
}

async function openCatalog(client: StoreClient, url: URL, options: ScrapeOptions): Promise<Catalog> {
  const isCollection = /\/collections\/[^/]+\/?$/.test(url.pathname);
  if (url.pathname !== "/" && !isCollection) {
    const product = await readProduct(client, client.origin + url.pathname + url.search);
    if (product) return { total: 1, products: (async function* () { yield product; })() };
    // A shop, category or other page: use the store it belongs to.
    return { ...(await openCatalog(client, new URL("/", url), options)), widened: true };
  }
  const feed =
    (await openShopify(client, url.pathname)) ?? (isCollection ? null : await openWooCommerce(client));
  if (feed) return feed;
  if (isCollection) throw notFound(client);
  return { total: null, products: crawl(client, options) };
}

/** Returns null when the page is missing or is not a product. */
async function readProduct(client: StoreClient, pageUrl: string): Promise<Product | null> {
  try {
    const page = await client.get(pageUrl);
    return parseProductPage(page.body, page.url);
  } catch (error) {
    if (isAnswer(error)) return null;
    throw error;
  }
}

async function* crawl(client: StoreClient, options: ScrapeOptions): AsyncGenerator<Product> {
  let visited = 0;
  for await (const pageUrl of discoverProductUrls(client, options.warn)) {
    if (visited++ >= options.maxPages) {
      options.warn(`Stopped looking after ${options.maxPages} pages; there may be more products`);
      return;
    }
    let product: Product | null;
    try {
      const page = await client.get(pageUrl);
      product = parseProductPage(page.body, page.url);
    } catch (error) {
      if (!isAnswer(error)) throw error;
      options.warn(`Skipped page: ${(error as Error).message}`);
      continue;
    }
    if (product) yield product;
  }
}

/** Feeds can repeat a product if the store changes while we read it. */
async function* unique(products: AsyncGenerator<Product>): AsyncGenerator<Product> {
  const seen = new Set<string>();
  for await (const product of products) {
    if (!product.title || seen.has(product.id)) continue;
    seen.add(product.id);
    yield product;
  }
}
