import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanDescription, decodeText, htmlToText, parseSitemap } from "../src/html.ts";
import { FileNamer, prepareImage } from "../src/images.ts";
import { parseProductPage } from "../src/page.ts";
import { parsePrice } from "../src/price.ts";
import { parseStoreUrl } from "../src/scrape.ts";
import { toWooCommerceCsv } from "../src/sheets.ts";
import { mapShopifyProduct } from "../src/shopify.ts";
import { mapWooProduct } from "../src/woocommerce.ts";
import sharp from "sharp";
import { photo } from "./helpers.ts";

const PAGE = "https://shop.test/p/shirt";
const ld = (data: unknown) =>
  `<script type="application/ld+json">{bad json</script>
   <script type="application/ld+json">${JSON.stringify(data)}</script>`;

test("parsePrice handles common formats", () => {
  const cases: [unknown, number | null][] = [
    [12.5, 12.5], ["1,299.00", 1299], ["1.299,00", 1299], ["12,50", 12.5],
    ["1,299", 1299], ["1.299.000", 1299000], ["Rs. 2,500", 2500], ["free", null], [null, null],
  ];
  for (const [input, expected] of cases) assert.equal(parsePrice(input), expected, String(input));
});

test("parseStoreUrl accepts what people type and rejects the rest", () => {
  assert.equal(parseStoreUrl(" example-store.com ")?.href, "https://example-store.com/");
  assert.equal(parseStoreUrl("http://a.test/x")?.href, "http://a.test/x");
  for (const bad of ["", "jackets", "two words", "ftp://a.test", "file:///etc/passwd", "javascript:alert(1)"]) {
    assert.equal(parseStoreUrl(bad), null, bad);
  }
});

test("cleanDescription keeps formatting and removes everything else", () => {
  assert.equal(
    cleanDescription(`<p class="x" onclick="y()">Real <b>leather</b> <a href="https://other.test">link</a></p>
      <img src=x onerror=alert(1)><iframe src="//v.test"></iframe><script>bad()</script><p>&nbsp;</p><ul><li>One</li></ul>`)
      .replace(/\s*\n\s*/g, ""),
    "<p>Real <b>leather</b> link</p><ul><li>One</li></ul>",
  );
  assert.equal(cleanDescription("<div>[gallery id=1] a\\nb &lt;script&gt;</div>"),
    "&#91;gallery id=1] a&#92;nb &lt;script&gt;");
});

test("text helpers decode entities and separate blocks", () => {
  assert.equal(htmlToText("<p>Warm</p><p>Wool &amp; more</p><style>x</style>"), "Warm Wool & more");
  assert.equal(decodeText("Women&#8217;s <b>B</b>old"), "Women’s Bold");
});

test("parseSitemap ignores image locations", () => {
  const xml = `<?xml version="1.0"?><urlset xmlns:image="i"><url><loc> https://a.test/?a=1&amp;b=2 </loc>
    <image:image><image:loc>https://a.test/x.jpg</image:loc></image:image></url></urlset>`;
  assert.deepEqual(parseSitemap(xml), { sitemaps: [], pages: ["https://a.test/?a=1&b=2"] });
});

test("reads a JSON-LD product inside @graph", () => {
  const p = parseProductPage(ld({ "@graph": [{ "@type": "WebPage" }, {
    "@type": ["Product"], name: "Shirt &amp; Tie", image: "/a.jpg",
    offers: { "@type": "Offer", price: "20.00", priceCurrency: "USD" },
  }] }), PAGE);
  assert.equal(p?.title, "Shirt & Tie");
  assert.equal(p?.price, 20);
  assert.equal(p?.currency, "USD");
  assert.deepEqual(p?.images, ["https://shop.test/a.jpg"]);
});

test("uses the lowest price of a ProductGroup", () => {
  const option = (price: number) => ({ "@type": "Product", name: "x", offers: { price } });
  const p = parseProductPage(ld({ "@type": "ProductGroup", name: "Shirt", hasVariant: [option(30), option(25)] }), PAGE);
  assert.equal(p?.price, 25);
});

test("falls back to meta tags, and ignores non-product pages", () => {
  const p = parseProductPage(`<meta property="og:title" content="Mug">
    <meta property="product:price:amount" content="9.99">`, PAGE);
  assert.equal(p?.price, 9.99);
  assert.equal(parseProductPage(`<meta property="og:title" content="Blog">`, PAGE), null);
});

test("maps Shopify and WooCommerce products", () => {
  const s = mapShopifyProduct({ id: 7, title: "Hat", handle: "hat", variants: [{ price: "50.00" }, { price: "40.00" }] },
    "https://shop.test", "PKR");
  assert.deepEqual([s.id, s.url, s.price, s.currency], ["7", "https://shop.test/products/hat", 40, "PKR"]);
  const w = mapWooProduct({ id: 9, name: "Bold &#8217;n&#8217; Co", permalink: "https://w.test/p", description: "<p> </p>",
    short_description: "Short", prices: { price: "15799", currency_code: "USD", currency_minor_unit: 2 } });
  assert.deepEqual([w.title, w.descriptionHtml, w.price], ["Bold ’n’ Co", "Short", 157.99]);
  const yen = mapWooProduct({ id: 1, name: "a", permalink: "", prices: { price: "500", currency_minor_unit: 0 } });
  assert.equal(yen.price, 500);
  assert.equal(mapWooProduct({ id: 1, name: "a", permalink: "", prices: { price: "" } }).price, null);
});

test("CSV escapes quotes and neutralises formulas", () => {
  const csv = toWooCommerceCsv([{ sku: "a-1", title: '=HYPERLINK("x")', descriptionHtml: "<p>a\nb</p>", descriptionText: "",
    price: 5, currency: null, images: ["a-1.jpg", "a-2.jpg"], thumbnail: null }]);
  assert.equal(csv.split("\r\n")[1], `simple,"a-1","'=HYPERLINK(""x"")",-1,"<p>a\nb</p>",5,"a-1.jpg, a-2.jpg"`);
});

test("file names are safe and never clash", () => {
  const namer = new FileNamer();
  assert.equal(namer.prefix("The Women’s Café / Jacket!"), "the-womens-cafe-jacket");
  assert.equal(namer.prefix("The Womens Cafe Jacket"), "the-womens-cafe-jacket-v2");
  assert.equal(namer.prefix("جیکٹ"), "product");
  assert.equal(namer.prefix("../../etc"), "etc");
});

test("images are resized or rotated only when WordPress would rename them", async () => {
  const small = await photo();
  assert.equal((await prepareImage(small)).data, small);
  const { width, height } = await sharp((await prepareImage(await photo(3000, 100))).data).metadata();
  assert.deepEqual([width, height], [2560, 85]);
  const turned = await sharp(await photo(40, 50, "jpeg")).withMetadata({ orientation: 6 }).toBuffer();
  const fixed = await sharp((await prepareImage(turned)).data).metadata();
  assert.deepEqual([fixed.width, fixed.height, fixed.orientation ?? 1], [50, 40, 1]);
  await assert.rejects(prepareImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' width='5' height='5'/>")));
  await assert.rejects(prepareImage(Buffer.from("<html>not found</html>")));
});
