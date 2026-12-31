import { parseSitemap } from "./html.ts";
import { isAnswer, sameSite, type StoreClient } from "./http.ts";

const PRODUCT_PATH = /\/(products?|p|dp|item|shop)\/[^/]+/i;

/** Yields likely product page URLs found through the store's sitemaps. */
export async function* discoverProductUrls(
  client: StoreClient,
  warn: (message: string) => void,
): AsyncGenerator<string> {
  const queue = client.sitemaps.length ? [...client.sitemaps] : [`${client.origin}/sitemap.xml`];
  const seenSitemaps = new Set<string>();
  const seenPages = new Set<string>();
  const others: string[] = [];

  for (let sitemap = queue.shift(); sitemap; sitemap = queue.shift()) {
    if (seenSitemaps.has(sitemap)) continue;
    seenSitemaps.add(sitemap);
    let parsed;
    try {
      parsed = parseSitemap((await client.get(sitemap)).body);
    } catch (error) {
      if (!isAnswer(error)) throw error;
      warn(`Skipped sitemap: ${(error as Error).message}`);
      continue;
    }
    // Visit product sitemaps before blog, category and other ones.
    const isProducts = (url: string) => /product/i.test(url);
    queue.unshift(...parsed.sitemaps.filter(isProducts));
    queue.push(...parsed.sitemaps.filter((url) => !isProducts(url)));

    for (const page of parsed.pages) {
      if (seenPages.has(page) || !URL.canParse(page)) continue;
      const url = new URL(page);
      if (!sameSite(url, new URL(client.origin))) continue;
      seenPages.add(page);
      if (PRODUCT_PATH.test(url.pathname)) yield page;
      else if (isProducts(sitemap)) yield page;
      else others.push(page);
    }
  }
  // Some stores use plain URLs, so try the remaining pages last.
  yield* others;
}
