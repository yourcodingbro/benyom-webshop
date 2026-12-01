import { APIError, type PayloadRequest } from 'payload'

import { lockRow } from '@/collections/utils/db'
import { clock } from '@/lib/clock'
import type { InventoryAction, InventoryActor, LineStockSplit, StockLevels } from '@/types/inventory'

/*
 * Inventory primitives, always inside the caller's open transaction (`req`). Every change locks the
 * SKU's inventory row (SELECT … FOR UPDATE), so concurrent checkouts, admin actions and imports are
 * serialized per SKU, and writes the append-only movement in the same transaction. Used by the Orders
 * and Products hooks and by the inventory DTO; the Payload CLI loads this file, so it stays free of
 * server-only modules.
 */

export type StockMovementInput = {
  sku: string
  action: InventoryAction
  physicalDelta: number
  reservedDelta: number
  /** Counted quantity (correction, import): the physical delta is computed under the lock instead. */
  targetPhysical?: number
  reason: string | null
  orderId?: number | null
  orderReference?: string | null
  actor: InventoryActor
  /** One logical adjustment = one key; a repeat changes nothing and returns `duplicate: true`. */
  idempotencyKey: string
}

export type StockMovementResult = { levels: StockLevels; duplicate: boolean }

type ItemRow = { id: number; physical: number; reserved: number }

function levelsOf(sku: string, row: { physical: number; reserved: number } | null): StockLevels {
  const physical = row ? Number(row.physical) : 0
  const reserved = row ? Number(row.reserved) : 0
  return { sku, physical, reserved, available: physical - reserved }
}

async function findItemId(req: PayloadRequest, sku: string): Promise<number | null> {
  const found = await req.payload.find({ collection: 'inventory-items', where: { sku: { equals: sku } }, limit: 1, depth: 0, req, overrideAccess: true })
  return found.docs[0]?.id ?? null
}

/** Locks the SKU's row; null when the SKU has no inventory row (tracking never switched on). */
async function lockItem(req: PayloadRequest, sku: string): Promise<(ItemRow & { tracked: boolean }) | null> {
  const id = await findItemId(req, sku)
  if (id === null) return null
  const row = await lockRow(req, 'inventory-items', id)
  return row ? { id, physical: Number(row.physical), reserved: Number(row.reserved), tracked: row.tracked === true } : null
}

/** Current levels without locking (display, quotes). Unknown SKUs have no stock. */
export async function readStockLevels(req: PayloadRequest | undefined, payload: PayloadRequest['payload'], skus: string[]): Promise<Map<string, StockLevels>> {
  const unique = [...new Set(skus)]
  const levels = new Map<string, StockLevels>(unique.map((sku: string) => [sku, levelsOf(sku, null)]))
  if (unique.length === 0) return levels
  const found = await payload.find({ collection: 'inventory-items', where: { sku: { in: unique } }, pagination: false, depth: 0, req, overrideAccess: true })
  for (const doc of found.docs) levels.set(doc.sku, levelsOf(doc.sku, { physical: doc.physical, reserved: doc.reserved }))
  return levels
}

/**
 * Applies one stock change under the row lock and records it. Physical stock never goes negative and
 * never below the active reservations; such a change is refused (409) and nothing is written.
 */
export async function applyStockMovement(req: PayloadRequest, input: StockMovementInput): Promise<StockMovementResult> {
  const row = await lockItem(req, input.sku)
  // Checked under the lock, so two concurrent attempts with the same key cannot both apply.
  const repeat = await req.payload.find({ collection: 'inventory-movements', where: { idempotencyKey: { equals: input.idempotencyKey } }, limit: 1, depth: 0, req, overrideAccess: true })
  if (repeat.totalDocs > 0) return { levels: levelsOf(input.sku, row), duplicate: true }
  if (!row) throw new APIError(`A(z) ${input.sku} változatnál nincs bekapcsolva a készletkövetés. Kapcsolja be a változatnál, és mentse a terméket.`, 409)
  // Order settlements always apply; new stock is only booked on variants whose tracking is on.
  if (!row.tracked && (input.action === 'receive' || input.action === 'correction' || input.action === 'import')) {
    throw new APIError(`A(z) ${input.sku} változatnál ki van kapcsolva a készletkövetés.`, 409)
  }
  const physicalDelta = input.targetPhysical === undefined ? input.physicalDelta : input.targetPhysical - row.physical
  if (physicalDelta === 0 && input.reservedDelta === 0) return { levels: levelsOf(input.sku, row), duplicate: false }
  const physical = row.physical + physicalDelta
  const reserved = row.reserved + input.reservedDelta
  if (physical < 0) throw new APIError(`A(z) ${input.sku} fizikai készlete nem lehet negatív (jelenleg ${row.physical} db).`, 409)
  if (reserved < 0) throw new APIError(`A(z) ${input.sku} foglalt mennyisége nem lehet negatív.`, 409)
  if (reserved > physical) {
    throw new APIError(`A(z) ${input.sku} fizikai készlete nem lehet kevesebb az aktív foglalásoknál (${reserved} db foglalva, a művelet után ${physical} db maradna).`, 409)
  }
  await req.payload.update({ collection: 'inventory-items', id: row.id, data: { physical, reserved, available: physical - reserved }, req, overrideAccess: true, depth: 0 })
  await req.payload.create({
    collection: 'inventory-movements',
    data: {
      idempotencyKey: input.idempotencyKey,
      item: row.id,
      sku: input.sku,
      action: input.action,
      physicalDelta,
      reservedDelta: input.reservedDelta,
      physicalAfter: physical,
      reservedAfter: reserved,
      order: input.orderId ?? null,
      orderReference: input.orderReference ?? null,
      reason: input.reason,
      actorType: input.actor.type,
      actorUser: input.actor.type === 'admin' && typeof input.actor.userId === 'number' ? input.actor.userId : null,
      actorLabel: input.actor.label,
      at: clock.nowIso(),
    },
    req,
    overrideAccess: true,
  })
  return { levels: { sku: input.sku, physical, reserved, available: physical - reserved }, duplicate: false }
}

/**
 * Books a newly tracked SKU's initial stock when its product is published: once per SKU (key
 * `initial:<SKU>`), and only while the SKU has no stock history yet; later changes go through
 * "Készlet bevételezése" / "Készletkorrekció".
 */
export async function applyInitialStock(req: PayloadRequest, sku: string, quantity: number, actor: InventoryActor): Promise<void> {
  const history = await req.payload.count({ collection: 'inventory-movements', where: { and: [{ sku: { equals: sku } }, { idempotencyKey: { not_equals: `initial:${sku}` } }] }, req, overrideAccess: true })
  if (history.totalDocs > 0) throw new APIError(`A(z) ${sku} változatnak már van készlete; nyitókészlet helyett használja a „Készlet bevételezése” vagy a „Készletkorrekció” műveletet.`, 400)
  await applyStockMovement(req, { sku, action: 'receive', physicalDelta: quantity, reservedDelta: 0, reason: 'Nyitókészlet (a termék közzétételekor).', actor, idempotencyKey: `initial:${sku}` })
}

export type ReservationLine = { lineId: string; sku: string; quantity: number; tracked: boolean; allowPreorder: boolean }

/**
 * Reserves what the stock covers for each tracked line of a new order; the rest is preorder quantity.
 * SKUs are locked in a fixed order so concurrent checkouts never deadlock. When a line needs more than
 * the available stock and preordering is not allowed, the whole order transaction is refused (409).
 */
export async function reserveOrderStock(req: PayloadRequest, order: { id: number; reference: string }, lines: ReservationLine[], actor: InventoryActor): Promise<LineStockSplit[]> {
  const splits: LineStockSplit[] = []
  for (const line of [...lines].sort((a: ReservationLine, b: ReservationLine) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0))) {
    if (!line.tracked) {
      splits.push({ lineId: line.lineId, sku: line.sku, inStock: 0, preorder: line.quantity })
      continue
    }
    const row = await lockItem(req, line.sku)
    const available = row?.tracked ? Math.max(row.physical - row.reserved, 0) : 0
    const inStock = Math.min(line.quantity, available)
    const preorder = line.quantity - inStock
    if (preorder > 0 && !line.allowPreorder) {
      throw new APIError(
        available > 0 ? `A(z) ${line.sku} változatból jelenleg csak ${available} db rendelhető. Csökkentse a mennyiséget.` : `A(z) ${line.sku} változat időközben elfogyott. Távolítsa el a kosárból.`,
        409,
      )
    }
    if (inStock > 0) {
      await req.payload.create({
        collection: 'inventory-reservations',
        data: { order: order.id, orderReference: order.reference, lineId: line.lineId, sku: line.sku, quantity: inStock, status: 'active' },
        req,
        overrideAccess: true,
      })
      await applyStockMovement(req, {
        sku: line.sku,
        action: 'reserve',
        physicalDelta: 0,
        reservedDelta: inStock,
        reason: null,
        orderId: order.id,
        orderReference: order.reference,
        actor,
        idempotencyKey: `reserve:${order.id}:${line.lineId}`,
      })
    }
    splits.push({ lineId: line.lineId, sku: line.sku, inStock, preorder })
  }
  return splits
}

/**
 * Ends the order's active reservations exactly once: `release` (cancelled) frees the units, `fulfil`
 * (completed) also removes them from physical stock. Preorder quantities were never reserved, so they
 * never touch the stock. Repeats find no active reservation and change nothing.
 */
export async function settleOrderReservations(req: PayloadRequest, order: { id: number; reference: string }, outcome: 'release' | 'fulfil', actor: InventoryActor): Promise<number> {
  const active = await req.payload.find({
    collection: 'inventory-reservations',
    where: { and: [{ order: { equals: order.id } }, { status: { equals: 'active' } }] },
    sort: 'sku',
    pagination: false,
    depth: 0,
    req,
    overrideAccess: true,
  })
  let units = 0
  for (const reservation of active.docs) {
    const locked = await lockRow(req, 'inventory-reservations', reservation.id)
    if (!locked || locked.status !== 'active') continue
    const quantity = Number(reservation.quantity)
    await req.payload.update({
      collection: 'inventory-reservations',
      id: reservation.id,
      data: { status: outcome === 'release' ? 'released' : 'fulfilled', settledAt: clock.nowIso() },
      req,
      overrideAccess: true,
      depth: 0,
    })
    await applyStockMovement(req, {
      sku: reservation.sku,
      action: outcome,
      physicalDelta: outcome === 'fulfil' ? -quantity : 0,
      reservedDelta: -quantity,
      reason: outcome === 'release' ? 'Rendelés törölve.' : 'Rendelés teljesítve (átadva).',
      orderId: order.id,
      orderReference: order.reference,
      actor,
      idempotencyKey: `${outcome}:${reservation.id}`,
    })
    units += quantity
  }
  return units
}

type TrackedVariant = { sku?: string | null; trackInventory?: boolean | null }

/**
 * Keeps one inventory row per tracked SKU of the product (created at 0, never with invented stock),
 * with the product name for the admin list. A variant whose tracking is switched off keeps its row
 * and history, marked as not tracked.
 */
export async function syncProductInventory(req: PayloadRequest, product: { id: string; name?: string | null; variants?: TrackedVariant[] | null }): Promise<void> {
  const variants = (product.variants ?? []).filter((variant: TrackedVariant): variant is { sku: string; trackInventory?: boolean | null } => typeof variant.sku === 'string' && variant.sku !== '')
  const tracked = new Set(variants.filter((variant) => variant.trackInventory === true).map((variant) => variant.sku))
  const existing = await req.payload.find({
    collection: 'inventory-items',
    where: { or: [{ product: { equals: product.id } }, ...(tracked.size > 0 ? [{ sku: { in: [...tracked] } }] : [])] },
    pagination: false,
    depth: 0,
    req,
    overrideAccess: true,
  })
  const bySku = new Map(existing.docs.map((doc) => [doc.sku, doc]))
  for (const sku of tracked) {
    const doc = bySku.get(sku)
    const data = { product: product.id, productName: product.name ?? '', tracked: true }
    if (!doc) await req.payload.create({ collection: 'inventory-items', data: { sku, physical: 0, reserved: 0, available: 0, ...data }, req, overrideAccess: true })
    else if (doc.tracked !== true || doc.productName !== data.productName || (typeof doc.product === 'string' ? doc.product : doc.product?.id) !== product.id) {
      await req.payload.update({ collection: 'inventory-items', id: doc.id, data, req, overrideAccess: true, depth: 0 })
    }
  }
  for (const doc of existing.docs) {
    if (!tracked.has(doc.sku) && doc.tracked) await req.payload.update({ collection: 'inventory-items', id: doc.id, data: { tracked: false }, req, overrideAccess: true, depth: 0 })
  }
}
