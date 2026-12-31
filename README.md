# ecommerce-product-scraper

Paste a store's link and get its products in one ZIP: photos, titles, descriptions and prices, ready to import into WooCommerce.

## Start

Requires [Node.js](https://nodejs.org) 22.18 or newer.

```sh
npm install
npm start
```

Your browser opens http://127.0.0.1:3000. The app is only reachable from your own computer. To use another port, run `PORT=3001 npm start`.

1. Paste the store's link. A product page or Shopify collection exports only that; any other page exports the whole store.
2. Check that the right products were found.
3. Export 5 products as a trial, or all of them.
4. Download the ZIP. A copy also stays in the `output` folder.

## What's in the ZIP

| File | Use |
|---|---|
| `products.xlsx` | For reading: photo, title, description, price and image file names |
| `woocommerce-import.csv` | For importing into WooCommerce |
| `images-01`, `images-02`, … | The photos, up to 250 per folder |
| `problems.txt` | Anything that could not be saved (only if needed) |

## Add the products to WooCommerce

1. Unzip the file.
2. In WordPress, open **Media > Add New** and upload the photos from every `images` folder. Do this first: the import finds photos by file name.
3. Open **Products > Import** and choose `woocommerce-import.csv`.
4. The products arrive as drafts. Review them, then publish.

Each product has a code (SKU), so importing the same store again skips products you already have.

## Which stores work

- **WooCommerce and Shopify** stores with their public product feed turned on.
- **Other stores** that list product pages in a sitemap and publish standard product data (JSON-LD or Open Graph).

Not supported: stores that block automated access, and pages that only load products through JavaScript. The app obeys `robots.txt`, sends one request at a time, and does not bypass logins, CAPTCHAs or bot protection.

## Good to know

- Sizes and colours are not exported. If a product has several prices, you get the lowest.
- Prices keep the store's currency.
- Links, videos and embedded images are removed from descriptions.
- Being able to download photos and text does not give you the right to publish them. Get the owner's permission first.

## Command line

```sh
npm run scrape -- example-store.com --limit 20
npm run scrape -- --help
```

## Development

```sh
npm test
npm run typecheck
```
