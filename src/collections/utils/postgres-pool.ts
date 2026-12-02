import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { DatabaseAdapterObj } from 'payload'

type PoolError = Error & { code?: string; errno?: number; syscall?: string }

/**
 * Fixes a connection leak in @payloadcms/db-postgres 3.91 `connect()` (`connectWithReconnect`): it checks a
 * client out of the pool at startup and never releases it, and when that client's socket fails with
 * ECONNRESET it checks out another one without releasing either; a connection closed without that code is
 * never replaced. Every dropped connection (network drop, sleep, pooler restart) therefore removes pool
 * slots for good, until each request waits `connectionTimeoutMillis` and fails with "timeout exceeded when
 * trying to connect", and the adapter's own retry logs "Reconnecting to postgres" again and again.
 *
 * Here the pool is created before Payload's `connect()` runs, so it skips `connectWithReconnect`: the
 * startup check releases its client, and node-postgres replaces broken connections on demand. An idle
 * connection closed by the server or the network is an expected event: logged as a warning (with its
 * code), never crashing the process. Failures during requests are logged by the afterError diagnostics.
 * Everything else (drizzle setup, extensions, migrations, "cannot connect" handling) stays Payload's own.
 * shortcut: re-check on every @payloadcms/db-postgres upgrade; drop this wrapper once connect() releases its client.
 */
export function withReleasingPool(base: DatabaseAdapterObj<PostgresAdapter>): DatabaseAdapterObj<PostgresAdapter> {
  return {
    ...base,
    init: (args) => {
      const adapter = base.init(args)
      const connect = adapter.connect
      adapter.connect = async (options) => {
        if (!adapter.pool) {
          const pool = new adapter.pg.Pool(adapter.poolOptions)
          pool.on('error', (error: PoolError) => {
            adapter.payload.logger.warn({
              msg: '[ADATBÁZIS KAPCSOLAT] Egy tétlen kapcsolat megszakadt; a pool szükség szerint újat nyit.',
              code: error.code ?? null,
              errno: error.errno ?? null,
              syscall: error.syscall ?? null,
              message: String(error.message).slice(0, 200),
            })
          })
          try {
            const client = await pool.connect()
            client.release()
            adapter.pool = pool
          } catch {
            // Payload's own connect() reports the failure (and creates a missing database where allowed).
            await pool.end().catch(() => undefined)
          }
        }
        return connect?.call(adapter, options)
      }
      return adapter
    },
  }
}
