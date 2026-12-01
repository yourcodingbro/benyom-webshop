'use client'

import { useField, useFormFields } from '@payloadcms/ui'
import type React from 'react'
import { useCallback, useEffect, useId, useState } from 'react'

import { ActionStatus, BusyButton } from '@/components/admin/BusyButton'
import { useAsyncAction } from '@/hooks/useAsyncAction'
import { adminPost, adminRequest, type AdminResponse } from '@/lib/admin-request'
import type { StockLevels } from '@/types/inventory'

type InventoryPanelProps = { path?: string }

type StockResponse = { exists: boolean; tracked: boolean; levels: StockLevels }

type Kind = 'receive' | 'correction'

const SKU_PATTERN = /^[A-Z0-9][A-Z0-9-]{1,63}$/
const LOOKUP_DELAY_MS = 400

const panel: React.CSSProperties = { border: '1px solid var(--theme-elevation-150)', borderRadius: 8, padding: 16, margin: '8px 0 16px' }
const grid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 12, margin: '8px 0 16px' }
const value: React.CSSProperties = { fontSize: 20, fontWeight: 700, margin: 0 }
const muted: React.CSSProperties = { margin: 0, color: 'var(--theme-elevation-600)' }

function fetchStock(sku: string): Promise<AdminResponse<StockResponse>> {
  return adminRequest<StockResponse>(`/api/inventory-items/stock/${encodeURIComponent(sku)}`)
}

function newRequestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

type InitialStockFieldProps = { path: string; disabled: boolean }

/** The variant's `initialStock` form field: kept in the draft, booked once when the product is published. */
function InitialStockField(props: InitialStockFieldProps): React.JSX.Element {
  const { value: stored, setValue, showError, errorMessage } = useField<number | null>({ path: props.path })
  const id = useId()
  return (
    <div style={{ display: 'grid', gap: 6, maxWidth: 520 }}>
      <label htmlFor={id}>Nyitókészlet (db)</label>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={0}
        step={1}
        value={typeof stored === 'number' ? stored : ''}
        disabled={props.disabled}
        aria-invalid={showError || undefined}
        aria-describedby={`${id}-help`}
        onChange={(event) => setValue(event.target.value === '' ? null : Number(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault()
        }}
      />
      {showError && errorMessage ? <p role="alert" style={{ margin: 0, color: 'var(--theme-error-500)' }}>{errorMessage}</p> : null}
      <p id={`${id}-help`} style={muted}>
        A változat jelenleg meglévő darabszáma. A piszkozat mentése nem módosítja a készletet; a mennyiség a termék közzétételekor egyszer kerül könyvelésre (Készletmozgások: „Nyitókészlet”). Utána a „Készlet bevételezése” és a „Készletkorrekció” művelettel módosítható.
      </p>
    </div>
  )
}

/**
 * Stock of one variant (variant editor, as the `initialStock` field) or one Készlet item (UI field).
 * Before the SKU has stock: the initial quantity, saved with the product and booked on publish. After: physical,
 * reserved and available shown apart, plus "Készlet bevételezése" and "Készletkorrekció" with a mandatory
 * reason, through the admin inventory endpoints (locked, recorded). Typed values stay when a request fails.
 */
export function InventoryPanel(props: InventoryPanelProps): React.JSX.Element {
  const path = props.path ?? 'stockActions'
  const isVariantField = path.endsWith('initialStock')
  const skuPath = path.replace(/[^.]+$/, 'sku')
  const sku = useFormFields(([fields]) => fields[skuPath]?.value)
  const normalized = typeof sku === 'string' ? sku.trim().toUpperCase() : ''
  const validSku = SKU_PATTERN.test(normalized)
  const ids = { quantity: useId(), reason: useId(), help: useId() }
  const [stock, setStock] = useState<StockResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [kind, setKind] = useState<Kind>('receive')
  const [amount, setAmount] = useState<string>('')
  const [reason, setReason] = useState<string>('')
  const [requestId, setRequestId] = useState<string>(newRequestId)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const { pending, run } = useAsyncAction()

  const apply = useCallback((result: AdminResponse<StockResponse>): void => {
    if (result.ok && result.body.levels) {
      setStock(result.body as StockResponse)
      setLoadError(null)
    } else setLoadError(result.body.error ?? 'A készlet betöltése nem sikerült.')
  }, [])

  // One lookup per settled, well-formed SKU (not per keystroke), so typing never floods the server.
  useEffect(() => {
    if (!validSku) return
    let current = true
    const timer = setTimeout(() => {
      void fetchStock(normalized).then((result: AdminResponse<StockResponse>) => {
        if (current) apply(result)
      })
    }, LOOKUP_DELAY_MS)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [normalized, validSku, apply])

  if (!validSku) {
    return <div style={panel}>Adjon meg érvényes cikkszámot (nagybetű, szám, kötőjel) a készlet megadásához.</div>
  }
  const known = stock !== null && stock.levels.sku === normalized

  const submit = (): Promise<void> =>
    run(kind, async () => {
      const quantity = Number(amount)
      if (amount === '' || !Number.isSafeInteger(quantity) || quantity < (kind === 'receive' ? 1 : 0)) {
        setMessage({ ok: false, text: kind === 'receive' ? 'A bevételezett mennyiség pozitív egész szám legyen.' : 'A megszámolt készlet nem negatív egész szám legyen.' })
        return
      }
      if (reason.trim().length < 3) {
        setMessage({ ok: false, text: 'Az indoklás kötelező (legalább 3 karakter).' })
        return
      }
      const body = kind === 'receive' ? { kind, quantity, reason, requestId } : { kind, physicalCount: quantity, reason, requestId }
      const { ok, body: result } = await adminPost<{ levels: StockLevels }>(`/api/inventory-items/stock/${encodeURIComponent(normalized)}/adjust`, body)
      if (!ok) {
        // Typed values stay; the same request id is reused, so a retry after a lost response applies once.
        setMessage({ ok: false, text: result.error ?? 'A művelet nem sikerült.' })
        return
      }
      setMessage({ ok: true, text: kind === 'receive' ? `${quantity} db bevételezve.` : `Fizikai készlet beállítva: ${quantity} db.` })
      setAmount('')
      setReason('')
      setRequestId(newRequestId())
      apply(await fetchStock(normalized))
    })

  // Enter must not submit the surrounding product form.
  const onEnter = (event: React.KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submit()
    }
  }

  const choose = (next: Kind): void => {
    setKind(next)
    setMessage(null)
  }

  return (
    <div style={panel}>
      <strong>Készlet – {normalized}</strong>
      {loadError ? (
        <p role="alert">{loadError}</p>
      ) : !known ? (
        <p role="status">Készlet betöltése…</p>
      ) : !stock.exists ? (
        isVariantField ? (
          <InitialStockField path={path} disabled={false} />
        ) : (
          <p>Ehhez a cikkszámhoz még nincs készlet.</p>
        )
      ) : (
        <>
          <dl style={grid}>
            <div>
              <dt>Fizikai készlet</dt>
              <dd style={value}>{stock.levels.physical} db</dd>
            </div>
            <div>
              <dt>Foglalt (nyitott rendelések)</dt>
              <dd style={value}>{stock.levels.reserved} db</dd>
            </div>
            <div>
              <dt>Elérhető („Raktáron”)</dt>
              <dd style={value}>{stock.levels.available} db</dd>
            </div>
          </dl>
          {!stock.tracked ? <p style={muted}>A készletkövetés jelenleg ki van kapcsolva ennél a változatnál (közzétett állapot); a meglévő foglalások továbbra is lezárulnak.</p> : null}
          <div role="group" aria-label="Készletművelet" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '0 0 12px' }}>
            <button type="button" className={`btn btn--size-small btn--style-${kind === 'receive' ? 'primary' : 'secondary'}`} style={{ margin: 0 }} aria-pressed={kind === 'receive'} onClick={() => choose('receive')} disabled={pending !== null}>
              Készlet bevételezése
            </button>
            <button type="button" className={`btn btn--size-small btn--style-${kind === 'correction' ? 'primary' : 'secondary'}`} style={{ margin: 0 }} aria-pressed={kind === 'correction'} onClick={() => choose('correction')} disabled={pending !== null}>
              Készletkorrekció
            </button>
          </div>
          <div style={{ display: 'grid', gap: 8, maxWidth: 520 }}>
            <label htmlFor={ids.quantity}>{kind === 'receive' ? 'Beérkezett mennyiség (db)' : 'Megszámolt fizikai készlet (db)'}</label>
            <input id={ids.quantity} type="number" inputMode="numeric" min={kind === 'receive' ? 1 : stock.levels.reserved} step={1} value={amount} onChange={(event) => setAmount(event.target.value)} onKeyDown={onEnter} disabled={pending !== null} aria-describedby={ids.help} />
            <label htmlFor={ids.reason}>Indoklás (kötelező)</label>
            <input id={ids.reason} type="text" maxLength={500} value={reason} placeholder={kind === 'receive' ? 'pl. szállítólevél száma' : 'pl. havi leltár, sérült darab'} onChange={(event) => setReason(event.target.value)} onKeyDown={onEnter} disabled={pending !== null} />
            <p id={ids.help} style={muted}>
              {kind === 'correction'
                ? `A megszámolt darabszámra állítja a fizikai készletet; nem lehet kevesebb a foglaltnál (${stock.levels.reserved} db).`
                : 'A bevételezett darabok azonnal elérhetők („Raktáron”).'}{' '}
              Minden művelet bekerül a Készletmozgások naplóba. A termék mentése nem szükséges.
            </p>
            <div>
              <BusyButton busy={pending !== null} busyLabel="Mentés…" variant="primary" onClick={() => void submit()}>
                {kind === 'receive' ? 'Bevételezés mentése' : 'Korrekció mentése'}
              </BusyButton>
            </div>
            <ActionStatus message={message} pendingText={pending ? 'Készletművelet mentése folyamatban…' : null} />
            <a href={`/admin/collections/inventory-movements?where[sku][equals]=${encodeURIComponent(normalized)}`}>Készletmozgások megtekintése</a>
          </div>
        </>
      )}
    </div>
  )
}
