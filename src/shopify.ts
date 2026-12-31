import { isAnswer, type StoreClient } from "./http.ts";
import { lowest, parsePrice } from "./price.ts";
import type { Catalog } from "./scrape.ts";
import type { Product } from "./types.ts";

const PAGE_SIZE = 250;

export interface ShopifyProduct {
  id?: number;
  title: string;
  handle: string;
  body_html?: string | null;
  images?: { src: string }[];
  variants?: { price: string }[];
}

/** Returns null when the store has no Shopify product feed. */
export async function openShopify(client: StoreClient, startPath: string): Promise<Catalog | null> {
  const collection = startPath.match(/\/collections\/([^/]+)/)?.[1];
  const base = client.origin + (collection ? `/collections/${collection}` : "");
  let first: ShopifyProduct[] | null;
  try {
    first = await fetchPage(client, base, 1);
  } catch (error) {
    if (isAnswer(error)) return null; // Not Shopify, or the feed is turned off.
    throw error;
  }
  if (!first) return null;
  const currency = await fetchCurrency(client);

  async function* products(): AsyncGenerator<Product> {
    let batch = first!;
    for (let page = 1; batch.length > 0; page++) {
      for (const p of batch) yield mapShopifyProduct(p, client.origin, currency);
      if (batch.length < PAGE_SIZE) return;
      const next = await fetchPage(client, base, page + 1);
      if (!next) throw new Error(`Product feed stopped at page ${page + 1}`);
      batch = next;
    }
  }
  return { total: first.length < PAGE_SIZE ? first.length : null, products: products() };
}

async function fetchPage(client: StoreClient, base: string, page: number) {
  const { body } = await client.get(`${base}/products.json?limit=${PAGE_SIZE}&page=${page}`);
  const products = JSON.parse(body)?.products;
  return Array.isArray(products) ? (products as ShopifyProduct[]) : null;
}

async function fetchCurrency(client: StoreClient): Promise<string | null> {
  try {
    const { body } = await client.get(`${client.origin}/meta.json`);
    return JSON.parse(body)?.currency ?? null;
  } catch (error) {
    if (isAnswer(error)) return null;
    throw error;
  }
}

export function mapShopifyProduct(p: ShopifyProduct, origin: string, currency: string | null): Product {
  return {
    id: String(p.id ?? p.handle),
    url: `${origin}/products/${p.handle}`,
    title: p.title.trim(),
    descriptionHtml: p.body_html ?? "",
    price: lowest((p.variants ?? []).map((v) => parsePrice(v.price))),
    currency,
    images: (p.images ?? []).map((i) => i.src),
  };
}
