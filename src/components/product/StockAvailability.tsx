import type React from "react";

import { OrderabilityBadge } from "@/components/product/OrderabilityBadge";
import { Badge } from "@/components/shadcn/badge";
import { effectiveOrderability } from "@/lib/catalog";
import {
  isInStock,
  splitByStock,
  STOCK_BADGE_LABELS,
  stockBadgeFor,
  type StockBadge,
} from "@/lib/inventory";
import { cn } from "@/lib/utils";
import type { Orderability, Product, ProductVariant } from "@/types/catalog";

export type AvailabilityBadgeSize = "sm" | "md" | "lg" | "xl";

/**
 * Shared size styles: font size, padding and icon size scale together (the pill radius stays fully rounded at
 * every height); the overlay's corner offset, the gap between stacked badges and the shadow grow with them.
 * md is the shadcn badge's own size.
 */
const SIZES: Record<AvailabilityBadgeSize, { badge: string; overlay: string }> =
  {
    sm: {
      badge: "px-1.5 py-px text-[0.6875rem] [&>svg]:size-2.5",
      overlay:
        "top-1.5 right-1.5 max-w-[calc(100%-0.75rem)] gap-0.5 [&>*]:shadow-sm",
    },
    md: {
      badge: "px-2 py-0.5 text-xs [&>svg]:size-3",
      overlay: "top-2 right-2 max-w-[calc(100%-1rem)] gap-1 [&>*]:shadow-sm",
    },
    lg: {
      badge: "px-2.5 py-1 text-sm [&>svg]:size-3.5",
      overlay: "top-3 right-3 max-w-[calc(100%-1.5rem)] gap-1.5 [&>*]:shadow",
    },
    xl: {
      badge: "px-3 py-1.5 text-base [&>svg]:size-4",
      overlay: "top-4 right-4 max-w-[calc(100%-2rem)] gap-2 [&>*]:shadow-md",
    },
  };

type StockBadgeLabelProps = {
  badge: Exclude<StockBadge, null>;
  className?: string;
};

function StockBadgeLabel(props: StockBadgeLabelProps): React.JSX.Element {
  return (
    <Badge
      variant="outline"
      className={cn(
        "h-auto max-w-full whitespace-normal text-left",
        props.badge === "in_stock"
          ? "border-sky-700/30 bg-sky-50 text-sky-900"
          : "border-sky-700/20 bg-white text-sky-900",
        props.className
      )}
    >
      {STOCK_BADGE_LABELS[props.badge]}
    </Badge>
  );
}

type AvailabilityBadgesProps = {
  product: Product;
  /** The chosen variant, or null before every dimension is chosen. */
  selected: ProductVariant | null;
  /** Default md (product cards). */
  size?: AvailabilityBadgeSize;
};

/**
 * Overlay in the top-right corner of a product image (the parent must be `relative`): stacked badges with a
 * light shadow, kept inside the image, and click-through so the image and its link stay usable.
 */
const OVERLAY: string =
  "pointer-events-none absolute z-10 flex flex-col items-end";

/**
 * Derived from available stock, never a stored flag. With a variant chosen: "Raktáron" while it has
 * free stock, else its orderability (e.g. "Előrendelhető"). Before that: "Raktáron" only when every
 * orderable variant is in stock; with mixed stock "Egyes változatok raktáron" next to the preorder badge.
 */
export function AvailabilityBadges(
  props: AvailabilityBadgesProps
): React.JSX.Element {
  const { product, selected } = props;
  const size = SIZES[props.size ?? "md"];
  const overlay = cn(OVERLAY, size.overlay);
  if (selected) {
    const orderability = effectiveOrderability(product, selected);
    return (
      <div className={overlay} aria-live="polite">
        {orderability === "preorderable" && isInStock(selected) ? (
          <StockBadgeLabel badge="in_stock" className={size.badge} />
        ) : (
          <OrderabilityBadge
            orderability={orderability}
            className={size.badge}
          />
        )}
      </div>
    );
  }
  const orderable = product.variants.filter(
    (variant: ProductVariant) =>
      effectiveOrderability(product, variant) === "preorderable"
  );
  const overall: Orderability =
    orderable.length > 0
      ? "preorderable"
      : product.orderability !== "preorderable"
        ? product.orderability
        : "temporarily_unavailable";
  const badge = stockBadgeFor(orderable);
  return (
    <div className={overlay} aria-live="polite">
      {badge === "in_stock" ? (
        <StockBadgeLabel badge="in_stock" className={size.badge} />
      ) : (
        <OrderabilityBadge orderability={overall} className={size.badge} />
      )}
      {badge === "some_in_stock" ? (
        <StockBadgeLabel badge={badge} className={size.badge} />
      ) : null}
    </div>
  );
}

/**
 * How the chosen quantity is covered right now: units from stock and units to be preordered, shown
 * before anything is added. Null for untracked variants (plain preorder) and when nothing is in stock.
 */
export function stockSplitText(
  variant: ProductVariant,
  quantity: number | null
): string | null {
  if (!variant.inventory.tracked || quantity === null || quantity < 1)
    return null;
  const { inStock, preorder } = splitByStock(variant, quantity);
  if (inStock === 0) return null;
  return preorder > 0
    ? `${inStock} db raktárról (azonnal átvehető), ${preorder} db előrendelésre.`
    : `${inStock} db raktárról, azonnal átvehető.`;
}
