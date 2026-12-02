import { sql } from '@payloadcms/db-postgres'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { up } from '@/migrations/20261202_160000_remove_test_stock_lap_dell_512_02'
import { inventoryService } from '@/services/inventoryService'
import { ADMIN, resetWorld, testPayload } from '@/tests/helpers'

type UpArgs = Parameters<typeof up>[0]
const SKU = 'LAP-DELL-512-02'

beforeEach(async () => {
  await resetWorld()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})

/** Replays the dev-database history: published untracked, test publish with initial stock 3, tracking off again. */
async function replayTestSetup(): Promise<string> {
  const payload = await testPayload()
  const template = (await payload.find({ collection: 'products', where: { id: { equals: 'prod-iphone-17' } }, depth: 0, overrideAccess: true })).docs[0]
  if (!template) throw new Error('seed missing')
  const product = await payload.create({ collection: 'products', data: { name: 'DELL teszt', slug: 'dell-teszt', model: 'D', brand: template.brand, categories: template.categories, orderability: 'preorderable', variants: [{ sku: SKU, price: 1000, orderability: 'preorderable' }], _status: 'published' }, overrideAccess: true })
  const current = await payload.findByID({ collection: 'products', id: product.id, depth: 0, overrideAccess: true })
  await payload.update({ collection: 'products', id: product.id, data: { variants: current.variants.map((variant) => ({ ...variant, trackInventory: true, initialStock: 3 })), _status: 'published' }, overrideAccess: true })
  const tracked = await payload.findByID({ collection: 'products', id: product.id, depth: 0, overrideAccess: true })
  await payload.update({ collection: 'products', id: product.id, data: { variants: tracked.variants.map((variant) => ({ ...variant, trackInventory: false })), _status: 'published' }, overrideAccess: true })
  return product.id
}

async function runUp(): Promise<void> {
  const payload = await testPayload()
  await up({ db: payload.db.drizzle, payload, req: {} } as unknown as UpArgs)
}

async function state(productId: string): Promise<{ items: number; movements: number; trackedVariants: number; trackedVersions: number; allMovements: number }> {
  const payload = await testPayload()
  const db = payload.db.drizzle
  const count = async (query: ReturnType<typeof sql>): Promise<number> => Number(((await db.execute(query)).rows[0] as { n: number }).n)
  return {
    items: await count(sql`SELECT count(*)::int AS n FROM "inventory_items" WHERE "sku" = ${SKU}`),
    movements: await count(sql`SELECT count(*)::int AS n FROM "inventory_movements" WHERE "sku" = ${SKU}`),
    trackedVariants: await count(sql`SELECT count(*)::int AS n FROM "products_variants" WHERE "sku" = ${SKU} AND "track_inventory"`),
    trackedVersions: await count(sql`SELECT count(*)::int AS n FROM "_products_v_version_variants" vv JOIN "_products_v" pv ON pv.id = vv._parent_id WHERE pv.parent_id = ${productId} AND vv."sku" = ${SKU} AND vv."track_inventory"`),
    allMovements: await count(sql`SELECT count(*)::int AS n FROM "inventory_movements"`),
  }
}

describe('migration: remove the LAP-DELL-512-02 test stock', () => {
  it('removes exactly the test stock, untracks the variant and its versions, keeps other data and the trigger, and is idempotent', async () => {
    const productId = await replayTestSetup()
    // Unrelated stock history must survive.
    const payload = await testPayload()
    const other = (await payload.find({ collection: 'products', where: { id: { equals: 'prod-iphone-17' } }, depth: 0, overrideAccess: true })).docs[0]
    await payload.update({ collection: 'products', id: 'prod-iphone-17', data: { variants: other?.variants.map((variant, index) => (index === 0 ? { ...variant, trackInventory: true } : variant)), _status: 'published' }, overrideAccess: true })
    await inventoryService.receiveStock({ sku: 'APL-IP17-256-01', quantity: 2, reason: 'valódi beszerzés' }, ADMIN)
    const before = await state(productId)
    expect(before).toMatchObject({ items: 1, movements: 1, trackedVariants: 0, trackedVersions: 1 })

    await runUp()
    expect(await state(productId)).toEqual({ items: 0, movements: 0, trackedVariants: 0, trackedVersions: 0, allMovements: before.allMovements - 1 })
    expect((await inventoryService.getStock('APL-IP17-256-01', ADMIN)).levels.physical).toBe(2)
    // The append-only protection is back on.
    await expect(payload.db.drizzle.execute(sql`DELETE FROM "inventory_movements"`)).rejects.toThrow()
    // Already clean: nothing to do.
    await runUp()
    expect((await state(productId)).allMovements).toBe(before.allMovements - 1)
  })

  it('aborts without changes when later activity depends on the stock', async () => {
    const productId = await replayTestSetup()
    const payload = await testPayload()
    const current = await payload.findByID({ collection: 'products', id: productId, depth: 0, overrideAccess: true })
    await payload.update({ collection: 'products', id: productId, data: { variants: current.variants.map((variant) => ({ ...variant, trackInventory: true })), _status: 'published' }, overrideAccess: true })
    await inventoryService.receiveStock({ sku: SKU, quantity: 1, reason: 'valódi beszerzés' }, ADMIN)
    const before = await state(productId)
    await expect(runUp()).rejects.toThrow(/további készletmozgás/)
    expect(await state(productId)).toEqual(before)
  })

  it('does nothing on a database that never had the SKU', async () => {
    await expect(runUp()).resolves.toBeUndefined()
  })
})
