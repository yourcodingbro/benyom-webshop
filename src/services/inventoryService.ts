import 'server-only'

import { randomUUID } from 'node:crypto'

import { addStockMovement, getInventoryItem } from '@/dto/inventory'
import { actorOf } from '@/lib/audit'
import { assertAdminOrSystem } from '@/lib/authorization'
import { AppError } from '@/lib/errors'
import type { AuthorizationContext } from '@/types/auth'
import type { InventoryActor, StockLevels } from '@/types/inventory'

/** Upper bound of one receipt / counted quantity; guards against typos such as an extra zero digit. */
export const MAX_STOCK_QUANTITY: number = 100_000
const MIN_REASON_LENGTH: number = 3

export type ReceiveStockInput = { sku: string; quantity: number; reason: string; requestId?: string }
export type CorrectStockInput = { sku: string; physicalCount: number; reason: string; requestId?: string }
export type ImportStockInput = { sku: string; physicalCount: number; reason: string; idempotencyKey: string }
export type StockChange = { levels: StockLevels; duplicate: boolean }

type InventoryService = {
  /** `exists`: the SKU has an inventory row (published with tracking on); before that only initial stock can be entered. */
  getStock: (sku: string, auth: AuthorizationContext) => Promise<{ exists: boolean; tracked: boolean; levels: StockLevels }>
  /** Goods arrived: physical stock grows by `quantity`. */
  receiveStock: (input: ReceiveStockInput, auth: AuthorizationContext) => Promise<StockChange>
  /** Stock count: physical stock becomes `physicalCount`; never below the active reservations. */
  correctStock: (input: CorrectStockInput, auth: AuthorizationContext) => Promise<StockChange>
  /** CSV `stock_quantity`: like a correction, applied once per import file and SKU. */
  importStock: (input: ImportStockInput, auth: AuthorizationContext) => Promise<StockChange>
}

function inventoryActor(auth: AuthorizationContext): InventoryActor {
  const actor = actorOf(auth)
  return actor.type === 'admin' ? { type: 'admin', label: actor.label, userId: Number(actor.userId) || null } : actor
}

function normalizeSku(sku: string): string {
  const normalized = sku.trim().toUpperCase()
  if (!/^[A-Z0-9][A-Z0-9-]{1,63}$/.test(normalized)) throw new AppError('VALIDATION', 'Érvénytelen cikkszám.')
  return normalized
}

function requireQuantity(value: number, min: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > MAX_STOCK_QUANTITY) {
    throw new AppError('VALIDATION', `A mennyiség ${min} és ${MAX_STOCK_QUANTITY} közötti egész szám legyen.`, { [field]: 'Adjon meg egész számot.' })
  }
  return value
}

function requireReason(reason: string): string {
  const trimmed = reason.trim()
  if (trimmed.length < MIN_REASON_LENGTH) throw new AppError('VALIDATION', 'Az indoklás kötelező (legalább 3 karakter).', { reason: 'Adja meg az okát (pl. szállítólevél száma, leltár).' })
  return trimmed.slice(0, 500)
}

/** A request id from the admin form makes a double-submitted action apply once. */
function adminKey(kind: string, requestId: string | undefined): string {
  const id = requestId && /^[A-Za-z0-9-]{8,64}$/.test(requestId) ? requestId : randomUUID()
  return `${kind}:${id}`
}

export const inventoryService: InventoryService = {
  async getStock(sku: string, auth: AuthorizationContext): Promise<{ exists: boolean; tracked: boolean; levels: StockLevels }> {
    assertAdminOrSystem(auth)
    const normalized = normalizeSku(sku)
    const item = await getInventoryItem(normalized, auth)
    return item ? { exists: true, ...item } : { exists: false, tracked: false, levels: { sku: normalized, physical: 0, reserved: 0, available: 0 } }
  },

  async receiveStock(input: ReceiveStockInput, auth: AuthorizationContext): Promise<StockChange> {
    assertAdminOrSystem(auth)
    const sku = normalizeSku(input.sku)
    const quantity = requireQuantity(input.quantity, 1, 'quantity')
    const reason = requireReason(input.reason)
    return addStockMovement({ sku, action: 'receive', physicalDelta: quantity, reservedDelta: 0, reason, actor: inventoryActor(auth), idempotencyKey: adminKey('receive', input.requestId) }, auth)
  },

  async correctStock(input: CorrectStockInput, auth: AuthorizationContext): Promise<StockChange> {
    assertAdminOrSystem(auth)
    const sku = normalizeSku(input.sku)
    const physicalCount = requireQuantity(input.physicalCount, 0, 'physicalCount')
    const reason = requireReason(input.reason)
    return addStockMovement({ sku, action: 'correction', physicalDelta: 0, targetPhysical: physicalCount, reservedDelta: 0, reason, actor: inventoryActor(auth), idempotencyKey: adminKey('correction', input.requestId) }, auth)
  },

  async importStock(input: ImportStockInput, auth: AuthorizationContext): Promise<StockChange> {
    assertAdminOrSystem(auth)
    const sku = normalizeSku(input.sku)
    const physicalCount = requireQuantity(input.physicalCount, 0, 'stock_quantity')
    return addStockMovement({ sku, action: 'import', physicalDelta: 0, targetPhysical: physicalCount, reservedDelta: 0, reason: requireReason(input.reason), actor: inventoryActor(auth), idempotencyKey: input.idempotencyKey }, auth)
  },
}
