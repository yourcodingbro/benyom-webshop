import { addDataAndFileToRequest, type Endpoint, type PayloadRequest } from 'payload'

import { isAdminRequest } from '@/collections/utils/access'
import type { AuthorizationContext } from '@/types/auth'

/*
 * Custom admin endpoints (mounted under /api/<collection>/…). Every handler requires an authenticated
 * admin (`req.user`), validates input server-side and delegates to the existing services, which own
 * the business rules. Services are imported lazily so the Payload CLI (migrations, import script)
 * never loads server-only modules.
 */

type JsonBody = Record<string, unknown>

function adminAuth(req: PayloadRequest): AuthorizationContext | null {
  if (!isAdminRequest(req) || !req.user) return null
  const email = 'email' in req.user && typeof req.user.email === 'string' ? req.user.email : 'admin'
  return { kind: 'admin', adminId: String(req.user.id), label: email }
}

const forbidden = (): Response => Response.json({ error: 'Ehhez a művelethez adminisztrátori bejelentkezés szükséges.' }, { status: 403 })

async function readJson(req: PayloadRequest): Promise<JsonBody> {
  await addDataAndFileToRequest(req)
  return req.data && typeof req.data === 'object' ? (req.data as JsonBody) : {}
}

/** Maps service errors to Hungarian, actionable JSON responses; unexpected errors are not leaked. */
async function respond(work: () => Promise<unknown>): Promise<Response> {
  const { isAppError } = await import('@/lib/errors')
  try {
    return Response.json(await work())
  } catch (error: unknown) {
    if (isAppError(error)) {
      const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'FORBIDDEN' ? 403 : error.code === 'UNAVAILABLE' ? 503 : error.code === 'CONFLICT' || error.code === 'INVALID_STATE' ? 409 : 400
      return Response.json({ error: error.message, fieldErrors: error.fieldErrors ?? null }, { status })
    }
    console.error('[ADMIN VÉGPONT HIBA]', error instanceof Error ? error.name : 'ismeretlen')
    return Response.json({ error: 'Váratlan hiba történt. Próbálja újra; ha ismétlődik, nézze meg a szervernaplót.' }, { status: 500 })
  }
}

function idParam(req: PayloadRequest): string {
  return String(req.routeParams?.id ?? '')
}

export const orderEndpoints: Endpoint[] = [
  {
    path: '/:id/cancel',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const { orderService } = await import('@/services/orderService')
      return respond(async () => {
        const order = await orderService.cancelOrder({ orderId: idParam(req), note: String(body.reason ?? ''), expectedVersion: Number(body.version) }, auth)
        return { ok: true, reference: order.reference }
      })
    },
  },
  {
    // Body: { receipt, payment, complete, version }. The combined action sends all three as true.
    path: '/:id/handover',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const { orderService } = await import('@/services/orderService')
      return respond(async () => {
        const order = await orderService.recordHandover(
          { orderId: idParam(req), receipt: body.receipt === true, payment: body.payment === true, complete: body.complete === true, expectedVersion: Number(body.version) },
          auth,
        )
        return { ok: true, fulfillmentStatus: order.fulfillmentStatus, handover: order.handover }
      })
    },
  },
  {
    path: '/:id/price-change',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const { priceChangeService } = await import('@/services/priceChangeService')
      return respond(async () => {
        const input = { ...body, orderId: idParam(req) }
        // `review: true` computes the proposal (prices, totals) without saving or sending anything.
        if (body.review === true) return { ok: true, review: await priceChangeService.reviewProposal(input, auth) }
        const proposal = await priceChangeService.createProposal(input, auth)
        return { ok: true, proposalId: proposal.id, sentAt: proposal.proposalEmail.sentAt, lastError: proposal.proposalEmail.lastError }
      })
    },
  },
]

export const emailEndpoints: Endpoint[] = [
  {
    path: '/:id/retry',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const { emailService } = await import('@/services/emailService')
      return respond(async () => ({ ok: true, status: await emailService.retry(Number(idParam(req)), auth) }))
    },
  },
]

export const importJobEndpoints: Endpoint[] = [
  {
    path: '/preview',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      await addDataAndFileToRequest(req)
      const { importService, MAX_CSV_BYTES } = await import('@/services/importService')
      const file = req.file
      if (!file) return Response.json({ error: 'Válasszon CSV-fájlt.' }, { status: 400 })
      if (file.size > MAX_CSV_BYTES) return Response.json({ error: 'A fájl túl nagy (legfeljebb 1 MB).' }, { status: 400 })
      return respond(async () => importService.createJob(file.name, file.data.toString('utf8'), auth))
    },
  },
  {
    path: '/:id/run',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const { importService } = await import('@/services/importService')
      return respond(async () => importService.runJob(Number(idParam(req)), auth))
    },
  },
]

export const userEndpoints: Endpoint[] = [
  {
    path: '/invite',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const { adminAccountService } = await import('@/services/adminAccountService')
      return respond(async () => adminAccountService.inviteAdmin(body, auth))
    },
  },
  {
    path: '/:id/regenerate-temporary-password',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const { adminAccountService } = await import('@/services/adminAccountService')
      return respond(async () => adminAccountService.regenerateTemporaryPassword(idParam(req), auth))
    },
  },
  {
    // The one operation (besides "me" and logout) open to an admin who still has a temporary password.
    path: '/change-temporary-password',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      if (!req.user || req.user.collection !== 'users') return Response.json({ error: 'Jelentkezzen be az ideiglenes jelszóval.' }, { status: 401 })
      const body = await readJson(req)
      const { adminAccountService } = await import('@/services/adminAccountService')
      const userId = String(req.user.id)
      return respond(async () => {
        await adminAccountService.changeTemporaryPassword(userId, body)
        return { ok: true }
      })
    },
  },
]

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

export const mediaEndpoints: Endpoint[] = [
  {
    // Multipart: `file` plus `_payload` (JSON with the product form context). The storage path is derived on the server.
    path: '/product-upload',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const file = req.file ? { data: req.file.data, mimetype: req.file.mimetype, name: req.file.name, size: req.file.size } : null
      const { mediaUploadService } = await import('@/services/mediaUploadService')
      return respond(async () =>
        mediaUploadService.uploadProductImage(
          {
            productId: text(body.productId) || null,
            name: text(body.name),
            slug: text(body.slug) || null,
            brandId: text(body.brandId),
            categoryId: text(body.categoryId),
            variantColorHex: text(body.variantColorHex) || null,
            isVariantImage: body.isVariantImage === true,
            colorLabel: text(body.colorLabel) || null,
          },
          file,
          auth,
        ),
      )
    },
  },
]

export const inventoryEndpoints: Endpoint[] = [
  {
    // Current physical / reserved / available stock of one SKU (admin stock panel).
    path: '/stock/:sku',
    method: 'get',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const { inventoryService } = await import('@/services/inventoryService')
      return respond(async () => inventoryService.getStock(String(req.routeParams?.sku ?? ''), auth))
    },
  },
  {
    // Body: { kind: 'receive', quantity, reason } or { kind: 'correction', physicalCount, reason }.
    path: '/stock/:sku/adjust',
    method: 'post',
    handler: async (req: PayloadRequest): Promise<Response> => {
      const auth = adminAuth(req)
      if (!auth) return forbidden()
      const body = await readJson(req)
      const { inventoryService } = await import('@/services/inventoryService')
      const sku = String(req.routeParams?.sku ?? '')
      const reason = text(body.reason)
      const requestId = text(body.requestId)
      return respond(async () =>
        body.kind === 'receive'
          ? inventoryService.receiveStock({ sku, quantity: Number(body.quantity), reason, requestId }, auth)
          : inventoryService.correctStock({ sku, physicalCount: Number(body.physicalCount), reason, requestId }, auth),
      )
    },
  },
]
