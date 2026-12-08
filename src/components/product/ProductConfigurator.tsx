"use client";

import { motion } from "framer-motion";
import { CheckIcon, ShoppingCartIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import type React from "react";
import { useId, useState } from "react";

import { QuantitySelector } from "@/components/cart/QuantitySelector";
import { ProductPicture } from "@/components/product/ProductPicture";
import {
  AvailabilityBadges,
  stockSplitText,
} from "@/components/product/StockAvailability";
import { VariantOptions } from "@/components/product/VariantOptions";
import { Button } from "@/components/shadcn/button";
import { useCart } from "@/hooks/useCart";
import { useVariantSelection } from "@/hooks/useVariantSelection";
import { describeAttributes, effectiveOrderability } from "@/lib/catalog";
import { formatHuf } from "@/lib/format";
import {
  IN_STOCK_NOTE,
  isInStock,
  maxOrderQuantity,
  splitByStock,
} from "@/lib/inventory";
import { cn } from "@/lib/utils";
import type { VariantDimension } from "@/lib/variant-selection";
import type { Product, ProductVariant } from "@/types/catalog";
import { Skeleton } from "@/components/shadcn/skeleton";

type StableSlotProps = {
  /** Every text this slot can show for any variant of the product (and quantity); the tallest sets the height. */
  candidates: React.ReactNode[];
  children: React.ReactNode;
  className?: string;
};

/**
 * Variant-dependent text in a fixed slot: all candidates share one grid cell, invisible, so the slot is as tall as the
 * longest of them at the current width (wrapping included) and switching variants never moves what follows. Nothing
 * is clipped. Collapses entirely when no variant of the product ever shows this text.
 */
function StableSlot(props: StableSlotProps): React.JSX.Element | null {
  const candidates = props.candidates.filter(
    (candidate: React.ReactNode) => candidate !== null && candidate !== ""
  );

  if (candidates.length === 0 && !props.children) return null;

  return (
    <div className={cn("grid", props.className)}>
      {candidates.map((candidate: React.ReactNode, index: number) => (
        <div
          key={index}
          aria-hidden="true"
          className="invisible col-start-1 row-start-1"
        >
          {candidate}
        </div>
      ))}
      <div className="col-start-1 row-start-1">{props.children}</div>
    </div>
  );
}

type ProductConfiguratorProps = {
  product: Product;
  /** Variant requested in the URL (?valtozat=); otherwise the first purchasable variant is shown. */
  initialSku: string | null;
};

/** Product page purchase panel. Always shows a complete, existing variant; mirrored in ?valtozat= for sharing. */
export function ProductConfigurator(
  props: ProductConfiguratorProps
): React.JSX.Element {
  const { product } = props;
  const router = useRouter();
  const pathname = usePathname();
  const cart = useCart();
  const quantityLabelId = useId();
  const variants = useVariantSelection({
    product,
    initial: "default",
    initialSku: props.initialSku,
    autoComplete: true,
  });
  const [quantity, setQuantity] = useState<number | null>(1);
  const [adding, setAdding] = useState<boolean>(false);
  const [message, setMessage] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);

  const selected = variants.selectedVariant;
  if (!selected) return <p>Ehhez a termékhez nincs rendelhető változat.</p>;
  const orderability = effectiveOrderability(product, selected);
  const image = variants.image;
  const inStock = orderability === "preorderable" && isInStock(selected);
  const maxQuantity = maxOrderQuantity(selected, cart.limits.maxLineQuantity);
  // Procurement applies to the preorder part only; a fully in-stock quantity needs none.
  const preorderUnits = splitByStock(selected, quantity ?? 1).preorder;

  /*
   * Variant-dependent texts, built per variant so the visible text and the space reserved for every other variant
   * (StableSlot candidates) always match.
   */
  const variantInStock = (variant: ProductVariant): boolean =>
    effectiveOrderability(product, variant) === "preorderable" &&
    isInStock(variant);

  const metaLine = (variant: ProductVariant): string =>
    `${describeAttributes(variant.attributes)} · Cikkszám: ${variant.sku}`;

  const priceNote = (variantIsInStock: boolean): React.ReactNode => (
    <p className="text-sm text-muted-foreground">
      Bruttó ár. {variantIsInStock ? "" : "Előrendelés – "}fizetés személyes
      átvételkor vagy kiszállításkor.
    </p>
  );

  const stockLine = (variant: ProductVariant): React.ReactNode =>
    variantInStock(variant) ? (
      <p className="text-sm">
        <strong>Raktáron: {variant.inventory.available} db.</strong>{" "}
        {IN_STOCK_NOTE}
      </p>
    ) : null;

  const estimateLine = (
    variant: ProductVariant,
    hasPreorderUnits: boolean
  ): React.ReactNode => {
    const estimate = variant.procurementEstimate ?? product.procurementEstimate;
    if (
      !estimate ||
      effectiveOrderability(product, variant) !== "preorderable" ||
      !hasPreorderUnits
    )
      return null;
    return (
      <p className="text-sm">
        Várható beszerzési idő
        {variantInStock(variant) ? " az előrendelt darabokra" : ""}:{" "}
        <strong>
          {estimate.minDays}–{estimate.maxDays} munkanap
        </strong>{" "}
        (becslés, nem garantált).
      </p>
    );
  };

  const splitLine = (
    variant: ProductVariant,
    lineQuantity: number | null
  ): string | null => {
    const split = stockSplitText(variant, lineQuantity);
    if (!split) return null;
    const max = maxOrderQuantity(variant, cart.limits.maxLineQuantity);
    return max < cart.limits.maxLineQuantity
      ? `${split} Ebből a változatból legfeljebb ${max} db rendelhető.`
      : split;
  };

  const all = product.variants;
  // Widest split texts: everything from stock, and the most that can be ordered (stock + preorder).
  const splitCandidates = all.flatMap((variant: ProductVariant) => [
    splitLine(variant, variant.inventory.available),
    splitLine(variant, maxOrderQuantity(variant, cart.limits.maxLineQuantity)),
  ]);

  const split = splitLine(selected, quantity);

  const choose = (
    dimension: VariantDimension,
    value: string | number
  ): void => {
    const next = variants.choose(dimension, value);
    setMessage(null);
    if (next)
      setQuantity((current: number | null) =>
        current === null
          ? current
          : Math.max(
              Math.min(
                current,
                maxOrderQuantity(next, cart.limits.maxLineQuantity)
              ),
              1
            )
      );
    if (next)
      router.replace(`${pathname}?valtozat=${encodeURIComponent(next.sku)}`, {
        scroll: false,
      });
  };

  const addToCart = async (): Promise<void> => {
    if (quantity === null) {
      setMessage({ kind: "error", text: "Adjon meg érvényes mennyiséget." });
      return;
    }
    setAdding(true);
    setMessage(null);
    const result = await cart.addItem(selected.sku, quantity);
    setAdding(false);
    setMessage(
      result.ok
        ? {
            kind: "success",
            text: `${quantity} db kosárba téve (összesen ${result.quantityInCart} db).`,
          }
        : { kind: "error", text: result.message }
    );
  };

  return (
    <div className="grid gap-8 md:grid-cols-2">
      {/* The badges sit outside the fading image, so a variant change does not make them flicker. */}
      <div className="relative self-start">
        <motion.div
          key={image?.url ?? "nincs"}
          initial={{ opacity: 0.4 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25 }}
        >
          <ProductPicture
            src={image?.url ?? null}
            alt={image?.alt ?? product.name}
            sizes="(min-width: 768px) 50vw, 100vw"
            priority
          />
        </motion.div>
        <AvailabilityBadges product={product} selected={selected} size="lg" />
      </div>

      <div>
        <h1 className="text-3xl font-bold sm:text-4xl">{product.name}</h1>
        <StableSlot
          className="mt-1 text-sm text-muted-foreground"
          candidates={all.map((variant: ProductVariant) => (
            <p key={variant.sku}>{metaLine(variant)}</p>
          ))}
        >
          <p>{metaLine(selected)}</p>
        </StableSlot>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-3xl font-bold text-ink">
            {formatHuf(selected.price)}
          </p>
        </div>
        <StableSlot
          className="mt-1"
          candidates={[priceNote(true), priceNote(false)]}
        >
          {priceNote(inStock)}
        </StableSlot>
        <StableSlot className="mt-2" candidates={all.map(stockLine)}>
          {stockLine(selected)}
        </StableSlot>

        <div className="mt-6">
          <VariantOptions
            product={product}
            selection={variants}
            onChoose={choose}
          />
        </div>

        <StableSlot
          className="mt-5"
          candidates={all.map((variant: ProductVariant) =>
            estimateLine(variant, true)
          )}
        >
          {estimateLine(selected, preorderUnits > 0)}
        </StableSlot>

        <div className="mt-6 flex flex-wrap items-end gap-3">
          <div>
            <p id={quantityLabelId} className="mb-1 text-sm font-semibold">
              Mennyiség
            </p>
            <QuantitySelector
              value={quantity}
              onChange={setQuantity}
              max={Math.max(maxQuantity, 1)}
              label="Mennyiség"
              disabled={orderability !== "preorderable"}
            />
          </div>
          <Button
            size="lg"
            className="min-w-52"
            loading={adding}
            disabled={orderability !== "preorderable" || !cart.hydrated}
            onClick={() => void addToCart()}
          >
            <ShoppingCartIcon aria-hidden="true" />
            {orderability !== "preorderable"
              ? "Nem rendelhető"
              : adding
                ? "Hozzáadás…"
                : preorderUnits > 0
                  ? "Kosárba – előrendelés"
                  : "Kosárba"}
          </Button>
        </div>
        <StableSlot
          className="mt-2 text-sm"
          candidates={splitCandidates.map(
            (text: string | null, index: number) =>
              text ? <p key={index}>{text}</p> : null
          )}
        >
          <p aria-live="polite">{split}</p>
        </StableSlot>
        <p
          className={
            message?.kind === "error"
              ? "mt-2 text-sm text-destructive"
              : "mt-2 inline-flex items-center gap-1 text-sm text-emerald-800"
          }
          role={message?.kind === "error" ? "alert" : "status"}
        >
          {message?.kind === "success" ? (
            <CheckIcon className="size-4" aria-hidden="true" />
          ) : null}
          {message?.text}
        </p>
      </div>
    </div>
  );
}

/** ProductConfigurator placeholder: square gallery, then name, meta line, price, variant options and the add-to-cart row. */
export function ProductConfiguratorSkeleton(): React.JSX.Element {
  return (
    <div className="grid gap-8 md:grid-cols-2" aria-hidden="true">
      <Skeleton className="aspect-square w-full rounded-lg" />
      <div>
        <Skeleton className="h-9 w-3/4 sm:h-10" />
        <Skeleton className="mt-2 h-4 w-40" />
        <Skeleton className="mt-4 h-9 w-36" />
        <Skeleton className="mt-2 h-4 w-full max-w-md" />
        <div className="mt-6 space-y-3">
          <Skeleton className="h-4 w-20" />
          <div className="flex gap-2">
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="size-10 rounded-full" />
            <Skeleton className="size-10 rounded-full" />
          </div>
          <Skeleton className="h-4 w-24" />
          <div className="flex gap-2">
            <Skeleton className="h-9 w-20 rounded-full" />
            <Skeleton className="h-9 w-20 rounded-full" />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap items-end gap-3">
          <Skeleton className="h-10 w-32 rounded-full" />
          <Skeleton className="h-11 w-52 rounded-full" />
        </div>
      </div>
    </div>
  );
}
