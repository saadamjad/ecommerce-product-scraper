export interface Product {
  /** Stable within a store; used to recognise the same product again. */
  id: string;
  url: string;
  title: string;
  /** As published by the store. Clean it before showing or exporting it. */
  descriptionHtml: string;
  /** Lowest price when a product has several options. */
  price: number | null;
  currency: string | null;
  images: string[];
}

export type ErrorCode = "blocked" | "no-products" | "unreachable";

/** A problem with the store itself, as opposed to a single page or image. */
export class StoreError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
