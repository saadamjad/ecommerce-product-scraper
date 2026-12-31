import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { exportStore, type ExportOptions } from "../src/export.ts";
import { openStore } from "../src/scrape.ts";
import { fakeStore, list, photo, type Route, tempDir, unzip } from "./helpers.ts";

const WOO = "/wp-json/wc/store/v1/products?per_page=100&page=";
const image = await photo();
const woo = (origin: string, id: number, images = [`${origin}/${id}.webp`], name = `Jacket ${id}`) => ({
  id, name, permalink: `${origin}/product/${id}`, description: `<p>About ${id}</p>`,
  prices: { price: "15799", currency_code: "USD", currency_minor_unit: 2 },
  images: images.map((src) => ({ src })),
});
const feed = (products: unknown[], total = products.length, pages = 1): Route => (_req, res) =>
  res.writeHead(200, { "x-wp-total": total, "x-wp-totalpages": pages }).end(JSON.stringify(products));

async function run(t: TestContext, routes: (origin: string) => Record<string, Route>, extra: Partial<ExportOptions> = {}, path = "/") {
  const store = await fakeStore(t, routes);
  const outputDir = await tempDir(t);
  const options = { outputDir, limit: Infinity, maxPages: 50, delayMs: 0, imageDelayMs: 0, ...extra };
  const result = exportStore(new URL(path, store.url), options);
  return { ...store, outputDir, result };
}

const code = (code: string) => (error: { code?: string }) => error.code === code;

test("exports a WooCommerce store to a complete ZIP", async (t) => {
  const { result, outputDir } = await run(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1), woo(o, 2, [`${o}/1.webp`, `${o}/2.webp`, `${o}/2.webp`])], 3, 2),
    // Product 2 repeats, as happens when a store changes mid-export.
    [WOO + 2]: feed([woo(o, 2), woo(o, 3, [`${o}/3.webp`, `${o}/missing.webp`], "Jacket 1")], 3, 2),
    "/1.webp": image, "/2.webp": image, "/3.webp": image,
  }));
  const { path, products, images, problems, endedEarly, currency } = await result;
  assert.deepEqual([products, images, endedEarly, currency], [3, 4, null, "USD"]);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /missing\.webp \(HTTP 404/);

  const files = await unzip(path);
  assert.deepEqual([...files.keys()].sort(), [
    "images-01/jacket-1-1.webp", "images-01/jacket-1-v2-1.webp", "images-01/jacket-2-1.webp", "images-01/jacket-2-2.webp",
    "problems.txt", "products.xlsx", "woocommerce-import.csv",
  ]);
  assert.deepEqual(files.get("images-01/jacket-1-1.webp"), image);
  const csv = files.get("woocommerce-import.csv")!.toString();
  assert.match(csv, /"127-2","Jacket 2",-1,"<p>About 2<\/p>",157.99,"jacket-2-1.webp, jacket-2-2.webp"/);

  const workbook = await unzip(files.get("products.xlsx")!);
  assert.equal([...workbook.keys()].filter((n) => n.startsWith("xl/media/")).length, 3);
  assert.match(workbook.get("xl/worksheets/sheet1.xml")!.toString(), /<v>157.99<\/v>/);
  assert.equal((await list(outputDir)).length, 1, "temporary files are removed");
});

test("splits images into folders of 250 and never overwrites an export", async (t) => {
  const setup = (o: string) => ({
    [WOO + 1]: feed([woo(o, 1, Array.from({ length: 251 }, (_, i) => `${o}/1.webp?${i}`))]),
    ...Object.fromEntries(Array.from({ length: 251 }, (_, i) => [`/1.webp?${i}`, image])),
  });
  const { result, url, outputDir } = await run(t, setup);
  const names = [...(await unzip((await result).path)).keys()];
  assert.equal(names.filter((n) => n.startsWith("images-01/")).length, 250);
  assert.equal(names.filter((n) => n.startsWith("images-02/")).length, 1);
  await exportStore(url, { outputDir, limit: 1, maxPages: 1, delayMs: 0, imageDelayMs: 0 });
  assert.equal((await list(outputDir)).length, 2);
});

test("stops at the limit", async (t) => {
  const { result, hits } = await run(t, (o) => ({ [WOO + 1]: feed([woo(o, 1), woo(o, 2)]), "/1.webp": image }), { limit: 1 });
  assert.equal((await result).products, 1);
  assert.ok(!hits.includes("/2.webp"));
});

test("stopping keeps finished products", async (t) => {
  const stop = new AbortController();
  const { result, outputDir } = await run(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1), woo(o, 2)]), "/1.webp": image, "/2.webp": () => stop.abort(),
  }), { signal: stop.signal });
  const { products, endedEarly, path } = await result;
  assert.deepEqual([products, endedEarly], [1, "stopped"]);
  assert.ok((await unzip(path)).has("images-01/jacket-1-1.webp"));
  assert.equal((await list(outputDir)).length, 1);
});

test("stopping before anything finished saves nothing", async (t) => {
  const stop = new AbortController();
  const { result, outputDir } = await run(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1)]), "/1.webp": () => stop.abort(),
  }), { signal: stop.signal });
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(await list(outputDir), []);
});

test("a store that fails part-way still gives a ZIP", async (t) => {
  const { result } = await run(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1)], 2, 2), [WOO + 2]: 403, "/1.webp": image,
  }));
  const { products, endedEarly } = await result;
  assert.deepEqual([products, endedEarly], [1, "store"]);
});

test("an image outage ends the export without counting products that have no photos", async (t) => {
  const { result } = await run(t, (o) => ({
    [WOO + 1]: feed(Array.from({ length: 20 }, (_, i) => woo(o, i + 1))), "/1.webp": image, "/2.webp": image,
  }));
  const { products, endedEarly } = await result;
  assert.deepEqual([products, endedEarly], [2, "store"]);
});

test("explains why a store cannot be exported", async (t) => {
  await assert.rejects((await run(t, () => ({}))).result, code("no-products"));
  await assert.rejects((await run(t, () => ({ "/sitemap.xml": 403 }))).result, code("blocked"));
  await assert.rejects((await run(t, () => ({ "/robots.txt": "User-agent: *\nDisallow: /" }))).result, code("blocked"));
  const { url } = await fakeStore(t, () => ({ "/robots.txt": (req) => req.socket.destroy() }));
  await assert.rejects(exportStore(url, { outputDir: await tempDir(t), limit: 1, maxPages: 1, delayMs: 0, imageDelayMs: 0 }),
    code("unreachable"));
});

test("does not fetch images from private addresses", async (t) => {
  const secret = await fakeStore(t, () => ({ "/x.webp": image }));
  const { result } = await run(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1, [`${secret.url}x.webp`, `${o}/hop.webp`])]),
    "/hop.webp": (_req, res) => res.writeHead(302, { location: `${secret.url}x.webp` }).end(),
  }));
  assert.equal((await result).images, 0);
  assert.deepEqual(secret.hits, []);
});

test("pages through a Shopify feed", async (t) => {
  const page = (from: number, count: number) => JSON.stringify({
    products: Array.from({ length: count }, (_, i) => ({ title: `P${from + i}`, handle: `p${from + i}` })),
  });
  const { url } = await fakeStore(t, () => ({
    "/products.json?limit=250&page=1": page(0, 250), "/products.json?limit=250&page=2": page(250, 3),
    "/collections/hats/products.json?limit=250&page=1": page(0, 2),
  }));
  const open = async (path: string) => {
    const store = await openStore(new URL(path, url), { delayMs: 0, imageDelayMs: 0, maxPages: 9, warn: () => {} });
    return { total: store.total, count: (await Array.fromAsync(store.products)).length };
  };
  assert.deepEqual(await open("/"), { total: null, count: 253 });
  assert.deepEqual(await open("/collections/hats"), { total: 2, count: 2 });
});

test("crawls sitemaps and obeys robots.txt", async (t) => {
  const page = (name: string) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name })}</script>`;
  const { result, hits } = await run(t, (o) => ({
    "/robots.txt": `User-agent: *\nDisallow: /product/secret\nSitemap: ${o}/index.xml`,
    "/index.xml": `<sitemapindex><sitemap><loc>${o}/s.xml</loc></sitemap></sitemapindex>`,
    "/s.xml": `<urlset><url><loc>${o}/about</loc></url><url><loc>${o}/product/secret</loc></url>
      <url><loc>${o}/product/mug</loc></url><url><loc>https://elsewhere.test/product/x</loc></url></urlset>`,
    "/about": "<h1>About</h1>", "/product/mug": page("Mug"), "/product/secret": page("Secret"),
  }));
  assert.equal((await result).products, 1);
  assert.ok(!hits.includes("/product/secret"));
});

test("links to other pages of a store use the whole store", async (t) => {
  const product = `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Mug" })}</script>`;
  const { url } = await fakeStore(t, (o) => ({
    [WOO + 1]: feed([woo(o, 1), woo(o, 2)]), "/shop/": "<h1>Shop</h1>", "/product/mug": product,
  }));
  const open = async (path: string) => {
    const store = await openStore(new URL(path, url), { delayMs: 0, imageDelayMs: 0, maxPages: 9, warn: () => {} });
    return [store.widened ?? false, (await Array.fromAsync(store.products)).length];
  };
  assert.deepEqual(await open("/shop/"), [true, 2]);
  assert.deepEqual(await open("/missing?page=2"), [true, 2]);
  assert.deepEqual(await open("/product/mug"), [false, 1]);
  assert.deepEqual(await open("/"), [false, 2]);
  await assert.rejects((await run(t, () => ({ "/shop/": "<h1>Shop</h1>" }), {}, "/shop/")).result, code("no-products"));
  await assert.rejects((await run(t, () => ({ "/shop/": 403 }), {}, "/shop/")).result, code("blocked"));
});
