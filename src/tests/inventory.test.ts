import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getAllProducts, getProducts, getVariantsBySku, updateProduct } from '@/dto/products'
import { effectiveOrderability } from '@/lib/catalog'
import { maxOrderQuantity, splitByStock, stockBadgeFor } from '@/lib/inventory'
import { importService } from '@/services/importService'
import { inventoryService } from '@/services/inventoryService'
import { orderService } from '@/services/orderService'
import { quoteService } from '@/services/quoteService'
import { ADMIN, buildCheckout, placeTestOrder, reload, resetWorld, testPayload } from '@/tests/helpers'
import { acceptAll } from '@/tests/resend-mock'
import type { ProductVariant } from '@/types/catalog'
import type { Order } from '@/types/order'

vi.mock('resend', async (importOriginal) => (await import('@/tests/resend-mock')).mockResendModule(await importOriginal()))

const SKU = 'APL-IP17-256-01'

beforeEach(async () => {
  await resetWorld()
  acceptAll()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

/** Switches tracking on for the SKU (product save) and receives `physical` units. */
async function track(sku: string, allowPreorder: boolean, physical: number): Promise<void> {
  const product = (await getAllProducts(ADMIN)).find((item) => item.variants.some((variant: ProductVariant) => variant.sku === sku))
  if (!product) throw new Error('sku missing')
  await updateProduct(product.id, { variants: product.variants.map((variant: ProductVariant) => (variant.sku === sku ? { ...variant, inventory: { ...variant.inventory, tracked: true, allowPreorder } } : variant)) }, ADMIN)
  if (physical > 0) await inventoryService.receiveStock({ sku, quantity: physical, reason: 'teszt beérkezés' }, ADMIN)
}

async function checkout(quantity: number, idempotencyKey?: string): Promise<Record<string, unknown>> {
  const input = await buildCheckout([SKU])
  const lines = (input.lines as { quantity: number }[]).map((line) => ({ ...line, quantity }))
  return { ...input, lines, ...(idempotencyKey ? { idempotencyKey } : {}) }
}

async function levels(): Promise<{ physical: number; reserved: number; available: number }> {
  const { levels: current } = await inventoryService.getStock(SKU, ADMIN)
  return { physical: current.physical, reserved: current.reserved, available: current.available }
}

async function movements(action: string): Promise<number> {
  const payload = await testPayload()
  return (await payload.count({ collection: 'inventory-movements', where: { and: [{ sku: { equals: SKU } }, { action: { equals: action } }] }, overrideAccess: true })).totalDocs
}

async function toReady(order: Order): Promise<Order> {
  let current = order
  for (const status of ['confirmed', 'procurement_in_progress', 'ready_for_collection'] as const) {
    current = await orderService.updateFulfillmentStatus({ reference: current.reference, status, expectedVersion: current.version }, ADMIN)
  }
  return current
}

describe('storefront availability rules', () => {
  const variant = (tracked: boolean, allowPreorder: boolean, available: number): ProductVariant => ({
    sku: 'X-1',
    attributes: { colorHex: null, colorLabel: null, storageGb: null, ramGb: null, caseSizeMm: null },
    price: 1000,
    orderability: 'preorderable',
    procurementEstimate: null,
    imageIds: [],
    inventory: { tracked, allowPreorder, available },
  })

  it('derives the badge from free stock and never disables preorders on zero stock by itself', () => {
    expect(stockBadgeFor([variant(true, true, 2), variant(true, true, 1)])).toBe('in_stock')
    expect(stockBadgeFor([variant(true, true, 2), variant(false, true, 0)])).toBe('some_in_stock')
    expect(stockBadgeFor([variant(false, true, 0)])).toBeNull()
    expect(splitByStock(variant(true, true, 2), 5)).toEqual({ inStock: 2, preorder: 3 })
    expect(splitByStock(variant(false, true, 0), 5)).toEqual({ inStock: 0, preorder: 5 })
    expect(maxOrderQuantity(variant(true, false, 2), 10)).toBe(2)
    expect(maxOrderQuantity(variant(true, true, 2), 10)).toBe(10)
    const product = { orderability: 'preorderable' } as Parameters<typeof effectiveOrderability>[0]
    expect(effectiveOrderability(product, variant(true, true, 0))).toBe('preorderable')
    expect(effectiveOrderability(product, variant(true, false, 0))).toBe('temporarily_unavailable')
    expect(effectiveOrderability(product, { ...variant(true, true, 5), orderability: 'discontinued' })).toBe('discontinued')
  })
})

describe('migration keeps existing behavior', () => {
  it('leaves existing variants untracked with no stock and orders them as preorders without reservations', async () => {
    const [lookup] = await getVariantsBySku([SKU])
    expect(lookup?.variant.inventory).toEqual({ tracked: false, allowPreorder: true, available: 0 })
    const quote = await quoteService.quoteCart([{ sku: SKU, quantity: 3, quoteToken: null }])
    expect(quote.lines[0]?.stock).toEqual({ tracked: false, allowPreorder: true, inStock: 0, preorder: 3, maxQuantity: null })
    const order = await placeTestOrder()
    const payload = await testPayload()
    expect((await payload.count({ collection: 'inventory-reservations', where: { order: { equals: Number(order.id) } }, overrideAccess: true })).totalDocs).toBe(0)
  })
})

describe('reservations at checkout', () => {
  it('reserves the in-stock part and records the rest as preorder (mixed quantities)', async () => {
    await track(SKU, true, 2)
    const quote = await quoteService.quoteCart([{ sku: SKU, quantity: 5, quoteToken: null }])
    expect(quote.lines[0]).toMatchObject({ status: 'ok', stock: { tracked: true, inStock: 2, preorder: 3, maxQuantity: null } })
    const result = await orderService.placeOrder(await checkout(5))
    expect(result.ok).toBe(true)
    expect(await levels()).toEqual({ physical: 2, reserved: 2, available: 0 })
    // Zero free stock still allows preorders.
    expect((await orderService.placeOrder(await checkout(1))).ok).toBe(true)
    expect(await levels()).toEqual({ physical: 2, reserved: 2, available: 0 })
  })

  it('lets concurrent checkouts never reserve the same units', async () => {
    await track(SKU, false, 2)
    // 4 parallel checkouts (each holds a pooled connection while it waits for the row lock).
    const inputs = await Promise.all(Array.from({ length: 4 }, () => checkout(1)))
    const results = await Promise.all(inputs.map((input) => orderService.placeOrder(input)))
    expect(results.filter((result) => result.ok)).toHaveLength(2)
    for (const failed of results.filter((result) => !result.ok)) expect(failed.ok ? '' : failed.message).toMatch(/elfogyott|legfeljebb/)
    expect(await levels()).toEqual({ physical: 2, reserved: 2, available: 0 })
    expect(await movements('reserve')).toBe(2)
  })

  it('reserves once for duplicate submissions with the same idempotency key', async () => {
    await track(SKU, true, 4)
    const input = await checkout(2)
    const [first, second] = await Promise.all([orderService.placeOrder(input), orderService.placeOrder(input)])
    const third = await orderService.placeOrder(input)
    expect(first.ok && second.ok && third.ok && first.reference === second.reference && second.reference === third.reference).toBe(true)
    expect(await levels()).toEqual({ physical: 4, reserved: 2, available: 2 })
    expect(await movements('reserve')).toBe(1)
  })

  it('enforces the available quantity on the server when preordering is not allowed', async () => {
    await track(SKU, false, 2)
    const quote = await quoteService.quoteCart([{ sku: SKU, quantity: 3, quoteToken: null }])
    expect(quote.lines[0]).toMatchObject({ status: 'insufficient_stock', stock: { maxQuantity: 2 } })
    const refused = await orderService.placeOrder(await checkout(3))
    expect(refused.ok).toBe(false)
    expect(refused.ok ? '' : refused.message).toMatch(/legfeljebb 2 db/)
    expect(await levels()).toEqual({ physical: 2, reserved: 0, available: 2 })
  })
})

describe('order lifecycle', () => {
  it('releases reservations exactly once on cancellation', async () => {
    await track(SKU, true, 3)
    const order = await placeTestOrder([SKU])
    expect(await levels()).toEqual({ physical: 3, reserved: 1, available: 2 })
    await orderService.cancelOrder({ reference: order.reference, note: 'teszt törlés', expectedVersion: order.version }, ADMIN)
    await expect(orderService.cancelOrder({ reference: order.reference, note: 'teszt törlés', expectedVersion: (await reload(order)).version }, ADMIN)).rejects.toThrow()
    expect(await levels()).toEqual({ physical: 3, reserved: 0, available: 3 })
    expect(await movements('release')).toBe(1)
    expect((await reload(order)).events.map((event) => event.type)).toContain('stock_released')
  })

  it('deducts fulfilled units once on completion; payment alone moves nothing; preorder units never touch stock', async () => {
    await track(SKU, true, 2)
    const placed = await orderService.placeOrder(await checkout(3))
    if (!placed.ok) throw new Error(placed.message)
    const created = await orderService.getOrderForCustomer(placed.reference, placed.accessToken)
    if (!created) throw new Error('order missing')
    const ready = await toReady(created)
    const paid = await orderService.recordHandover({ orderId: ready.id, receipt: false, payment: true, complete: false, expectedVersion: ready.version }, ADMIN)
    expect(await levels()).toEqual({ physical: 2, reserved: 2, available: 0 })
    const done = await orderService.recordHandover({ orderId: paid.id, receipt: true, payment: false, complete: true, expectedVersion: paid.version }, ADMIN)
    expect(done.fulfillmentStatus).toBe('completed')
    expect(await levels()).toEqual({ physical: 0, reserved: 0, available: 0 })
    // Retried completion changes nothing.
    await orderService.recordHandover({ orderId: done.id, receipt: true, payment: true, complete: true, expectedVersion: done.version }, ADMIN)
    expect(await levels()).toEqual({ physical: 0, reserved: 0, available: 0 })
    expect(await movements('fulfil')).toBe(1)
  })
})

describe('admin stock actions', () => {
  it('records receipts once per request and refuses corrections below the reservations', async () => {
    await track(SKU, true, 0)
    await inventoryService.receiveStock({ sku: SKU, quantity: 5, reason: 'szállítólevél 1', requestId: 'keres-0000-0001' }, ADMIN)
    const repeat = await inventoryService.receiveStock({ sku: SKU, quantity: 5, reason: 'szállítólevél 1', requestId: 'keres-0000-0001' }, ADMIN)
    expect(repeat.duplicate).toBe(true)
    expect(await levels()).toEqual({ physical: 5, reserved: 0, available: 5 })
    await orderService.placeOrder(await checkout(3))
    await expect(inventoryService.correctStock({ sku: SKU, physicalCount: 2, reason: 'leltár' }, ADMIN)).rejects.toThrow(/foglalás/)
    await inventoryService.correctStock({ sku: SKU, physicalCount: 4, reason: 'leltár' }, ADMIN)
    expect(await levels()).toEqual({ physical: 4, reserved: 3, available: 1 })
    await expect(inventoryService.receiveStock({ sku: SKU, quantity: 2, reason: '' }, ADMIN)).rejects.toThrow(/indoklás/i)
    await expect(inventoryService.receiveStock({ sku: SKU, quantity: 1.5, reason: 'hibás' }, ADMIN)).rejects.toThrow(/egész/)
    await expect(inventoryService.receiveStock({ sku: SKU, quantity: 1, reason: 'látogató' }, { kind: 'anonymous' })).rejects.toThrow()
    // The history is append-only.
    const payload = await testPayload()
    const first = (await payload.find({ collection: 'inventory-movements', limit: 1, overrideAccess: true })).docs[0]
    if (!first) throw new Error('movement missing')
    await expect(payload.update({ collection: 'inventory-movements', id: first.id, data: { reason: 'átírva' }, overrideAccess: true })).rejects.toThrow()
  })

  it('refuses stock for a variant whose tracking is off', async () => {
    await expect(inventoryService.receiveStock({ sku: SKU, quantity: 1, reason: 'teszt' }, ADMIN)).rejects.toThrow(/készletkövetés/)
  })
})

describe('CSV import', () => {
  it('keeps tracking and stock when the columns are omitted (old files)', async () => {
    await track(SKU, true, 4)
    await importService.applyImport(`product_id;sku;price_huf\nprod-iphone-17;${SKU};459990`, ADMIN)
    const [lookup] = await getVariantsBySku([SKU])
    expect(lookup?.variant.inventory).toMatchObject({ tracked: true, available: 4 })
    expect(await levels()).toEqual({ physical: 4, reserved: 0, available: 4 })
  })

  it('shows the stock change in the dry run and applies it once per job, also when the job is run again', async () => {
    const csv = `product_id;sku;track_inventory;stock_quantity\nprod-iphone-17;${SKU};igen;7`
    const preview = await importService.previewImport(csv, ADMIN)
    expect(preview.errors).toEqual([])
    expect(preview.stockChanges).toEqual([{ row: 2, sku: SKU, tracking: 'on', physicalBefore: 0, physicalAfter: 7, reserved: 0 }])
    expect(await levels()).toEqual({ physical: 0, reserved: 0, available: 0 })
    const job = await importService.createJob('keszlet.csv', csv, ADMIN)
    expect((await importService.runJob(job.id, ADMIN)).status).toBe('completed')
    await importService.runJob(job.id, ADMIN)
    expect(await levels()).toEqual({ physical: 7, reserved: 0, available: 7 })
    expect(await movements('import')).toBe(1)
    // The same adjustment key applied again (retry after an interruption) changes nothing.
    const again = await inventoryService.importStock({ sku: SKU, physicalCount: 9, reason: 'CSV-import (2. sor)', idempotencyKey: `import:job-${job.id}:${SKU}` }, ADMIN)
    expect(again.duplicate).toBe(true)
    expect(await levels()).toEqual({ physical: 7, reserved: 0, available: 7 })
  })

  it('rejects invalid quantities with row-level errors', async () => {
    await track(SKU, true, 3)
    await orderService.placeOrder(await checkout(2))
    const header = 'product_id;sku;track_inventory;stock_quantity'
    const messagesOf = async (csv: string): Promise<string[]> => (await importService.previewImport(csv, ADMIN)).errors.map((error) => `${error.row}:${error.column}:${error.message}`)
    // Cell format errors (whole units only, yes/no flags).
    const cells = await messagesOf(`${header}\nprod-iphone-17;APL-IP17-256-02;igen;2,5\nprod-iphone-17;APL-IP17-512-01;igen;-1\nprod-iphone-17;APL-IP17-512-02;talan;`)
    expect(cells.some((message) => message.startsWith('2:stock_quantity:') && /Egész szám/.test(message))).toBe(true)
    expect(cells.some((message) => message.startsWith('3:stock_quantity:') && /Egész szám/.test(message))).toBe(true)
    expect(cells.some((message) => message.startsWith('4:track_inventory:'))).toBe(true)
    // Valid cells that break a stock rule: below the reservations, or a quantity without tracking.
    const rules = await messagesOf(`${header}\nprod-iphone-17;${SKU};;1\nprod-iphone-17;APL-IP17-512-01;nem;4`)
    expect(rules.some((message) => message.startsWith('2:stock_quantity:') && /foglalt 2 db/.test(message))).toBe(true)
    expect(rules.some((message) => message.startsWith('3:stock_quantity:') && /készletkövetett/.test(message))).toBe(true)
    expect(await levels()).toEqual({ physical: 3, reserved: 2, available: 1 })
  })
})

describe('initial stock and drafts', () => {
  type VariantRow = { sku: string; price: number; orderability: 'preorderable'; trackInventory?: boolean; initialStock?: number | null; colorHex?: string | null }

  async function createDraft(variants: VariantRow[]): Promise<string> {
    const payload = await testPayload()
    const template = (await payload.find({ collection: 'products', where: { id: { equals: 'prod-iphone-17' } }, depth: 0, overrideAccess: true })).docs[0]
    if (!template) throw new Error('seed missing')
    const doc = await payload.create({
      collection: 'products',
      data: { name: 'Készletes termék', slug: 'keszletes-termek', model: 'K1', brand: template.brand, categories: template.categories, orderability: 'preorderable', variants, _status: 'draft' },
      draft: true,
      overrideAccess: true,
    })
    return doc.id
  }

  async function movementCount(sku: string): Promise<number> {
    const payload = await testPayload()
    return (await payload.count({ collection: 'inventory-movements', where: { sku: { equals: sku } }, overrideAccess: true })).totalDocs
  }

  it('keeps initial stock in drafts without touching inventory, books it once on publish, never again', async () => {
    const payload = await testPayload()
    const id = await createDraft([{ sku: 'KESZ-NEW-1', price: 1000, orderability: 'preorderable', trackInventory: true, initialStock: 4 }])
    // Repeated draft saves (and autosaves) keep the value and change no stock.
    for (const name of ['Készletes termék 2', 'Készletes termék 3']) await payload.update({ collection: 'products', id, data: { name }, draft: true, overrideAccess: true })
    const draft = await payload.findByID({ collection: 'products', id, draft: true, depth: 0, overrideAccess: true })
    expect(draft.variants[0]?.initialStock).toBe(4)
    expect((await payload.count({ collection: 'inventory-items', where: { sku: { equals: 'KESZ-NEW-1' } }, overrideAccess: true })).totalDocs).toBe(0)
    expect(await movementCount('KESZ-NEW-1')).toBe(0)
    // Draft-only variants are not purchasable.
    expect(await getVariantsBySku(['KESZ-NEW-1'])).toEqual([])

    await payload.update({ collection: 'products', id, data: { ...draft, _status: 'published' }, overrideAccess: true })
    const published = await payload.findByID({ collection: 'products', id, depth: 0, overrideAccess: true })
    expect(published.variants[0]?.initialStock ?? null).toBeNull()
    expect((await inventoryService.getStock('KESZ-NEW-1', ADMIN)).levels).toEqual({ sku: 'KESZ-NEW-1', physical: 4, reserved: 0, available: 4 })
    expect((await getVariantsBySku(['KESZ-NEW-1']))[0]?.variant.inventory).toEqual({ tracked: true, allowPreorder: true, available: 4 })

    // Publishing again (and resending the old value) books nothing twice.
    await payload.update({ collection: 'products', id, data: { name: 'Készletes termék 4', _status: 'published' }, overrideAccess: true })
    await payload.update({ collection: 'products', id, data: { variants: published.variants.map((variant) => ({ ...variant, initialStock: 4 })), _status: 'published' }, overrideAccess: true })
    expect(await movementCount('KESZ-NEW-1')).toBe(1)
    expect((await inventoryService.getStock('KESZ-NEW-1', ADMIN)).levels.physical).toBe(4)

    // Later changes go through the stock actions; initial stock is refused once there is history.
    await inventoryService.receiveStock({ sku: 'KESZ-NEW-1', quantity: 2, reason: 'utánrendelés' }, ADMIN)
    const current = await payload.findByID({ collection: 'products', id, depth: 0, overrideAccess: true })
    await expect(payload.update({ collection: 'products', id, data: { variants: current.variants.map((variant) => ({ ...variant, initialStock: 9 })), _status: 'published' }, overrideAccess: true })).rejects.toThrow(/nyitókészlet helyett/)
    expect((await inventoryService.getStock('KESZ-NEW-1', ADMIN)).levels.physical).toBe(6)
  })

  it('saves products without tracking as before (no inventory rows, no movements)', async () => {
    const payload = await testPayload()
    const id = await createDraft([{ sku: 'KESZ-OFF-1', price: 1000, orderability: 'preorderable' }])
    await payload.update({ collection: 'products', id, data: { _status: 'published' }, overrideAccess: true })
    expect((await payload.count({ collection: 'inventory-items', where: { sku: { equals: 'KESZ-OFF-1' } }, overrideAccess: true })).totalDocs).toBe(0)
    expect((await getVariantsBySku(['KESZ-OFF-1']))[0]?.variant.inventory).toEqual({ tracked: false, allowPreorder: true, available: 0 })
  })
})

describe('database error diagnostics', () => {
  it('logs the cause chain without SQL text or parameters', async () => {
    const { describeErrorChain } = await import('@/collections/utils/diagnostics')
    const pgError = Object.assign(new Error('column "x" does not exist'), { name: 'error', code: '42703', table: 'products', column: 'x', detail: 'Key (email)=(a@b.hu)' })
    const failed = Object.assign(new Error('Failed query: select "email" from "users" where "email" = $1\nparams: a@b.hu'), { cause: pgError })
    const chain = describeErrorChain(failed)
    expect(chain[1]).toEqual({ name: 'error', sqlstate: '42703', message: 'column "x" does not exist', table: 'products', column: 'x', constraint: null })
    expect(JSON.stringify(chain)).not.toMatch(/a@b\.hu|select/)
    const timeout = describeErrorChain(Object.assign(new Error('Failed query: select 1'), { cause: new Error('timeout exceeded when trying to connect') }))
    expect(timeout[1]?.message).toBe('timeout exceeded when trying to connect')
  })
})

describe('availability listing filter (Elérhetőség)', () => {
  const IPHONE = 'prod-iphone-17'

  /** Tracks every variant of the product with the given preorder permission (no stock yet). */
  async function trackProduct(productId: string, allowPreorder: boolean): Promise<void> {
    const product = (await getAllProducts(ADMIN)).find((item) => item.id === productId)
    if (!product) throw new Error('product missing')
    await updateProduct(productId, { variants: product.variants.map((variant: ProductVariant) => ({ ...variant, inventory: { ...variant.inventory, tracked: true, allowPreorder } })) }, ADMIN)
  }

  async function ids(availability: ('in_stock' | 'preorder')[], extra: Parameters<typeof getProducts>[0] = {}): Promise<string[]> {
    return (await getProducts({ availability, pageSize: 48, ...extra })).items.map((product) => product.id).sort()
  }

  it('filters by in stock, preorderable, either (OR) or none, on the same variant as the other filters', async () => {
    const all = await ids([])
    expect(all.length).toBeGreaterThan(2)
    // Untracked catalog: everything orderable is preorderable, nothing is in stock. Listed but unavailable products are excluded.
    const preorderable = await ids(['preorder'])
    const excluded = (await getProducts({ pageSize: 48 })).items.filter((product) => !preorderable.includes(product.id))
    expect(excluded.length).toBeGreaterThan(0)
    for (const product of excluded) expect(product.variants.every((variant: ProductVariant) => effectiveOrderability(product, variant) !== 'preorderable')).toBe(true)
    expect(await ids(['in_stock'])).toEqual([])

    // iPhone 17: stock-only (no preordering), one variant with free stock. Mixed product (Samsung A57): one variant in stock, preordering allowed.
    await trackProduct(IPHONE, false)
    await inventoryService.receiveStock({ sku: SKU, quantity: 2, reason: 'teszt' }, ADMIN)
    const samsung = (await getVariantsBySku(['SAM-A57-128-01']))[0]?.product.id
    if (!samsung) throw new Error('seed missing')
    await track('SAM-A57-128-01', true, 1)

    expect(await ids(['in_stock'])).toEqual([IPHONE, samsung].sort())
    expect(await ids(['preorder'])).toEqual(preorderable.filter((id) => id !== IPHONE))
    expect(await ids(['preorder', 'in_stock'])).toEqual(preorderable)

    // Same variant: only the iPhone's in-stock variant has its color; a sibling color with no stock and no preordering matches nothing.
    const [lookup] = await getVariantsBySku([SKU])
    const sibling = lookup?.product.variants.find((variant: ProductVariant) => variant.attributes.colorHex !== lookup.variant.attributes.colorHex)
    if (!lookup?.variant.attributes.colorHex || !sibling?.attributes.colorHex) throw new Error('seed colors missing')
    expect(await ids(['in_stock'], { colors: [lookup.variant.attributes.colorHex] })).toContain(IPHONE)
    expect(await ids(['in_stock', 'preorder'], { colors: [sibling.attributes.colorHex] })).not.toContain(IPHONE)
    expect(await ids(['in_stock'], { storageGb: [512] })).not.toContain(IPHONE)

    // Fully reserved stock: neither in stock nor (for a stock-only variant) preorderable.
    expect((await orderService.placeOrder(await checkout(2))).ok).toBe(true)
    expect(await ids(['in_stock'])).toEqual([samsung])
    expect(await ids(['preorder', 'in_stock'])).not.toContain(IPHONE)

    // Unavailable variants never count, whatever the stock.
    await inventoryService.receiveStock({ sku: SKU, quantity: 1, reason: 'teszt' }, ADMIN)
    await updateProduct(IPHONE, { orderability: 'temporarily_unavailable' }, ADMIN)
    expect(await ids(['in_stock'])).toEqual([samsung])
    await updateProduct(IPHONE, { orderability: 'preorderable' }, ADMIN)

    // Filtering happens before pagination and totals.
    const first = await getProducts({ availability: ['in_stock'], pageSize: 1, page: 1 })
    const second = await getProducts({ availability: ['in_stock'], pageSize: 1, page: 2 })
    expect([first.totalItems, first.totalPages, second.totalItems, first.items.length, second.items.length]).toEqual([2, 2, 2, 1, 1])
    expect([first.items[0]?.id, second.items[0]?.id].sort()).toEqual([IPHONE, samsung].sort())
    const both = await getProducts({ availability: ['preorder', 'in_stock'], pageSize: 5 })
    expect(both.totalItems).toBe(preorderable.length)
  })

  it('reads and writes the URL parameter, including earlier in-stock links', async () => {
    const { listingQueryToParams, parseListingParams } = await import('@/schemas/listing')
    expect(parseListingParams({ elerhetoseg: 'raktaron,elorendelheto' }).availability).toEqual(['preorder', 'in_stock'])
    expect(parseListingParams({ elerhetoseg: 'raktaron,ismeretlen' }).availability).toEqual(['in_stock'])
    expect(parseListingParams({ raktaron: '1' }).availability).toEqual(['in_stock'])
    expect(parseListingParams({}).availability).toBeUndefined()
    expect(listingQueryToParams({ availability: ['in_stock', 'preorder'], page: 3 }).toString()).toBe('elerhetoseg=elorendelheto%2Craktaron&oldal=3')
  })
})
