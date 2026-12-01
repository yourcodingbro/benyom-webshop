import 'server-only'

import type { PayloadRequest } from 'payload'

import { writeAuditEvents } from '@/collections/hooks/orderHooks'
import { applyStockMovement, readStockLevels, reserveOrderStock, type ReservationLine, type StockMovementInput, type StockMovementResult } from '@/collections/utils/inventory'
import { payloadClient, withTransaction } from '@/dto/payload'
import { assertAdminOrSystem } from '@/lib/authorization'
import { AppError } from '@/lib/errors'
import type { AuthorizationContext } from '@/types/auth'
import type { InventoryActor, LineStockSplit, StockLevels } from '@/types/inventory'

/* Inventory data access. All stock changes go through the locked primitives in collections/utils/inventory. */

/** Refusals raised under the row lock (APIError 400/409) become actionable AppErrors. */
function toAppError(error: unknown): AppError | null {
  const status = error instanceof Error && 'status' in error ? (error as { status: unknown }).status : null
  if (status === 409 && error instanceof Error) return new AppError('CONFLICT', error.message)
  if (status === 400 && error instanceof Error) return new AppError('VALIDATION', error.message)
  return null
}

/** Current levels per SKU, unlocked (storefront display, quotes). SKUs without a row have no stock. */
export async function getStockLevels(skus: string[]): Promise<Map<string, StockLevels>> {
  return readStockLevels(undefined, await payloadClient(), skus)
}

/** Whether the SKU has an inventory row with tracking switched on, and its levels. Admin/system only. */
export async function getInventoryItem(sku: string, auth: AuthorizationContext): Promise<{ tracked: boolean; levels: StockLevels } | null> {
  // A row exists once the SKU was published with tracking on.
  assertAdminOrSystem(auth)
  const payload = await payloadClient()
  const found = await payload.find({ collection: 'inventory-items', where: { sku: { equals: sku } }, limit: 1, depth: 0, overrideAccess: true })
  const doc = found.docs[0]
  return doc ? { tracked: doc.tracked === true, levels: { sku, physical: doc.physical, reserved: doc.reserved, available: doc.physical - doc.reserved } } : null
}

/** One locked, recorded stock change in its own transaction. */
export async function addStockMovement(input: StockMovementInput, auth: AuthorizationContext): Promise<StockMovementResult> {
  assertAdminOrSystem(auth)
  try {
    return await withTransaction((req: PayloadRequest) => applyStockMovement(req, input))
  } catch (error: unknown) {
    throw toAppError(error) ?? error
  }
}

/**
 * Reserves stock for a new order inside the order's own transaction (see addOrder's `inTransaction`)
 * and records the split in the order's audit trail.
 */
export async function reserveStockForOrder(req: PayloadRequest, order: { id: number; reference: string }, lines: ReservationLine[], actor: InventoryActor): Promise<LineStockSplit[]> {
  try {
    const splits = await reserveOrderStock(req, order, lines, actor)
    const reserved = splits.filter((split: LineStockSplit) => split.inStock > 0)
    if (reserved.length > 0) {
      const units = reserved.reduce((total: number, split: LineStockSplit) => total + split.inStock, 0)
      await writeAuditEvents(req, order, [
        { type: 'stock_reserved', actor: { type: 'system', label: 'készlet' }, message: `Raktárról lefoglalva: ${units} db.`, newValue: splits.filter((split: LineStockSplit) => lines.find((line) => line.lineId === split.lineId)?.tracked) },
      ])
    }
    return splits
  } catch (error: unknown) {
    throw toAppError(error) ?? error
  }
}

/** Active, released and fulfilled reservations of one order (customer order page, admin). */
export async function getOrderReservations(orderId: string): Promise<{ lineId: string; sku: string; quantity: number; status: string }[]> {
  const payload = await payloadClient()
  const found = await payload.find({ collection: 'inventory-reservations', where: { order: { equals: Number(orderId) } }, pagination: false, depth: 0, overrideAccess: true })
  return found.docs.map((doc) => ({ lineId: doc.lineId, sku: doc.sku, quantity: doc.quantity, status: doc.status }))
}
