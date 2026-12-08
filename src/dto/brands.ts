import 'server-only'

import { toBrand } from '@/dto/catalog-mappers'
import { isUniqueViolation, payloadClient } from '@/dto/payload'
import { rankByWeeklySales } from '@/dto/popularity'
import { assertAdminOrSystem } from '@/lib/authorization'
import { clock } from '@/lib/clock'
import { AppError } from '@/lib/errors'
import { STOREFRONT_TAGS, storefrontCache } from '@/lib/storefront-cache'
import type { AuthorizationContext } from '@/types/auth'
import type { Brand } from '@/types/catalog'

/** Uncached: for writers that must see their own changes (CSV import). The storefront uses getBrands. */
export async function loadBrands(): Promise<Brand[]> {
  const payload = await payloadClient()
  // Manual drag-and-drop order; id breaks ties deterministically.
  const result = await payload.find({ collection: 'brands', sort: ['_order', 'id'], pagination: false, depth: 0 })
  return result.docs.map(toBrand)
}

/** Most popular brands: units sold in the last seven days, then manual order (see dto/popularity). */
async function loadPopularBrands(limit: number): Promise<Brand[]> {
  const ranked = await rankByWeeklySales('brand', limit, clock.now())
  const payload = await payloadClient()
  const result = await payload.find({ collection: 'brands', where: { id: { in: ranked.map((row) => row.id) } }, pagination: false, depth: 0 })
  const byId = new Map(result.docs.map((doc) => [doc.id, toBrand(doc)]))
  return ranked.map((row) => byId.get(row.id)).filter((brand): brand is Brand => brand !== undefined)
}

async function loadBrandBySlug(slug: string): Promise<Brand | null> {
  const payload = await payloadClient()
  const result = await payload.find({ collection: 'brands', where: { slug: { equals: slug } }, limit: 1, depth: 0 })
  const doc = result.docs[0]
  return doc ? toBrand(doc) : null
}

export async function addBrand(input: Omit<Brand, 'id'> & { id?: string }, auth: AuthorizationContext): Promise<Brand> {
  assertAdminOrSystem(auth)
  const payload = await payloadClient()
  try {
    const doc = await payload.create({ collection: 'brands', data: { ...input, id: input.id ?? `brand-${input.slug}` }, overrideAccess: true })
    return toBrand(doc)
  } catch (error: unknown) {
    if (isUniqueViolation(error)) throw new AppError('CONFLICT', 'Ez a márka már létezik.')
    throw error
  }
}

/* Storefront reads through the shared data cache (tag: catalog; see lib/storefront-cache). */
export const getBrands: () => Promise<Brand[]> = storefrontCache('brands', loadBrands, [STOREFRONT_TAGS.catalog])
export const getBrandBySlug: (slug: string) => Promise<Brand | null> = storefrontCache('brand-by-slug', loadBrandBySlug, [STOREFRONT_TAGS.catalog])
/** The 7-day sales window moves with time, not with admin writes: refreshed every 5 minutes. */
export const getPopularBrands: (limit: number) => Promise<Brand[]> = storefrontCache('popular-brands', loadPopularBrands, [STOREFRONT_TAGS.catalog], 300)
