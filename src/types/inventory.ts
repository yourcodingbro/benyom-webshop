import type { IsoDateTime } from '@/types/common'

/**
 * receive: goods arrived · correction: counted stock differs · import: CSV target quantity ·
 * reserve / release / fulfil: order lifecycle (fulfil removes collected or delivered units).
 */
export type InventoryAction = 'receive' | 'correction' | 'import' | 'reserve' | 'release' | 'fulfil'

export type ReservationStatus = 'active' | 'released' | 'fulfilled'

/** Physical units in the shop, units held for open orders, and what is still free to sell. */
export type StockLevels = {
  sku: string
  physical: number
  reserved: number
  /** physical − reserved. */
  available: number
}

export type InventoryActor = { type: 'admin' | 'customer' | 'system'; label: string; userId?: number | null }

export type InventoryMovement = {
  id: string
  sku: string
  action: InventoryAction
  physicalDelta: number
  reservedDelta: number
  physicalAfter: number
  reservedAfter: number
  orderReference: string | null
  reason: string | null
  actorLabel: string
  at: IsoDateTime
}

/** How an order line's quantity is covered: units reserved from stock and units to procure. */
export type LineStockSplit = { lineId: string; sku: string; inStock: number; preorder: number }
