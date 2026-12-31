import { decodeText, htmlToText } from "./html.ts";
import { isAnswer, type Page, type StoreClient } from "./http.ts";
import type { Catalog } from "./scrape.ts";
import type { Product } from "./types.ts";

const PAGE_SIZE = 100;

export interface WooProduct {
  id: number;
  name: string;
  permalink: string;
  description?: string;
  short_description?: string;
  prices?: { price?: string; currency_code?: string; currency_minor_unit?: number };
  images?: { src: string }[];
}

/** Returns null when the store has no public WooCommerce product feed. */
export async function openWooCommerce(client: StoreClient): Promise<Catalog | null> {
  let first: Page;
  let batch: WooProduct[] | null;
  try {
    first = await fetchPage(client, 1);
    batch = parse(first);
  } catch (error) {
    if (isAnswer(error)) return null;
    throw error;
  }
  if (!batch) return null;
  const count = (name: string) => Number(first.headers.get(name) ?? NaN);
  const pages = count("x-wp-totalpages");
  const total = count("x-wp-total");

  async function* products(): AsyncGenerator<Product> {
    let current = batch!;
    for (let page = 1; ; page++) {
      for (const p of current) yield mapWooProduct(p);
      if (Number.isNaN(pages) ? current.length < PAGE_SIZE : page >= pages) return;
      const next = parse(await fetchPage(client, page + 1));
      if (!next) throw new Error(`Product feed stopped at page ${page + 1}`);
      current = next;
    }
  }
  return { total: Number.isNaN(total) ? null : total, products: products() };
}

const fetchPage = (client: StoreClient, page: number) =>
  client.get(`${client.origin}/wp-json/wc/store/v1/products?per_page=${PAGE_SIZE}&page=${page}`);

function parse(page: Page): WooProduct[] | null {
  const data = JSON.parse(page.body);
  return Array.isArray(data) ? data : null;
}

export function mapWooProduct(p: WooProduct): Product {
  const { price, currency_code, currency_minor_unit = 2 } = p.prices ?? {};
  const amount = price ? Number(price) : NaN;
  return {
    id: String(p.id),
    url: p.permalink,
    title: decodeText(p.name),
    descriptionHtml: (htmlToText(p.description) ? p.description : p.short_description) ?? "",
    price: Number.isFinite(amount) ? amount / 10 ** currency_minor_unit : null,
    currency: currency_code ?? null,
    images: (p.images ?? []).map((i) => i.src),
  };
}
