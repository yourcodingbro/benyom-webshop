import type { PayloadRequest } from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { withTransaction } from '@/dto/payload'
import { getDefaultProductSort } from '@/dto/settings'
import { STOREFRONT_TAGS, versionUploadedFile } from '@/lib/storefront-cache'
import { resetWorld, testPayload } from '@/tests/helpers'

// Vitest has no Next.js data cache: reads pass through, invalidations are recorded.
const revalidateTag = vi.hoisted(() => vi.fn())
vi.mock('next/cache', () => ({ revalidateTag, unstable_cache: <T>(read: T): T => read }))

beforeEach(async () => {
  await resetWorld()
  revalidateTag.mockClear()
})

async function anyProductId(): Promise<string> {
  const payload = await testPayload()
  const result = await payload.find({ collection: 'products', limit: 1, depth: 0, overrideAccess: true })
  const id = result.docs[0]?.id
  if (!id) throw new Error('A tesztadatbázisban nincs termék.')
  return id
}

describe('storefront cache invalidation', () => {
  it('invalidates the catalog only after the writing transaction commits', async () => {
    const id = await anyProductId()
    await withTransaction(async (req: PayloadRequest) => {
      await req.payload.update({ collection: 'products', id, data: { featured: true }, req, overrideAccess: true, depth: 0 })
      // Still uncommitted: a storefront request now would refill the cache with the old data.
      expect(revalidateTag).not.toHaveBeenCalled()
    })
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 })
  })

  it('does not invalidate after a rollback', async () => {
    const id = await anyProductId()
    await expect(
      withTransaction(async (req: PayloadRequest) => {
        await req.payload.update({ collection: 'products', id, data: { featured: true }, req, overrideAccess: true, depth: 0 })
        throw new Error('megszakítva')
      }),
    ).rejects.toThrow('megszakítva')
    expect(revalidateTag).not.toHaveBeenCalled()
  })

  it('invalidates on a stand-alone write (own transaction) and on delete', async () => {
    const payload = await testPayload()
    await payload.updateGlobal({ slug: 'homepage-settings', data: { heroTitle: 'Új cím' }, overrideAccess: true })
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.homepage, { expire: 0 })
    expect(revalidateTag).not.toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, expect.anything())

    revalidateTag.mockClear()
    await payload.delete({ collection: 'products', id: await anyProductId(), overrideAccess: true })
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 })
  })

  it('saving the store settings invalidates the /termekek default sort, which reads the saved value', async () => {
    const payload = await testPayload()
    expect(await getDefaultProductSort()).toBe('featured')
    await payload.updateGlobal({ slug: 'store-settings', data: { defaultProductSort: 'price_desc' }, overrideAccess: true })
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.storeSettings, { expire: 0 })
    expect(await getDefaultProductSort()).toBe('price_desc')
  })
})

describe('versioned upload URLs', () => {
  const run = (file: { data: Buffer } | undefined, data: Record<string, unknown> = {}): Record<string, unknown> =>
    versionUploadedFile({ data, req: { file } as unknown as PayloadRequest } as Parameters<typeof versionUploadedFile>[0]) as Record<string, unknown>

  it('derives the storage folder from the file content', () => {
    const first = run({ data: Buffer.from('kép-1') })._objectKey
    expect(first).toMatch(/^[0-9a-f]{16}$/)
    expect(run({ data: Buffer.from('kép-1') })._objectKey).toBe(first)
    expect(run({ data: Buffer.from('kép-2') })._objectKey).not.toBe(first)
  })

  it('keeps the stored folder when no new file is uploaded (alt text edit, existing records)', () => {
    expect(run(undefined, { alt: 'x' })).toEqual({ alt: 'x' })
    expect(run(undefined, { _objectKey: 'abc' })).toEqual({ _objectKey: 'abc' })
  })
})
