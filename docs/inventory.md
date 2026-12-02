# Inventory (stock per variant)

Some variants are physically in the shop and can be collected at once; everything else keeps the preorder flow. Stock is tracked **per sellable variant (SKU)**, only for variants where an admin switches it on.

## Model

| Where | What |
| --- | --- |
| Product variant (`products.variants`) | `trackInventory` (default **off**), `allowPreorderBeyondStock` (default **on**) and `initialStock` (initial quantity of a variant without stock yet; see [Initial stock and drafts](#initial-stock-and-drafts)). A product save never changes existing stock. |
| `inventory-items` (*Bolt → Készlet*) | One row per tracked SKU: `physical`, `reserved`, `available` (= physical − reserved), product and name for the list. |
| `inventory-reservations` (*Készletfoglalások*) | Units of one order line held from stock: `active` → `released` (cancelled) or `fulfilled` (completed). Unique per order line. |
| `inventory-movements` (*Készletmozgások*) | Append-only history: SKU, action (`receive`, `correction`, `import`, `reserve`, `release`, `fulfil`), physical and reserved delta, levels after, order reference, reason, actor, time. A unique idempotency key per logical adjustment. |

Database guarantees (migration `20261201_154734_inventory`): `physical ≥ 0`, `0 ≤ reserved ≤ physical`, `available = physical − reserved`, whole units, positive reservation quantities, and an append-only trigger on `inventory_movements` (like `order_events`).

The migrations only add tables and variant columns (`20261201_174204_variant_initial_stock` adds `initial_stock`, NULL for existing rows). Every existing variant starts untracked (its current preorder behavior), and no stock is invented.

Code: `collections/utils/inventory.ts` (locked primitives, used by the Orders/Products hooks and the DTO), `dto/inventory.ts`, `services/inventoryService.ts`, `lib/inventory.ts` (browser-safe rules).

## Orderability with stock

"Raktáron" is a derived status, never an orderability option: it shows when the selected variant has available stock (physical − active reservations) **and** its orderability permits purchasing. Preorder permission (`allowPreorderBeyondStock`) is separate from stock: it only decides what happens beyond the available stock. The admin field help texts say the same.

- `orderability` stays the master switch: a temporarily unavailable or discontinued product/variant is unavailable whatever its stock.
- Untracked variant: unchanged preorder behavior.
- Tracked, preorder beyond stock allowed: free stock is sold first; the rest is preordered. **Zero stock does not disable preordering.**
- Tracked, preorder beyond stock not allowed: at most the free stock can be ordered (client and server). With no free stock the variant shows as "Átmenetileg nem rendelhető" (`effectiveOrderability`).

## Storefront

- **Badge** (derived from free stock, never a stored flag): with a variant chosen, "Raktáron" while it has free stock, otherwise its orderability badge ("Előrendelhető" …). Before a variant is chosen: "Raktáron" only when *every* orderable variant has free stock; with mixed stock "Egyes változatok raktáron" next to the preorder badge.
- The product page shows the free quantity and explains that in-stock units can be **collected in person during opening hours**; delivery orders ship in the usual way (no immediate home delivery is promised).
- When the quantity exceeds the free stock (and preordering is allowed), the card, the product page and the cart show the split before submission: "*x* db raktárról (azonnal átvehető), *y* db előrendelésre". The procurement estimate is shown for the preorder part.
- Variants that may not be preordered cap the quantity selector at the free stock; the cart quote marks larger quantities `insufficient_stock`, and checkout refuses them.
- The cart quote (`QuotedLine.stock`) is computed on the server; the browser never sends stock values.
- **Elérhetőség filter** (last in the listing filters, desktop and mobile): checkboxes "Előrendelhető" and "Raktáron", URL `elerhetoseg=elorendelheto,raktaron` (earlier `raktaron=1` links mean "Raktáron"). "Raktáron": a variant is orderable and has free stock (`isPurchasableInStock`). "Előrendelhető": a variant is orderable and may be preordered whatever its stock, i.e. untracked or tracked with preordering beyond stock allowed (`isPreorderable`). Both checked = either (OR); none = no restriction. The same variant must also match color, storage and price; other filter groups combine with AND. Applied in the products DTO on the already loaded catalog (stock read once for all tracked SKUs), before sorting, pagination and totals.

## Order lifecycle

| Event | Stock effect | Where |
| --- | --- | --- |
| Order placed | Each tracked line locks its SKU row (fixed order, no deadlocks), reserves `min(quantity, available)`; the rest is preorder. If preordering is not allowed and stock no longer covers the line, the whole order is refused (nothing stored). | `addOrder` transaction (`orderService.placeOrder` → `reserveStockForOrder`) |
| Duplicate submission | Same idempotency key → same order; the unique key decides concurrent duplicates and the loser's transaction (with its reservation) rolls back. | `addOrder` |
| Cancelled (admin, rejected or expired price offer) | Active reservations → `released`, units back to free stock. | Orders `afterChange` hook (every write path) |
| Completed (received + paid + completed) | Active reservations → `fulfilled`, units removed from physical stock. | Orders `afterChange` hook |
| Payment, status changes, price offers | Nothing. Stock never depends on payment status; the sale definition (completed, received, paid) is unchanged. | — |

Each settlement happens exactly once: cancelled and completed are final, only `active` reservations are settled (row-locked), and each movement has a unique key (`release:<reservationId>`, `fulfil:<reservationId>`). The order history records *Készlet lefoglalva / feloldva / kiadva*; the order's *Előzmények* tab lists its reservations.

**Preorder fulfilment**: preorder units are never reserved, so completing an order removes only the reserved units from stock. Goods procured for a preorder are handed over directly and never pass through the stock; stock cannot go negative and unreceived goods are never shown as available. If procured goods are booked in with *Beszerzés* ("Készlet bevételezése"), they become free stock for everyone (see limitations).

Reservations do **not** expire on their own. The price-change response deadlines are separate rules: an expired or rejected offer cancels the order, and that cancellation releases its reservations.

## Initial stock and drafts

Drafts never affect the shop's inventory; only the published product does.

1. Switch *Készletkövetés* on for a new (or not yet tracked) variant and enter *Nyitókészlet (db)* (a non-negative whole number). No product id, variant id or earlier save is needed.
2. Draft saves and autosaves only keep the value in the draft version: no inventory row, no movement, and the draft variant is not purchasable.
3. **Publishing** books it in the publish transaction (`takeInitialStock` before change, `syncInventory` after change in `collections/Products.ts`): the SKU's inventory row is created, the quantity is booked as a *Beszerzés* movement "Nyitókészlet (a termék közzétételekor)" with the key `initial:<SKU>`, and the field is cleared in the published data. If the save fails, nothing is booked and the form keeps the entered value.
4. Publishing again, or resending the old value, books nothing (the field is empty and the key exists). Once the SKU has any stock history, an initial quantity is refused with a message pointing to the stock actions.

## Admin

- *Termékek → Változatok → Készlet*: tracking switches, the preorder permission and the stock panel. Before the SKU has stock it shows *Nyitókészlet*; afterwards physical, reserved and available stock separately and two actions: **Készlet bevételezése** (goods arrived, + units) and **Készletkorrekció** (counted physical quantity). Both need a quantity and a reason (min. 3 characters), show a loading state, keep the typed values when they fail, go through admin-only endpoints (`/api/inventory-items/stock/:sku[/adjust]`, the inventory service), are row-locked and recorded, and need no product save. A request id makes a double-submitted action apply once. A correction below the active reservations is refused. The panel looks the SKU up once typing settles (no request per keystroke).
- *Bolt → Készlet*: all tracked SKUs with physical, reserved and available columns; native filters (e.g. *Elérhető* = 0, *Követett*) and search by SKU or product name. The same panel is on each item.
- *Bolt → Készletmozgások*, *Készletfoglalások*: read-only lists.
- Stock is changed only through these actions, the CSV import and the order lifecycle; there is no editable quantity field.

## CSV import

Optional columns `track_inventory` (`igen`/`nem`) and `stock_quantity` (counted physical units, 0–100 000; published products only). See [csv-import.md](csv-import.md#inventory-columns).

## Troubleshooting: "Failed query … payload_locked_documents"

This came from a connection leak in the Postgres adapter, not from inventory code or the schema. See [deployment.md](deployment.md#database-connections).

## Removing test stock (one-off data migration)

`20261202_160000_remove_test_stock_lap_dell_512_02` undoes the test setup of variant LAP-DELL-512-02 (tracking on with an initial stock of 3, later switched off): it deletes that SKU's `initial:LAP-DELL-512-02` movement and its inventory row, and sets tracking off on the variant and on the version rows that had it on, so restoring a version cannot bring it back. It resolves everything from the SKU, checks that nothing else (other movements, reservations, stock, initial stock in versions) exists, aborts without changes otherwise, and is a no-op when already clean or on a database without the SKU. It is the only sanctioned exception to the append-only history: the trigger is off for that one DELETE inside the transaction. `down` is irreversible by design (deleted test history is not recreated). Apply with `npm run migrate`.

## Limitations

- A SKU rename leaves the old SKU's inventory row behind (stock is keyed by SKU); move the stock with a correction on both SKUs.
- Goods procured for a specific preorder are not allocated to that order; booking them in makes them free stock.
- The customer sees the split at the cart/checkout; if another checkout takes the last units in between, the server reserves what is left and the rest becomes preorder (or refuses the order when preordering is not allowed). The final split is in the order's reservations and history, not in the customer confirmation email.
- Waiting checkouts hold a pooled database connection while they wait for a SKU lock; size `DATABASE_POOL_MAX` for the expected parallel checkouts of one SKU per instance.
