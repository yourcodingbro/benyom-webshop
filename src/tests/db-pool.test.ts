import { describe, expect, it } from 'vitest'

import { testPayload } from '@/tests/helpers'

type PgClient = { connection?: { stream?: { destroy: (error?: Error) => void; destroyed?: boolean } } }
type PgPool = { totalCount: number; waitingCount: number; options: { max: number }; _clients: PgClient[]; _idle: { client: PgClient }[]; connect: () => Promise<{ release: () => void }> }

// Regression for the @payloadcms/db-postgres 3.91 connection leak (see collections/utils/postgres-pool.ts).
describe('database connection pool', () => {
  it('holds no connection outside requests and survives dropped connections without losing slots', async () => {
    const payload = await testPayload()
    const pool = (payload.db as unknown as { pool: PgPool }).pool
    const checkedOut = (): PgClient[] => {
      const idle = new Set(pool._idle.map((item) => item.client))
      return pool._clients.filter((client) => !idle.has(client))
    }
    // Warm up, then every connection is back in the pool (nothing is held by the adapter).
    await Promise.all(Array.from({ length: 3 }, () => payload.find({ collection: 'products', limit: 1, depth: 0, overrideAccess: true })))
    expect(checkedOut()).toHaveLength(0)
    for (let round = 0; round < pool.options.max + 2; round += 1) {
      // A dropped idle connection (network, sleep, pooler) is removed by the pool instead of crashing or leaking.
      const live = pool._clients.find((client) => !client.connection?.stream?.destroyed)
      live?.connection?.stream?.destroy(Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }))
      await new Promise((resolve) => setTimeout(resolve, 50))
      const results = await Promise.all(Array.from({ length: pool.options.max }, () => payload.find({ collection: 'products', limit: 1, depth: 0, overrideAccess: true })))
      expect(results.every((result) => result.docs.length === 1)).toBe(true)
    }
    expect(checkedOut()).toHaveLength(0)
    expect(pool._clients.filter((client) => client.connection?.stream?.destroyed)).toHaveLength(0)
    expect(pool.totalCount).toBeLessThanOrEqual(pool.options.max)
    expect(pool.waitingCount).toBe(0)
  })
})
