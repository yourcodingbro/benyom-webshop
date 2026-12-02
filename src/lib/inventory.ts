import { effectiveOrderability } from '@/lib/catalog'
import type { Availability, Product, ProductVariant } from '@/types/catalog'

/*
 * Stock rules shared by the storefront, the cart quote and checkout. Pure and browser-safe: they work
 * on the variant's server-provided `inventory`, never on client input. The server re-checks everything
 * under a row lock when the order is placed.
 */

/** Free stock right now (0 when untracked). */
export function isInStock(variant: ProductVariant): boolean {
  return variant.inventory.tracked && variant.inventory.available > 0
}

/** How much of `quantity` the free stock covers right now; the rest would be preordered. */
export function splitByStock(variant: ProductVariant, quantity: number): { inStock: number; preorder: number } {
  const inStock = variant.inventory.tracked ? Math.max(Math.min(quantity, variant.inventory.available), 0) : 0
  return { inStock, preorder: Math.max(quantity - inStock, 0) }
}

/** Largest orderable line quantity: the free stock when preordering beyond it is not allowed, else the line limit. */
export function maxOrderQuantity(variant: ProductVariant, lineLimit: number): number {
  const { tracked, allowPreorder, available } = variant.inventory
  return tracked && !allowPreorder ? Math.max(Math.min(lineLimit, available), 0) : lineLimit
}

/** Purchasable now from free stock ("Raktáron"). */
export function isPurchasableInStock(product: Product, variant: ProductVariant): boolean {
  return effectiveOrderability(product, variant) === 'preorderable' && isInStock(variant)
}

/** Purchasable as a preorder, whatever the current stock ("Előrendelhető"): untracked, or tracked with preordering beyond stock allowed. */
export function isPreorderable(product: Product, variant: ProductVariant): boolean {
  return effectiveOrderability(product, variant) === 'preorderable' && (!variant.inventory.tracked || variant.inventory.allowPreorder)
}

/** The "Elérhetőség" filter for one variant: any selected availability holds (OR); nothing selected = no restriction. */
export function matchesAvailability(product: Product, variant: ProductVariant, selected: readonly Availability[] | undefined): boolean {
  if (!selected?.length) return true
  return (selected.includes('in_stock') && isPurchasableInStock(product, variant)) || (selected.includes('preorder') && isPreorderable(product, variant))
}

export type StockBadge = 'in_stock' | 'some_in_stock' | null

/**
 * Badge before a variant is chosen: "Raktáron" only when every orderable variant has free stock,
 * "Egyes változatok raktáron" when only some do, none otherwise (the preorder badge applies).
 */
export function stockBadgeFor(orderableVariants: ProductVariant[]): StockBadge {
  const inStock = orderableVariants.filter(isInStock).length
  if (inStock === 0) return null
  return inStock === orderableVariants.length ? 'in_stock' : 'some_in_stock'
}

export const STOCK_BADGE_LABELS: Record<Exclude<StockBadge, null>, string> = {
  in_stock: 'Raktáron',
  some_in_stock: 'Egyes változatok raktáron',
}

/** Shown wherever in-stock quantities are offered: collection, not immediate home delivery. */
export const IN_STOCK_NOTE: string = 'A raktáron lévő darabok nyitvatartási időben azonnal, személyesen átvehetők az üzletben. Házhozszállításnál a csomag a szokásos menetben indul.'
