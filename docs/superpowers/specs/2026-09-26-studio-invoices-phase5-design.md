# Studio Invoices (Phase 5, part 1) — Design

**Status:** Implemented (2026-09-27)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, § E Domain vs database operations, roadmap row 5)
**Pattern:** `docs/superpowers/specs/2026-09-23-studio-catalog-phase4-design.md`

## Goal

Invoices, read and written from Studio: a list, a detail with its line
items, draft authoring (create, edit, add / edit / remove lines) and the
status actions that do not move money (finalize, void, mark
uncollectible).

Phase 5 is five resources (subscriptions, invoices, checkout, usage,
benefits). Invoices ship first because they are the only one with
realistic fixture data (20 invoices across all five statuses) and three of
their four actions only change a status. The others get their own specs.

Reads go through the booted instance's typed `internalAdapter`; writes go
through `senly.$api.invoices.*` and `senly.$api.invoiceItems.*`, so
validation, durable `events` rows, audit rows and runtime events fire as
they do for an API request.

## Non-goals

- **No Pay.** `invoices.pay` confirms a Daraja payment intent and calls
  `initiateProviderPayment`, which sends an M-Pesa STK push to the
  customer's phone (`routes/invoices/index.ts:1596`). Studio does not
  charge customers.
- **No send, mark paid or delete.** The SDK has no route for any of them.
- **No invoice-level discounts on manual invoices.** Manual lines carry
  `discount_amount` 0; discounts reach invoices through subscriptions.
- **No `auto_advance` on finalize.** The route accepts it and the adapter
  drops it (`internal-adapter.ts:6018`); Studio does not surface it, so the
  fix waits for a caller.
- **No subscription, checkout, usage or benefit pages.** Later Phase 5
  specs.
- **audit_logs actor gap stays out of scope** (parent spec § two gaps).

## Rulings

1. **Totals are the SDK's job, recalculated on every line write.** Today
   `createInvoice` leaves the totals at 0 and item create, update and
   delete touch only the line row, so an invoice built through the API
   finalizes with `amount_due` 0. The fix lives in the SDK, not in Studio:
   Studio never writes money columns, and every API client gets correct
   drafts.
2. **VAT follows the product.** A line linked to a price takes its
   product's VAT rate with the rule subscription invoices already use
   (`internal-adapter.ts:3962-3967`):
   `tax_amount = floor((amount − discount_amount) × product.tax / 100)`.
   A free-text line (no `price_id`) has no VAT.
3. **Actions follow the invoice state machine**
   (`packages/machines/src/invoice/invoice.machine.ts`). Draft: Edit, Add
   line, Finalize, Void. Open: Void, Mark uncollectible. Paid, Void and
   Uncollectible: none. Void and Mark uncollectible are confirmed because
   they are final.
4. **Status copy never claims money moved.** Studio shows the status the
   SDK stores. Paid is set only by the worker after M-Pesa confirms.

## SDK change (`packages/senly`)

1. **Recalculation.** `createInvoiceItem`, `updateInvoiceItem` and
   `deleteInvoiceItem` each run in one transaction that locks the invoice
   row, checks it is still `DRAFT`, writes the line, then recalculates:
   - line: `amount = quantity × unit_amount`; `tax_amount` per Ruling 2.
   - invoice: `subtotal = Σ amount`, `tax = Σ tax_amount`,
     `discount = Σ discount_amount`, `total = subtotal + tax − discount`,
     `amount_due = total − amount_paid`.
     A line whose `price_id` changes or is cleared is re-taxed.
2. **Item writes become state changes.** The item routes move to
   `atomicStateChange` and write `INVOICE_ITEM_CREATED`,
   `INVOICE_ITEM_UPDATED` (with `previous_attributes`) and
   `INVOICE_ITEM_DELETED` event rows plus audit rows, then emit the runtime
   events after commit. The enum entries and payload types already exist
   (`internal-adapter.ts:420-427`); nothing emits them today.
3. **`update` keeps `days_until_due`.** The adapter drops it
   (`internal-adapter.ts:5915-5917`); Studio's edit sheet sets it for
   `SEND_INVOICE` drafts, so it must reach the row and set `due_date`.

Tests (SDK integration): a price-linked line taxed at its product's rate;
a free-text line untaxed; a quantity change; a price cleared from a line;
a delete; a line write on an `OPEN` invoice rejected with
`INVOICE_NOT_DRAFT` and the totals unchanged; the event and audit rows for
each item write; `days_until_due` persisted by update.

## Wire contract

`packages/studio/src/lanes/domain/contract.ts` extends as Phases 2-4 did:
zod schemas, inferred types, per-list encode/decode helpers.

Ops: `invoices.list`, `invoices.get`, `invoices.create`, `invoices.update`,
`invoices.finalize`, `invoices.void`, `invoices.mark_uncollectible`,
`invoice_lines.create`, `invoice_lines.update`, `invoice_lines.delete`
(snake_case two-part names, as `payment_intents.list` and
`webhook_deliveries.retry` are).

- **List:** `{ data, hasMore }`, limit default 25, max 100, mutually
  exclusive cursors, newest first (the adapter's only order). Filters are
  the ones `listInvoices` supports: `status`, `customer`, `subscription`.
  Search is an exact invoice number (`INV-…`) through
  `findInvoiceByNumber`; a miss is an empty page.
- **Detail:** header (number, status, collection method, due date,
  period, customer id and display name), lines, totals, the invoice's
  payment intents (`findPaymentIntentsByInvoice`) and its event timeline.
- **Units:** SDK timestamps are unix seconds and become ISO strings; money
  stays KES minor units; line ids are `il_<n>`, not uuids.
- **Customer name:** read from the customer row, not the invoice's
  snapshot columns, which API-created invoices leave empty.
- **Writes:** journaled one line per rpc and refused in read-only mode, as
  in Phase 4.

## Surfaces (`packages/studio/ui`)

### List (`/invoices`)

Number (monospace), customer (link), status badge (Draft, Open, Paid,
Void, Uncollectible), total, amount due, due date, created. Filters:
status, customer picker. Number search uses the shared debounced search
box. "New invoice" opens the create sheet.

### Detail (`/invoices/:id`)

- **Header card:** number, status, collection method, due date, customer
  link, and the actions allowed by Ruling 3. Finalize is disabled with the
  reason when the draft has no lines.
- **Lines card:** description, quantity, unit amount, VAT, amount, with a
  totals footer: subtotal, VAT, discount, total, amount paid, amount due.
  Draft rows carry Edit and Remove; the card carries Add line.
- **Payment intents card:** links to `/payment-intents/:id`.
- **Timeline:** the invoice's events.

### Sheets

- **New invoice:** customer picker, collection method, days until due
  (shown only for Send invoice), description. Saving creates a draft and
  opens its detail.
- **Edit invoice (draft):** description, collection method, days until
  due.
- **Line:** a price picker (optional) that fills description and unit
  amount and shows the product's VAT rate, or a free-text description;
  quantity and unit amount use the number boxes that reject letters.

### Shell

`shell/nav.ts`: Invoices drops `phase: 5` for `to: "/invoices"`;
`router.tsx` registers the list and detail routes. Rows in the customer
detail's invoices card link to the invoice.

## Error handling

New lane codes `unknown_invoice` and `unknown_invoice_line` (404;
malformed and missing ids are the same verdict). The SDK's
`INVOICE_NOT_DRAFT`, `INVOICE_NO_LINE_ITEMS` and
`INVALID_STATUS_TRANSITION` map to lane codes with the two-sentence copy
Phase 2 established; a stale detail (someone else finalized the draft)
reloads rather than showing a dead form. `lib/domain-errors.ts` gains an
entry per code, and `DomainErrorPanel`'s back-link switch gains
`/invoices`.

## Fixture data (`apps/studio-fixture`)

Seed line items for all 20 invoices, adding up to each invoice's stored
subtotal, tax and total, with taxed lines linked to seeded prices so the
product VAT rule holds. `invoice_line_items` joins `SEEDED_TABLES`. The
nested `lines[]` in each invoice's `metadata` become real rows and leave
`metadata`, which the `Metadata` type does not allow. The two drafts get
lines, so Finalize works on the fixture.

## Testing strategy

- **SDK:** the integration tests listed under SDK change.
- **Contract:** list query encode/decode, cursor mutual exclusion, id
  shapes, line input validation.
- **Lane integration** (embedded SDK + test DB): list filters and number
  search, detail with lines and totals, each action's status guard,
  read-only mode refusing writes, the new error codes.
- **Pure:** the action set offered for each status.
- **UI:** no new browser test suite. Each page is verified by driving the
  running Studio against the fixture: bounding boxes for the lines table
  and totals footer, verbatim copy, both themes, and the server-side row
  after each write.

## Delivery

One PR per unit to `dev`, each merged after green CI:

- **A. SDK recalculation** — Ruling 1 and 2, item events and audit rows,
  `days_until_due`.
- **B. Fixture line items.**
- **C. Server lane** — contract, reads, writes, routes, error codes.
- **D. Pages and nav.**

A, B and C run in parallel against this contract; C's write tests need A
merged first. D follows C. Each PR updates an As-built block here and the
parent spec's roadmap note.

## As built

### A. SDK

Shipped as designed in `packages/senly`:

- Every line write runs in one transaction that locks its invoice row with
  an `updated_at` bump, checks `DRAFT`, writes the line and re-sums the
  invoice from all its lines (`lockDraftInvoice`, `recalculateInvoiceTotals`
  in `src/db/adapters/internal-adapter.ts`). The sum walks the lines in
  batches of 100, because `findMany` caps unbounded reads at 100 rows.
- Line VAT is `floor(max(amount − discount_amount, 0) × tax / 100)`,
  multiplied before dividing so integer rates stay exact. A line repriced
  below its discount gets 0 VAT, never a negative amount. A line without a
  price gets 0. VAT is recomputed on create, and on update only when the
  line's quantity, unit amount or price changes, so a description-only
  update keeps a metered line's stored amount and VAT. An unknown
  `price_id` on create or update answers `PRICE_NOT_FOUND` (404) and writes
  nothing.
- A line write whose re-sum would leave `subtotal`, `total` or `amount_due`
  below 0 (a line repriced under its discount, or a proration credit left
  after its charge is deleted or cheapened) is refused with
  `INVOICE_TOTAL_NEGATIVE` (400), "This change would make the invoice total
  negative.", and the whole write rolls back. Money is never adjusted to
  fit.
- Line create, update and delete write an `invoice_item.created`,
  `invoice_item.updated` or `invoice_item.deleted` event row and a
  `CREATE`, `UPDATE` or `DELETE` audit row (`actor_type` `API`) in the same
  transaction as the line (`atomicStateChange`), then emit the matching
  runtime event after commit. Events and audit rows use `object_type`
  `invoice_item`, with the line's bare number as `object_id`.
- `invoice_item.updated` carries `previous_attributes` diffed from the
  stored line, so it also lists the recalculated `amount` and `tax_amount`.
  Update and delete read that stored line through
  `internalAdapter.lockInvoiceItem`, after taking the invoice lock, so the
  event diff and the audit `before` describe the row this write replaced
  even when another writer changed it first. The `invoice_item.deleted`
  payload is `{ id, object: "invoice_item", deleted: true }`.
- `update` turns `days_until_due` into `due_date = created_at + days`, for
  `SEND_INVOICE` only. A `collection_method` in the same request wins over
  the stored one.

Known gaps, not changed here:

- `PUT /invoices/:id` with only `days_until_due` on a `CHARGE_AUTOMATICALLY`
  invoice has nothing to write and still answers 500 `No values to set`.
- Subscription drafts with several items store the invoice discount unsplit
  while each line holds a floored share, so the first line write on such a
  draft re-sums discount and tax and can move its totals by a few minor
  units.
- `updateSubscription` and `cancelSubscription` read the pending draft for
  proration credits without the invoice lock and write its totals
  incrementally, so a concurrent line write can be overwritten.
- There is no backfill: drafts built through the API before this change keep
  zero totals and untaxed price lines until their next line write.

### C. Server lane

Shipped in `packages/studio/src/lanes/domain` (`contract.ts`, `errors.ts`,
`read.ts`, `write.ts`, `index.ts`):

- Routes under `/api/studio/domain`: `GET|POST /invoices`,
  `GET|PUT /invoices/:id`, `POST /invoices/:id/finalize|void|mark_uncollectible`,
  `POST /invoices/:id/lines`, `PUT|DELETE /invoices/:id/lines/:lineId`.
  Creates answer 201, everything else 200; a line delete answers
  `{ id, deleted: true }`. There is no pay route: `/invoices/:id/pay` answers
  404 `unknown_route` and journals as op `unknown`.
- Ops `invoices.list|get|create|update|finalize|void|mark_uncollectible` and
  `invoice_lines.create|update|delete`, journaled one line per rpc like every
  domain rpc and refused with 403 `read_only` on a read-only connector.
- Reads go through the internal adapter. The list filters by `status`,
  `customer` and `subscription`; `number` is trimmed and upper-cased by the
  query schema, then looked up with `findInvoiceByNumber` and checked against
  the other filters, so a miss is an empty page. The detail carries the
  invoice, its lines, its payment intents and its event timeline.
- Writes go through the SDK's routes. The lane parses each payload with the
  SDK's own request schema and sends the parsed data, so zod defaults apply
  (`collection_method` `CHARGE_AUTOMATICALLY` on create, a line's
  `quantity` 1 and `currency` `KES`). A line create takes its invoice from
  the path, never the body. Status actions send the body `{}`.
- Line update and delete first read the line through
  `invoiceItems.retrieve` and refuse with `unknown_invoice_line` unless it
  belongs to the path's invoice, since the SDK addresses a line by its own
  id alone.
- Codes: `unknown_invoice` and `unknown_invoice_line` (404, also for
  malformed `in_` and `il_` ids), `invoice_not_draft` and
  `invoice_status_changed` (409), `invoice_has_no_lines` (400). The SDK's
  `INVALID_STATUS_TRANSITION` and every `INVOICE_ALREADY_*` /
  `INVOICE_NOT_FINALIZED` verdict map to `invoice_status_changed`.
  `INVOICE_ITEM_NOT_FOUND` on a line create means the invoice is missing and
  maps to `unknown_invoice`. `PRICE_NOT_FOUND` maps to `invalid_input`, and
  so does a missing customer or subscription on an invoice create.
  `INVOICE_TOTAL_NEGATIVE` has no entry of its own and reaches
  `invalid_input` through the shared 400 translation. The message is the
  SDK's own sentence.
- `daysUntilDue` is read back as `round((due_date − created_at) / 1 day)` for
  a `DRAFT` `SEND_INVOICE` invoice and is null otherwise: the SDK stores only
  the due date, and finalize may re-anchor it.
- `customerName` is read from the customer row with the customers list's
  rule (first and last name, then the email's local part, then the phone),
  null when none exist. The list, the detail and every write answer resolve
  it through the same finder, which keeps a soft-deleted customer's name.
  `InvoiceSummary` carries `currency`.

### D. Pages

Shipped as designed in `packages/studio/ui`: the Invoices list and detail,
the new, edit and line sheets, Finalize, Void and Mark uncollectible, with
no Pay action. The nav's Invoices entry is live and a customer's invoices
card links each row to its invoice. These are the deviations, the code
winning over the design:

- **The lane copy shipped with the lane.** The five invoice entries in
  `LANE_COPY` (`lib/domain-errors.ts`) landed in PR C, because `LANE_COPY`
  is exhaustive over `DomainErrorCode` and the UI type-check runs in C's
  CI. This PR adds only `isStaleInvoiceWrite` there.
- **A stale write reloads the page.** `isStaleInvoiceWrite` treats
  `invoice_not_draft`, `invoice_status_changed` and `unknown_invoice_line`
  as "the invoice moved on": every invoice mutation hook (`lib/queries.ts`)
  then invalidates the lane root, and the open sheet or dialog closes
  without the discard guard.
- **Actions carry their reason.** `invoiceActionsFor(status, lineCount)`
  (`routes/invoices/actions.ts`) returns `{ action, disabledReason }[]`; an
  empty draft's Finalize is disabled and named
  `Finalize — add a line first`. On a read-only connector every write
  control (Create invoice, Edit, Void, Finalize, Mark uncollectible, Add
  line and each line's Edit and Remove) stays in the tab order with
  `focusableWhenDisabled` and is named
  `<action> — unavailable, this connector is read-only`.
- **Two single-choice pickers.** `CustomerSelect` (the new-invoice sheet
  and the list's customer filter) and `LinePricePicker` (the line sheet)
  sit beside the discount pickers in `components/catalog-pickers.tsx`. The
  line picker lists only active prices with one unit amount; tiered and
  volume prices have none to fill the box with.
- **A pick is not a search.** Base UI fills a combobox's input with the
  picked label and calls `onInputValueChange` for it, which searched for
  that label and left a reopened picker with one option or none. Both
  pickers go through `searchComboboxInput` (`lib/search-term.ts`), which
  searches only typed or pasted input and clears the search on any other
  fill, so a reopened picker lists the first page again.
- **Typed picker callbacks.** The `@senly/ui` `Combobox` and `Select`
  wrappers (`packages/ui/src/components/combobox.tsx`, `select.tsx`) now
  pass the primitive's `Value` and `Multiple` generics through, so the
  pickers and the collection-method select type their callbacks instead of
  narrowing `unknown`. The `RadioGroup` wrapper is a `forwardRef` and still
  hands `unknown` to the line sheet's price choice.
- **The discard guard asks only when a save would change something.**
  `routes/invoices/write-form.ts` compares what a save would send (trimmed
  text, parsed quantity and amount, days only under Send invoice), not the
  raw box text, so `' 1 '` against `1` or `8,500.00` against `8500` reads
  as clean.
- **The list's button reads "Create invoice"** like the other lists'
  verb-first buttons; the sheet it opens is titled "New invoice".

Known gaps, not changed here:

- A toast can sit over a sheet's footer buttons until it expires; toast
  placement is shared.
- After a mouse pick in the `@senly/ui` Select, re-picking the value already
  selected leaves focus on the portalled option, and the next Tab leaves the
  sheet.
- Escape in a combobox with a value picked clears the pick (Base UI), so a
  second Escape closes a sheet that is clean again without the guard.
- The customer lane matches one column at a time, so the customer filter
  and picker find `Barasa` but not `David Barasa`.
- Reopening an existing priced line shows `Linked to price_…` (the short
  price id), since a line carries only its `priceId`; the product name
  appears after a pick in the same sheet.
- The line sheet's number boxes drop `-`, so `INVOICE_TOTAL_NEGATIVE` cannot
  be reached from the UI.
