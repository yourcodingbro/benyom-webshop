import type React from 'react'

import { OrderabilityBadge } from '@/components/product/OrderabilityBadge'
import { Badge } from '@/components/shadcn/badge'
import { effectiveOrderability } from '@/lib/catalog'
import { isInStock, splitByStock, STOCK_BADGE_LABELS, stockBadgeFor, type StockBadge } from '@/lib/inventory'
import { cn } from '@/lib/utils'
import type { Orderability, Product, ProductVariant } from '@/types/catalog'

type StockBadgeLabelProps = { badge: Exclude<StockBadge, null> }

function StockBadgeLabel(props: StockBadgeLabelProps): React.JSX.Element {
  return (
    <Badge variant="outline" className={cn('h-auto max-w-full whitespace-normal text-left', props.badge === 'in_stock' ? 'border-sky-700/30 bg-sky-50 text-sky-900' : 'border-sky-700/20 bg-white text-sky-900')}>
      {STOCK_BADGE_LABELS[props.badge]}
    </Badge>
  )
}

type AvailabilityBadgesProps = {
  product: Product
  /** The chosen variant, or null before every dimension is chosen. */
  selected: ProductVariant | null
}

/**
 * Derived from available stock, never a stored flag. With a variant chosen: "Raktáron" while it has
 * free stock, else its orderability (e.g. "Előrendelhető"). Before that: "Raktáron" only when every
 * orderable variant is in stock; with mixed stock "Egyes változatok raktáron" next to the preorder badge.
 */
export function AvailabilityBadges(props: AvailabilityBadgesProps): React.JSX.Element {
  const { product, selected } = props
  if (selected) {
    const orderability = effectiveOrderability(product, selected)
    return orderability === 'preorderable' && isInStock(selected) ? <StockBadgeLabel badge="in_stock" /> : <OrderabilityBadge orderability={orderability} />
  }
  const orderable = product.variants.filter((variant: ProductVariant) => effectiveOrderability(product, variant) === 'preorderable')
  const overall: Orderability = orderable.length > 0 ? 'preorderable' : product.orderability !== 'preorderable' ? product.orderability : 'temporarily_unavailable'
  const badge = stockBadgeFor(orderable)
  if (badge === 'in_stock') return <StockBadgeLabel badge="in_stock" />
  return (
    <span className="flex flex-wrap justify-end gap-1">
      <OrderabilityBadge orderability={overall} />
      {badge ? <StockBadgeLabel badge={badge} /> : null}
    </span>
  )
}

/**
 * How the chosen quantity is covered right now: units from stock and units to be preordered, shown
 * before anything is added. Null for untracked variants (plain preorder) and when nothing is in stock.
 */
export function stockSplitText(variant: ProductVariant, quantity: number | null): string | null {
  if (!variant.inventory.tracked || quantity === null || quantity < 1) return null
  const { inStock, preorder } = splitByStock(variant, quantity)
  if (inStock === 0) return null
  return preorder > 0 ? `${inStock} db raktárról (azonnal átvehető), ${preorder} db előrendelésre.` : `${inStock} db raktárról, azonnal átvehető.`
}
