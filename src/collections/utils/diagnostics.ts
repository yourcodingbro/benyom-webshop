import type { AfterErrorHook } from 'payload'

type CauseRecord = { name: string | null; sqlstate: string | null; message: string; table: string | null; column: string | null; constraint: string | null }

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/**
 * The error and its `cause` chain, reduced to what explains a database failure: class name, PostgreSQL
 * SQLSTATE, table / column / constraint, and the message without the SQL text and its parameters (Drizzle
 * puts both into "Failed query: …"; parameters can hold personal data). `detail` is never logged, since
 * PostgreSQL repeats row values there.
 */
export function describeErrorChain(error: unknown): CauseRecord[] {
  const chain: CauseRecord[] = []
  for (let current: unknown = error; current && typeof current === 'object' && chain.length < 5; current = (current as { cause?: unknown }).cause) {
    const record = current as Record<string, unknown>
    const message = String(record.message ?? '')
    chain.push({
      name: text(record.name),
      sqlstate: typeof record.code === 'string' && /^[0-9A-Z]{5}$/.test(record.code) ? record.code : null,
      message: message.startsWith('Failed query:') ? 'Failed query (SQL és paraméterek nélkül naplózva)' : message.split('\nparams:')[0]?.slice(0, 300) ?? '',
      table: text(record.table),
      column: text(record.column),
      constraint: text(record.constraint),
    })
  }
  return chain
}

/** Whether any link of the chain is a database error (SQLSTATE, Drizzle "Failed query", or a pool timeout). */
function isDatabaseError(chain: CauseRecord[]): boolean {
  return chain.some((link: CauseRecord) => link.sqlstate !== null || link.message.startsWith('Failed query') || /timeout exceeded when trying to connect|cannot begin transaction/i.test(link.message))
}

/**
 * Server-side diagnostics for every API error (REST, GraphQL, admin): database failures are logged with
 * their real cause (e.g. SQLSTATE 42703, or a connection-pool timeout behind a "Failed query"), the
 * collection and the request method/path (no query string). The response is unchanged.
 */
export const logDatabaseError: AfterErrorHook = ({ error, req, collection }) => {
  const chain = describeErrorChain(error)
  if (!isDatabaseError(chain)) return
  req.payload.logger.error({
    msg: '[ADATBÁZIS HIBA] A kérés adatbázis-hiba miatt sikertelen.',
    collection: collection?.slug ?? null,
    method: req.method ?? null,
    path: req.pathname ?? null,
    causes: chain,
  })
}
