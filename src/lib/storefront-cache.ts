import { createHash, randomUUID } from 'node:crypto'

import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { revalidateTag, unstable_cache } from 'next/cache'
import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  CollectionBeforeChangeHook,
  DatabaseAdapterObj,
  GlobalAfterChangeHook,
  PayloadRequest,
} from 'payload'

/*
 * Shared Next.js data cache for public storefront reads, and its invalidation.
 *
 * Reads: `storefrontCache` wraps a public DTO read in `unstable_cache` (Next 16 without Cache Components); the
 * arguments are part of the key. Only public, user-independent data may go through it: no drafts, admin reads,
 * carts, quotes or checkout.
 *
 * Writes: Payload hooks call `invalidateStorefront`. Inside a transaction the tags wait until the adapter has
 * committed it (`withCommitInvalidation`); a rollback drops them. So no concurrent request can refill the cache with
 * pre-commit data after the invalidation. `{ expire: 0 }` makes the next request read fresh data instead of being
 * served the stale entry. Next dedupes tags per request, so a batch request (CSV import) invalidates once.
 */

export const STOREFRONT_TAGS = { catalog: 'storefront-catalog', homepage: 'storefront-homepage', storeSettings: 'storefront-store-settings' } as const
export type StorefrontTag = (typeof STOREFRONT_TAGS)[keyof typeof STOREFRONT_TAGS]

/** Safety net for writes outside the app (CLI import, data migrations): no entry outlives this many seconds. */
const DEFAULT_REVALIDATE_SECONDS: number = 3600

/** Public read cached across requests and visits; invalidated by its tags. */
export function storefrontCache<A extends unknown[], R>(name: string, read: (...args: A) => Promise<R>, tags: StorefrontTag[], revalidate: number = DEFAULT_REVALIDATE_SECONDS): (...args: A) => Promise<R> {
  const cached = unstable_cache(read, ['storefront', name], { tags, revalidate })
  return async (...args: A): Promise<R> => {
    try {
      return await cached(...args)
    } catch (error: unknown) {
      // Outside a Next.js server (Payload CLI scripts, Vitest) there is no data cache: read directly.
      if (error instanceof Error && error.message.startsWith('Invariant: incrementalCache missing')) return read(...args)
      throw error
    }
  }
}

function revalidateNow(tags: Iterable<StorefrontTag>): void {
  for (const tag of tags) {
    try {
      revalidateTag(tag, { expire: 0 })
    } catch (error: unknown) {
      // No Next.js request scope (CLI script, test): there is no in-process cache to invalidate.
      if (error instanceof Error && error.message.startsWith('Invariant: static generation store missing')) continue
      // The write is already committed: report, never turn a successful save into an error.
      console.error(`[CACHE] A(z) „${tag}” gyorsítótár érvénytelenítése sikertelen:`, error)
    }
  }
}

/** Tags waiting for their transaction's commit, by transaction id. */
const pendingByTransaction = new Map<string | number, Set<StorefrontTag>>()

export async function invalidateStorefront(req: PayloadRequest, tags: StorefrontTag[]): Promise<void> {
  const transactionId = req.transactionID ? await req.transactionID : undefined
  if (transactionId === undefined || transactionId === null) {
    revalidateNow(tags)
    return
  }
  const pending = pendingByTransaction.get(transactionId) ?? new Set<StorefrontTag>()
  for (const tag of tags) pending.add(tag)
  pendingByTransaction.set(transactionId, pending)
}

/** Flushes queued tags after each successful commit and drops them on rollback (the single commit path of Payload). */
export function withCommitInvalidation(base: DatabaseAdapterObj<PostgresAdapter>): DatabaseAdapterObj<PostgresAdapter> {
  return {
    ...base,
    init: (args) => {
      const adapter = base.init(args)
      const commit = adapter.commitTransaction
      const rollback = adapter.rollbackTransaction
      adapter.commitTransaction = async (id) => {
        const key = await id
        await commit.call(adapter, id)
        const tags = pendingByTransaction.get(key)
        pendingByTransaction.delete(key)
        if (tags) revalidateNow(tags)
      }
      adapter.rollbackTransaction = async (id) => {
        pendingByTransaction.delete(await id)
        return rollback.call(adapter, id)
      }
      return adapter
    },
  }
}

/** afterChange + afterDelete hooks of a collection whose data the storefront renders. */
export function storefrontInvalidationHooks(...tags: StorefrontTag[]): { afterChange: CollectionAfterChangeHook; afterDelete: CollectionAfterDeleteHook } {
  return {
    afterChange: async ({ doc, req }) => {
      await invalidateStorefront(req, tags)
      return doc
    },
    afterDelete: async ({ doc, req }) => {
      await invalidateStorefront(req, tags)
      return doc
    },
  }
}

export function storefrontGlobalInvalidation(...tags: StorefrontTag[]): GlobalAfterChangeHook {
  return async ({ doc, req }) => {
    await invalidateStorefront(req, tags)
    return doc
  }
}

/**
 * Every uploaded file (new or replacing one in place) gets a content-hash folder: the storage adapter stores the
 * original and its generated sizes under prefix/<hash>/filename and builds the URL from it. Changed content → new URL
 * (fresh next/image and browser caches); the same content → the same URL on every render. Records uploaded before
 * this keep no `_objectKey`, so their URLs are unchanged.
 */
export const versionUploadedFile: CollectionBeforeChangeHook = ({ data, req }) => {
  const file = req.file
  if (!file) return data
  const version = file.data && file.data.length > 0 ? createHash('sha256').update(file.data).digest('hex').slice(0, 16) : randomUUID().replace(/-/g, '').slice(0, 16)
  return { ...data, _objectKey: version }
}
