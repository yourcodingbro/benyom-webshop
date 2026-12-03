'use client'

import { useCallback, useMemo, useState } from 'react'

import { priceRange, variantImages } from '@/lib/catalog'
import {
  applyChoice,
  defaultVariant,
  type DimensionValue,
  matchingVariants,
  missingDimensions,
  optionStates,
  resolveVariant,
  selectableDimensions,
  selectionFromVariant,
  type VariantDimension,
  type VariantOptionState,
  type VariantSelection,
} from '@/lib/variant-selection'
import type { Product, ProductImage, ProductVariant } from '@/types/catalog'
import type { HufAmount } from '@/types/common'

type UseVariantSelectionParams = {
  product: Product
  /**
   * explicit (product cards): nothing is preselected and every option must be chosen, even a single one.
   * default (product page): starts from the variant in `initialSku` when it exists (URL), else the first
   * purchasable one, else the first one.
   */
  initial: 'explicit' | 'default'
  /** The variant requested in the URL (product page); ignored when it does not exist. */
  initialSku?: string | null
  /** Fill unchosen dimensions from the closest variant after each choice (product page). */
  autoComplete: boolean
}

export type UseVariantSelectionResult = {
  dimensions: VariantDimension[]
  selection: VariantSelection
  /** Exact variant once the selection is complete; never guessed. */
  selectedVariant: ProductVariant | null
  missing: VariantDimension[]
  options: (dimension: VariantDimension) => VariantOptionState[]
  choose: (dimension: VariantDimension, value: DimensionValue) => ProductVariant | null
  image: ProductImage | null
  /** Price span of the variants still matching the current choices. */
  price: { min: HufAmount; max: HufAmount } | null
}

/** Shared variant-selection state for the product page and the compact product preview. */
export function useVariantSelection(params: UseVariantSelectionParams): UseVariantSelectionResult {
  const { product, autoComplete } = params
  const explicit = params.initial === 'explicit'
  const initialFor = (current: Product): VariantSelection => {
    if (explicit) return {}
    const initial = current.variants.find((variant) => variant.sku === params.initialSku) ?? defaultVariant(current)
    return initial ? selectionFromVariant(current, initial) : {}
  }
  const [state, setState] = useState<{ productId: string; selection: VariantSelection }>(() => ({ productId: product.id, selection: initialFor(product) }))
  // The customer's choice survives re-renders; it starts over for another product or when the chosen variant is gone.
  const chosenVariantGone =
    Object.keys(state.selection).length > 0 && missingDimensions(product, state.selection, explicit).length === 0 && resolveVariant(product, state.selection, explicit) === null
  const restart = state.productId !== product.id || chosenVariantGone
  const selection = restart ? initialFor(product) : state.selection
  if (restart) setState({ productId: product.id, selection })

  const dimensions = useMemo<VariantDimension[]>(() => selectableDimensions(product, explicit), [product, explicit])
  const selectedVariant = resolveVariant(product, selection, explicit)
  const candidates = matchingVariants(product, selection)

  const choose = useCallback(
    (dimension: VariantDimension, value: DimensionValue): ProductVariant | null => {
      const next = applyChoice(product, selection, dimension, value, autoComplete, explicit)
      setState({ productId: product.id, selection: next })
      return resolveVariant(product, next, explicit)
    },
    [product, selection, autoComplete, explicit],
  )

  const colorHex = typeof selection.colorHex === 'string' ? selection.colorHex : null
  const image =
    (selectedVariant ? variantImages(product, selectedVariant)[0] : undefined) ??
    (colorHex ? product.images.find((item) => item.colorHex === colorHex) : undefined) ??
    product.images[0] ??
    null
  const prices = candidates.map((variant) => variant.price)

  return {
    dimensions,
    selection,
    selectedVariant,
    missing: missingDimensions(product, selection, explicit),
    options: (dimension: VariantDimension) => optionStates(product, selection, dimension),
    choose,
    image,
    price: prices.length > 0 ? { min: Math.min(...prices), max: Math.max(...prices) } : priceRange(product),
  }
}
