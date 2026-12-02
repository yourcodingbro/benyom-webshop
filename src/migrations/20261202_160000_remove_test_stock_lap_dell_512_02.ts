import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-postgres'

/**
 * Data-only: undoes the test inventory setup of variant LAP-DELL-512-02 (tracking switched on with an initial
 * stock of 3 on 2026-12-02, switched off again later), as if it had never happened. Before the test the
 * variant was untracked, had no inventory row and no movements (product versions up to 2026-11-26).
 *
 * Targets, all resolved from the SKU and checked before anything changes (any surprise aborts, nothing is
 * changed; the migration runs in one transaction):
 * - the single `initial:LAP-DELL-512-02` movement (receive +3, no order) and the SKU's inventory row, which
 *   may hold exactly that stock and nothing reserved;
 * - the variant's tracking flag and initial stock (published row and any version row with tracking on), so
 *   restoring or republishing a version cannot bring the test configuration back.
 * It aborts if the SKU is missing or ambiguous, if any other movement, reservation or stock exists for the
 * SKU (legitimate activity), or if a version row holds an initial stock. An already-cleaned state is a no-op.
 *
 * Explicit, one-off exception to the append-only movement history: the database trigger is switched off for
 * this single DELETE inside the transaction and switched on again before commit.
 */
const SKU = 'LAP-DELL-512-02'
const TEST_KEY = `initial:${SKU}`

type Row = Record<string, unknown>

export async function up({ db, payload }: MigrateUpArgs): Promise<void> {
  const rows = async (query: ReturnType<typeof sql>): Promise<Row[]> => (await db.execute(query)).rows as Row[]
  const fail = (reason: string): never => {
    throw new Error(`${SKU} tesztkészlet eltávolítása leállt, semmi sem változott: ${reason}`)
  }

  const variants = await rows(sql`SELECT "id", "_parent_id" AS "productId", "track_inventory" AS "tracked", "initial_stock" AS "initialStock" FROM "products_variants" WHERE upper("sku") = ${SKU}`)
  if (variants.length === 0) {
    // A database that never had this SKU (fresh install, tests) has nothing to undo; stock data without the
    // variant is an inconsistency and stops the migration.
    const orphans = await rows(sql`SELECT (SELECT count(*)::int FROM "inventory_items" WHERE upper("sku") = ${SKU}) + (SELECT count(*)::int FROM "inventory_movements" WHERE upper("sku") = ${SKU}) + (SELECT count(*)::int FROM "inventory_reservations" WHERE upper("sku") = ${SKU}) AS "n"`)
    if (Number(orphans[0]?.n ?? 0) > 0) fail('a cikkszám nem található, de készletadatok hivatkoznak rá.')
    payload.logger.info(`${SKU}: a cikkszám ebben az adatbázisban nem szerepel, nincs teendő.`)
    return
  }
  if (variants.length > 1) fail(`a cikkszám ${variants.length} változatnál szerepel.`)
  const variant = variants[0] as Row
  const productId = String(variant.productId)

  const items = await rows(sql`SELECT "id", "physical"::int AS "physical", "reserved"::int AS "reserved", "product_id" AS "productId" FROM "inventory_items" WHERE upper("sku") = ${SKU}`)
  const movements = await rows(sql`SELECT "id", "idempotency_key" AS "key", "action"::text AS "action", "physical_delta"::int AS "physicalDelta", "reserved_delta"::int AS "reservedDelta", "order_id" AS "orderId", "item_id" AS "itemId" FROM "inventory_movements" WHERE upper("sku") = ${SKU}`)
  const reservations = await rows(sql`SELECT "id" FROM "inventory_reservations" WHERE upper("sku") = ${SKU}`)
  const trackedVersions = await rows(sql`
    SELECT vv."id", vv."initial_stock" AS "initialStock" FROM "_products_v_version_variants" vv
    JOIN "_products_v" pv ON pv."id" = vv."_parent_id"
    WHERE pv."parent_id" = ${productId} AND upper(vv."sku") = ${SKU} AND vv."track_inventory" = true`)

  // Only the test initialization may exist; anything else is real activity and is never deleted.
  if (reservations.length > 0) fail(`${reservations.length} készletfoglalás hivatkozik rá.`)
  const others = movements.filter((movement) => movement.key !== TEST_KEY)
  if (others.length > 0) fail(`${others.length} további készletmozgás tartozik hozzá (azonosítók: ${others.map((movement) => movement.id).join(', ')}).`)
  const test = movements[0]
  if (test && (test.action !== 'receive' || test.physicalDelta !== 3 || test.reservedDelta !== 0 || test.orderId !== null)) {
    fail(`a(z) ${String(test.id)} mozgás nem a várt tesztfeltöltés (beszerzés +3, rendelés nélkül).`)
  }
  if (items.length > 1) fail('több készletsor tartozik a cikkszámhoz.')
  const item = items[0]
  if (item) {
    if (String(item.productId) !== productId) fail('a készletsor másik termékhez tartozik.')
    const expected = test ? 3 : 0
    if (item.physical !== expected || item.reserved !== 0) fail(`a készletsor egyenlege (${String(item.physical)} fizikai, ${String(item.reserved)} foglalt) nem csak a tesztfeltöltésből áll.`)
    if (test && test.itemId !== null && String(test.itemId) !== String(item.id)) fail('a tesztmozgás másik készletsorra mutat.')
  } else if (test) fail('a tesztmozgáshoz nincs készletsor.')
  if (variant.initialStock !== null || trackedVersions.some((version) => version.initialStock !== null)) {
    fail('egy változat- vagy verziósor nyitókészletet tartalmaz; ezt nem lehet egyértelműen a tesztnek tulajdonítani.')
  }

  if (!item && !test && variant.tracked !== true && trackedVersions.length === 0) {
    payload.logger.info(`${SKU}: a tesztkészlet már el van távolítva, nincs teendő.`)
    return
  }

  // Foreign-key order: lock relations of the row, the movement (the only rows referencing it), the row.
  if (item) await db.execute(sql`DELETE FROM "payload_locked_documents_rels" WHERE "inventory_items_id" = ${item.id}`)
  if (test) {
    await db.execute(sql`ALTER TABLE "inventory_movements" DISABLE TRIGGER "inventory_movements_append_only"`)
    await db.execute(sql`DELETE FROM "inventory_movements" WHERE "id" = ${test.id} AND "idempotency_key" = ${TEST_KEY}`)
    await db.execute(sql`ALTER TABLE "inventory_movements" ENABLE TRIGGER "inventory_movements_append_only"`)
  }
  if (item) await db.execute(sql`DELETE FROM "inventory_items" WHERE "id" = ${item.id}`)

  // The variant is untracked again, in the published row and in every version that had tracking on.
  await db.execute(sql`UPDATE "products_variants" SET "track_inventory" = false, "initial_stock" = NULL WHERE "id" = ${variant.id}`)
  for (const version of trackedVersions) {
    await db.execute(sql`UPDATE "_products_v_version_variants" SET "track_inventory" = false WHERE "id" = ${version.id}`)
  }
  payload.logger.info(`${SKU}: tesztkészlet eltávolítva (mozgás: ${test ? String(test.id) : '–'}, készletsor: ${item ? String(item.id) : '–'}, javított verziósorok: ${trackedVersions.length}).`)
}

export async function down(_args: MigrateDownArgs): Promise<void> {
  // The deleted test history is not recreated: a restored movement would be fabricated audit data.
  throw new Error(`Nem visszafordítható: a(z) ${SKU} tesztkészletének eltávolítása nem állítható vissza (a törölt tesztmozgást nem hozzuk létre újra). Valódi készlethez használja a „Készlet bevételezése” műveletet.`)
}
