/** Parses 1299, "1,299.00", "1.299,00", "$49" and similar. */
export function parsePrice(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  let text = value.match(/\d[\d.,]*/)?.[0].replace(/[.,]+$/, "");
  if (!text) return null;

  const comma = text.lastIndexOf(",");
  const dot = text.lastIndexOf(".");
  if (comma >= 0 && dot >= 0) {
    // With both present, the last one is the decimal separator.
    text = comma > dot ? text.replaceAll(".", "").replace(",", ".") : text.replaceAll(",", "");
  } else if (comma >= 0) {
    // A lone comma is decimal ("12,50") unless it groups thousands ("1,299").
    text = /^\d+,\d{1,2}$/.test(text) ? text.replace(",", ".") : text.replaceAll(",", "");
  } else if (text.indexOf(".") !== dot) {
    text = text.replaceAll(".", "");
  }
  const price = Number(text);
  return Number.isFinite(price) ? price : null;
}

export function lowest(prices: (number | null)[]): number | null {
  const known = prices.filter((p) => p !== null);
  return known.length ? Math.min(...known) : null;
}
