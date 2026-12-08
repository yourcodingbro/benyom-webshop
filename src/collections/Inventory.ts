import { APIError, type CollectionBeforeChangeHook, type CollectionBeforeDeleteHook, type CollectionConfig } from 'payload'

import { adminOnly, serverOnly } from '@/collections/utils/access'
import { inventoryEndpoints } from '@/collections/utils/endpoints'
import { NAV_GROUPS } from '@/collections/utils/nav-groups'
import { STOREFRONT_TAGS, storefrontInvalidationHooks } from '@/lib/storefront-cache'
import type { InventoryAction, ReservationStatus } from '@/types/inventory'

export const INVENTORY_ACTION_LABELS: Record<InventoryAction, string> = {
  receive: 'Beszerzés',
  correction: 'Korrekció',
  import: 'CSV-import',
  reserve: 'Foglalás (rendelés)',
  release: 'Foglalás feloldva (törlés)',
  fulfil: 'Kiadva (teljesítés)',
}

export const RESERVATION_STATUS_LABELS: Record<ReservationStatus, string> = {
  active: 'Aktív',
  released: 'Feloldva',
  fulfilled: 'Teljesítve',
}

const quantityField = (name: string, label: string, description: string) =>
  ({ name, label, type: 'number', required: true, defaultValue: 0, min: 0, index: true, admin: { readOnly: true, width: '33%', description } }) as const

/**
 * Stock per sellable variant (SKU). Read-only for every API: quantities change only through the
 * inventory service (Beszerzés / Korrekció in the variant editor, CSV import, order lifecycle), which
 * locks the row and records a movement. Rows are created when a variant's tracking is switched on.
 * Database CHECKs keep physical ≥ reserved ≥ 0 and available = physical − reserved.
 */
export const InventoryItems: CollectionConfig = {
  slug: 'inventory-items',
  labels: { singular: 'Készlettétel', plural: 'Készlet' },
  admin: {
    group: NAV_GROUPS.STORE,
    useAsTitle: 'sku',
    defaultColumns: ['sku', 'productName', 'physical', 'reserved', 'available', 'tracked', 'updatedAt'],
    listSearchableFields: ['sku', 'productName'],
    description:
      'Változatonkénti készlet: fizikai, rendelésekhez foglalt és szabad (elérhető) mennyiség. Szűrhető pl. „Elérhető = 0” vagy „Követett” szerint. Beszerzés és korrekció a tételen vagy a termék változatánál, kötelező indoklással.',
  },
  access: { read: adminOnly, create: serverOnly, update: serverOnly, delete: serverOnly },
  defaultSort: 'sku',
  endpoints: inventoryEndpoints,
  // Every stock change (purchase, correction, order reservation and settlement) updates this row: availability badges.
  hooks: { afterChange: [storefrontInvalidationHooks(STOREFRONT_TAGS.catalog).afterChange] },
  fields: [
    { name: 'sku', label: 'Cikkszám', type: 'text', required: true, unique: true, index: true, admin: { readOnly: true } },
    { name: 'product', label: 'Termék', type: 'relationship', relationTo: 'products', index: true, admin: { readOnly: true } },
    { name: 'productName', label: 'Terméknév', type: 'text', admin: { readOnly: true } },
    { name: 'tracked', label: 'Követett', type: 'checkbox', defaultValue: true, index: true, admin: { readOnly: true, description: 'A változatnál be van-e kapcsolva a készletkövetés.' } },
    {
      type: 'row',
      fields: [
        quantityField('physical', 'Fizikai készlet (db)', 'Az üzletben ténylegesen meglévő darabok.'),
        quantityField('reserved', 'Foglalt (db)', 'Leadott, még nem teljesített rendelésekhez félretéve.'),
        quantityField('available', 'Elérhető (db)', 'Fizikai − foglalt: ennyi rendelhető azonnali átvételre.'),
      ],
    },
    { name: 'stockActions', type: 'ui', admin: { components: { Field: '@/components/admin/InventoryPanel#InventoryPanel' } } },
    { name: 'movements', label: 'Készletmozgások', type: 'join', collection: 'inventory-movements', on: 'item', defaultSort: '-at', defaultLimit: 50, admin: { allowCreate: false, defaultColumns: ['at', 'action', 'physicalDelta', 'reservedDelta', 'orderReference', 'reason', 'actorLabel'] } },
  ],
}

/** Units of one order line held from stock. Settled exactly once: released on cancellation, fulfilled on completion. */
export const InventoryReservations: CollectionConfig = {
  slug: 'inventory-reservations',
  labels: { singular: 'Készletfoglalás', plural: 'Készletfoglalások' },
  admin: {
    group: NAV_GROUPS.STORE,
    useAsTitle: 'orderReference',
    defaultColumns: ['createdAt', 'orderReference', 'sku', 'quantity', 'status', 'settledAt'],
    listSearchableFields: ['orderReference', 'sku'],
    description: 'Csak olvasható. Rendeléskor a raktárról lefoglalt darabok; törléskor feloldódnak, teljesítéskor kikerülnek a fizikai készletből.',
  },
  access: { read: adminOnly, create: serverOnly, update: serverOnly, delete: serverOnly },
  defaultSort: '-createdAt',
  fields: [
    { name: 'order', label: 'Rendelés', type: 'relationship', relationTo: 'orders', required: true, index: true, admin: { readOnly: true } },
    { name: 'orderReference', label: 'Rendelésazonosító', type: 'text', required: true, index: true, admin: { readOnly: true } },
    { name: 'lineId', label: 'Tétel', type: 'text', required: true, admin: { readOnly: true } },
    { name: 'sku', label: 'Cikkszám', type: 'text', required: true, index: true, admin: { readOnly: true } },
    { name: 'quantity', label: 'Foglalt mennyiség (db)', type: 'number', required: true, min: 1, admin: { readOnly: true } },
    { name: 'status', label: 'Állapot', type: 'select', required: true, defaultValue: 'active', index: true, options: Object.entries(RESERVATION_STATUS_LABELS).map(([value, label]) => ({ value, label })), admin: { readOnly: true } },
    { name: 'settledAt', label: 'Lezárva', type: 'date', admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
  ],
  // One reservation per order line (a retried checkout can never reserve twice).
  indexes: [{ fields: ['order', 'lineId'], unique: true }],
}

const appendOnly: CollectionBeforeChangeHook = ({ operation, data }) => {
  if (operation !== 'create') throw new APIError('A készletmozgások naplója nem módosítható.', 403)
  return data
}

const neverDelete: CollectionBeforeDeleteHook = () => {
  throw new APIError('A készletmozgások naplója nem törölhető.', 403)
}

/** Append-only history of every stock change. The unique key makes each logical adjustment apply once. */
export const InventoryMovements: CollectionConfig = {
  slug: 'inventory-movements',
  labels: { singular: 'Készletmozgás', plural: 'Készletmozgások' },
  admin: {
    group: NAV_GROUPS.STORE,
    useAsTitle: 'sku',
    defaultColumns: ['at', 'sku', 'action', 'physicalDelta', 'reservedDelta', 'physicalAfter', 'reservedAfter', 'orderReference', 'reason', 'actorLabel'],
    listSearchableFields: ['sku', 'orderReference', 'reason'],
    description: 'Csak olvasható, nem törölhető napló: minden beszerzés, korrekció, import, foglalás, feloldás és kiadás.',
  },
  access: { read: adminOnly, create: serverOnly, update: serverOnly, delete: serverOnly },
  defaultSort: '-at',
  fields: [
    { name: 'idempotencyKey', type: 'text', required: true, unique: true, index: true, admin: { readOnly: true, hidden: true } },
    { name: 'item', label: 'Készlettétel', type: 'relationship', relationTo: 'inventory-items', index: true, admin: { readOnly: true } },
    { name: 'sku', label: 'Cikkszám', type: 'text', required: true, index: true, admin: { readOnly: true } },
    { name: 'action', label: 'Művelet', type: 'select', required: true, index: true, options: Object.entries(INVENTORY_ACTION_LABELS).map(([value, label]) => ({ value, label })), admin: { readOnly: true } },
    { name: 'physicalDelta', label: 'Fizikai változás (db)', type: 'number', required: true, admin: { readOnly: true } },
    { name: 'reservedDelta', label: 'Foglalt változás (db)', type: 'number', required: true, admin: { readOnly: true } },
    { name: 'physicalAfter', label: 'Fizikai utána', type: 'number', required: true, admin: { readOnly: true } },
    { name: 'reservedAfter', label: 'Foglalt utána', type: 'number', required: true, admin: { readOnly: true } },
    { name: 'order', label: 'Rendelés', type: 'relationship', relationTo: 'orders', index: true, admin: { readOnly: true } },
    { name: 'orderReference', label: 'Rendelésazonosító', type: 'text', index: true, admin: { readOnly: true } },
    { name: 'reason', label: 'Indoklás', type: 'textarea', admin: { readOnly: true } },
    { name: 'actorType', label: 'Szereplő típusa', type: 'select', required: true, options: [{ label: 'Admin', value: 'admin' }, { label: 'Ügyfél', value: 'customer' }, { label: 'Rendszer', value: 'system' }], admin: { readOnly: true } },
    { name: 'actorUser', label: 'Admin', type: 'relationship', relationTo: 'users', admin: { readOnly: true } },
    { name: 'actorLabel', label: 'Szereplő', type: 'text', required: true, admin: { readOnly: true } },
    { name: 'at', label: 'Időpont', type: 'date', required: true, index: true, admin: { readOnly: true, date: { pickerAppearance: 'dayAndTime' } } },
  ],
  hooks: { beforeChange: [appendOnly], beforeDelete: [neverDelete] },
}
