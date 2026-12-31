#!/usr/bin/env node
import { parseArgs } from "node:util";
import { exportStore } from "./export.ts";
import { parseStoreUrl } from "./scrape.ts";

const HELP = `Usage: npm run scrape -- <store link> [options]

Saves a ZIP with the products' photos, an Excel file and a WooCommerce import file.
The link can be a product page, a Shopify collection, or any other page of a
store, which exports the whole store.

  -o, --output <folder>  Where to save the ZIP (default: output)
  -l, --limit <n>        Maximum products (default: all)
      --max-pages <n>    Maximum pages to try on stores without a product feed (default: 5000)
      --delay <ms>       Minimum wait between page requests (default: 1000)
  -h, --help             Show this help`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o", default: "output" },
      limit: { type: "string", short: "l" },
      "max-pages": { type: "string", default: "5000" },
      delay: { type: "string", default: "1000" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(HELP);
  const url = positionals.length === 1 ? parseStoreUrl(positionals[0]!) : null;
  if (!url) throw new Error(`Expected one store link.\n\n${HELP}`);

  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort()); // A second Ctrl+C quits at once.
  let shown = -1;
  const result = await exportStore(url, {
    outputDir: values.output,
    limit: values.limit === undefined ? Infinity : integer("--limit", values.limit, 1),
    maxPages: integer("--max-pages", values["max-pages"], 1),
    delayMs: integer("--delay", values.delay, 0),
    imageDelayMs: 300,
    signal: stop.signal,
    onProgress: (p) => {
      if (p.products === shown) return;
      shown = p.products;
      console.error(`${p.products}${p.total ? ` of ${p.total}` : ""} products, ${p.images} images`);
    },
  });
  for (const problem of result.problems) console.error(problem);
  if (result.endedEarly) process.exitCode = 1;
  console.log(`Saved ${result.products} products and ${result.images} images to ${result.path}`);
}

function integer(name: string, value: string, min: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new Error(`${name} must be a whole number, at least ${min}`);
  return n;
}

main().catch((error: Error) => {
  console.error(error.name === "AbortError" ? "Stopped. Nothing was saved." : `Error: ${error.message}`);
  process.exitCode = 1;
});
