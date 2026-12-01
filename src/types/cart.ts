import type { Orderability, VariantAttributes } from '@/types/catalog'
import type { HufAmount, IsoDateTime } from '@/types/common'

/** One server-priced cart line. Browser-safe: contains no secrets (the quote token is an opaque signed value). */
export type QuotedLine = {
  sku: string
  quantity: number
  /** insufficient_stock: more than the free stock of a variant that may not be preordered. */
  status: 'ok' | 'unavailable' | 'not_found' | 'insufficient_stock'
  orderability: Orderability | null
  productId: string | null
  productName: string
  productSlug: string | null
  brandName: string
  brandId: string | null
  categoryIds: string[]
  attributes: VariantAttributes | null
  imageUrl: string | null
  imageAlt: string
  unitPrice: HufAmount
  catalogUnitPrice: HufAmount
  lineTotal: HufAmount
  priceSource: 'quote' | 'catalog'
  quoteToken: string | null
  quoteExpiresAt: IsoDateTime | null
  /** Server view of the free stock for this quantity. Not a reservation: re-checked when the order is placed. */
  stock: LineStock
}

export type LineStock = {
  tracked: boolean
  allowPreorder: boolean
  /** Units the free stock covers now (immediate personal collection). */
  inStock: number
  /** Units that would be preordered. */
  preorder: number
  /** Largest orderable quantity when preordering beyond the stock is not allowed; null = only the cart limit. */
  maxQuantity: number | null
}

export type CartQuote = {
  lines: QuotedLine[]
  itemsTotal: HufAmount
  hasUnavailable: boolean
  quotedAt: IsoDateTime
}

/** What the browser persists in localStorage. Prices shown come from the last server quote. */
export type StoredCartLine = {
  sku: string
  quantity: number
  quoteToken: string | null
}
