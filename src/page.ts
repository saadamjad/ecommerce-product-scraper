import { createHash } from "node:crypto";
import { decodeText, readPage } from "./html.ts";
import { lowest, parsePrice } from "./price.ts";
import type { Product } from "./types.ts";

type Node = Record<string, unknown>;

/** Extracts the product from a product page, or null if it isn't one. */
export function parseProductPage(html: string, pageUrl: string): Product | null {
  const { jsonLd, meta } = readPage(html);
  const nodes: Node[] = [];
  collectNodes(jsonLd, nodes);
  const node =
    nodes.find((n) => hasType(n, "ProductGroup")) ?? nodes.find((n) => hasType(n, "Product"));
  return (node && fromJsonLd(node, pageUrl)) ?? fromMetaTags(meta, pageUrl);
}

function collectNodes(value: unknown, out: Node[]): void {
  if (Array.isArray(value)) return value.forEach((v) => collectNodes(v, out));
  if (!isNode(value)) return;
  out.push(value);
  collectNodes(value["@graph"], out);
  collectNodes(value["mainEntity"], out);
}

function fromJsonLd(node: Node, pageUrl: string): Product | null {
  const title = decodeText(str(node.name) ?? "");
  if (!title) return null;
  const children = list(node.hasVariant).filter(isNode);
  const offers = [node, ...children].flatMap((n) => flattenOffers(n.offers));
  return {
    id: idFor(pageUrl),
    url: pageUrl,
    title,
    descriptionHtml: str(node.description) ?? "",
    price: lowest(offers.map(offerPrice)),
    currency: offers.map(offerCurrency).find((c) => c !== null) ?? null,
    images: imageUrls([node, ...children].flatMap((n) => list(n.image)), pageUrl),
  };
}

function fromMetaTags(meta: Map<string, string>, pageUrl: string): Product | null {
  const title = meta.get("og:title");
  const price = parsePrice(meta.get("product:price:amount") ?? meta.get("og:price:amount"));
  if (!title || (meta.get("og:type") !== "product" && price === null)) return null;
  return {
    id: idFor(pageUrl),
    url: pageUrl,
    title,
    descriptionHtml: meta.get("og:description") ?? "",
    price,
    currency: meta.get("product:price:currency") ?? meta.get("og:price:currency") ?? null,
    images: imageUrls([meta.get("og:image")], pageUrl),
  };
}

const idFor = (url: string) => createHash("sha256").update(url).digest("hex").slice(0, 12);

/** Unwraps AggregateOffer when it lists its individual offers. */
function flattenOffers(value: unknown): Node[] {
  return list(value).filter(isNode).flatMap((offer) => {
    const nested = list(offer.offers).filter(isNode);
    return nested.length ? nested : [offer];
  });
}

const priceSpec = (offer: Node) => list(offer.priceSpecification).find(isNode);
const offerPrice = (offer: Node) =>
  parsePrice(offer.price ?? offer.lowPrice ?? priceSpec(offer)?.price);
const offerCurrency = (offer: Node) =>
  str(offer.priceCurrency) ?? str(priceSpec(offer)?.priceCurrency);

function imageUrls(values: unknown[], pageUrl: string): string[] {
  const urls = values.flatMap((v) => {
    const raw = isNode(v) ? (str(v.url) ?? str(v.contentUrl)) : str(v);
    return raw && URL.canParse(raw, pageUrl) ? [new URL(raw, pageUrl).href] : [];
  });
  return [...new Set(urls)];
}

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const str = (v: unknown): string | null =>
  typeof v === "string" ? v.trim() || null : typeof v === "number" ? String(v) : null;
const hasType = (n: Node, type: string) =>
  list(n["@type"]).some((t) => typeof t === "string" && t.replace(/^.*\//, "") === type);
