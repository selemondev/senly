# Studio Catalog Phase 4 — Design

**Status:** Implemented (2026-09-24)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, § E Domain vs database operations, roadmap row 4)
**Plan:** `docs/superpowers/plans/2026-09-23-studio-catalog-phase4.md`

## Goal

The catalog: Products, Prices and Discounts, read and written from Studio.
Every read goes through the booted instance's typed `internalAdapter`
methods (plus the model-typed `adapter.findMany` where the typed list cannot
express the read, as the customer search already does). Every write goes
through `senly.$api.products.*`, `senly.$api.prices.*` (including
`prices.tiers.create`) and `senly.$api.discounts.*`, so validation, durable
`events` rows, audit rows and runtime events fire exactly as they do for an
API request.

The model is Stripe's dashboard, adapted to what Senly's API allows:
products are the primary object and own their prices; a price is an
immutable record that is archived and replaced, never edited in place; a
discount is Stripe's coupon and promotion code in one resource.

## Non-goals

- **No meter management.** Usage-based prices pick an existing meter;
  creating, editing or listing meters as a page is Phase 5 (usage). The
  lane exposes one read-only meter list for the picker.
- **No product benefits.** `products.benefits.*` exists on `$api`, but
  benefits are Phase 5 (billing) with their own resource.
- **No tier editing after creation.** `prices.tiers.replace` and
  `.delete` exist, but a live price's tiers are billing terms: changing
  them is the same "archive and replace" as changing an amount. Tiers are
  written once, at creation, and shown read-only afterwards.
- **No discount redemption writes.** Redemptions are made by checkout and
  invoicing; the discount detail lists them read-only.
- **No price search.** Prices are found through their product (the product
  picker, the product detail) or the Prices list's filters.
- **audit_logs actor gap stays out of scope** (parent spec § two gaps).

## Rulings

1. **Product-first, as Stripe.** Products is the primary surface. A
   product's detail owns its prices: active and inactive first, archived
   behind a "Show archived" toggle, "Add price" on the card. Prices keeps
   its own nav entry as a cross-product index with filters, linking every
   row to its product. Cost: two ways to reach a price; the Prices list is
   a finder with no write actions of its own; authoring lives on the
   product.
2. **Prices are immutable; "change" is Duplicate + Archive.** The API lets
   a price change only `active` and `metadata`. The price edit sheet
   offers exactly those two and says why. **Duplicate** opens the price
   form prefilled from an existing price on the same product; **Archive**
   is a confirmed `prices.archive`. This is Stripe's documented flow
   ("create a new price, then archive the existing price").
3. **All five pricing models, named the Stripe way.** The form's model
   picker maps: Standard → `FLAT`, Per unit → `PER_UNIT`, Package →
   `PACKAGE`, Graduated → `TIERED`, Volume → `VOLUME`. Billing is
   One-time (`ONE_TIME`), Recurring (`RECURRING`: interval, interval count,
   trial days) or Usage-based (`METERED`: an existing meter). The fields
   each model needs are exactly the SDK refinements: `usage_aggregation`
   for Per unit / Graduated / Volume; `transform_quantity` (units per
   package, rounding) for Package; no `unit_amount` for Graduated / Volume.
4. **Graduated and Volume prices are written as an inactive-first
   sequence.** Senly creates tiers in a second call (`POST
/prices/:id/tiers`), so the lane runs, in order:
   1. `prices.create` with `active: false`;
   2. `prices.tiers.create` with the tier table;
   3. `prices.update` with `active: true` (only if the caller asked for an
      active price);
   4. `products.update` with `default_price` (only if the caller asked for
      the default).

   If step 2 fails, the lane archives the new price
   (`prices.archive`) and answers the tier failure — no half-configured
   price is ever live. If step 3 or 4 fails, the price stays as it is
   (inactive, or not the default) and the lane answers a partial result
   naming the price id and the step that failed, so the page can
   say exactly what exists. Single-call models (Standard, Per unit,
   Package) are one `prices.create`, plus step 4 when asked.

5. **Product create carries an optional first price.** The create sheet
   has a Pricing section using the same price form. For single-call
   models it becomes the SDK's `default_price_data` (one atomic
   `products.create`). For Graduated / Volume the page creates the
   product, then runs the Ruling 4 sequence with "make default"; if the
   price fails, the product exists and the detail page opens with an
   alert naming the failure and an "Add price" action. Optional because
   the Senly API does not require a price (Stripe's dashboard does).
6. **Product Archive and Delete are distinct, both honest.** Archive is
   `products.update({ active: false })`; its confirmation says it also
   deactivates every price on the product, because the SDK cascades that
   (`internal-adapter.ts` product update). Unarchive is `active: true` and
   does not reactivate prices. Delete is a soft `products.delete`, enabled
   only when the product has no active prices; otherwise the button is
   disabled with the reason in its accessible name (the API would answer
   409 `PRODUCT_HAS_ACTIVE_PRICES`). Confirmation is by typing the product
   name.
7. **Archived prices read through the model-typed adapter.**
   `findPricesByProduct` and `listPrices` exclude archived rows. The lane
   reads them with `adapter.findMany({ model: "prices", where })`, where
   the clauses are `product_id` equal to the product and `archived_at`
   greater than the Unix epoch. That read serves the product detail's
   archived prices and the Prices list's `archived` status, reproducing
   `listPrices`' ordering and cursor contract exactly as `searchCustomers`
   does for customers. No new adapter operator is introduced: `gt` against
   the epoch is true for every archived timestamp and false for null.
8. **Discount targeting uses searchable pickers.** Create offers "applies
   to all" switches plus pickers for products (search by name), prices
   (pick a product, then check its prices) and customers (the existing
   customer search). The form states that code, type, value, duration and
   targets cannot change after creation, because the update schema allows
   only `name`, `description`, `active`, `metadata`.
9. **Pickers read through dedicated lane lists.** Products list gains a
   `search` filter (name contains, case-folded, soft-deleted excluded), the
   Prices list's `product` filter serves the price picker, customers
   already search, and a new read-only `GET …/meters` (`listMeters`,
   `active: true`) serves the meter picker. No picker loads an unbounded
   list.
10. **The fixture seeds catalog coverage** so every surface has real data:
    one meter; a Graduated price with three tiers, a Volume price with
    tiers and a Package price; six discounts (percentage, fixed amount,
    scoped to two products, expired, max uses reached, soft-deleted); and
    `product.*`, `price.*`, `discount.*` events so the timelines render.

## Wire contract

`packages/studio/src/lanes/domain/contract.ts` extends first, as Phases 2
and 3 did: zod schemas, inferred types, per-list encode/decode helpers,
imported by both connector and shell. Timestamps ISO 8601 at the edge
(unix seconds converted once, in the lane); money is a minor-unit integer
beside its `currency` (`KES` is the only currency the SDK accepts today).
Public ids keep the SDK prefixes: `prod_`, `price_`, `di_`, `mtr_`.
Cursors are the SDK's, forwarded verbatim.

**Write inputs come from the SDK, never retyped.**
`productCreateInputSchema = productCreateRequestSchema`,
`productUpdateInputSchema = productUpdateRequestSchema`,
`priceUpdateInputSchema = priceUpdateSchema`,
`discountCreateInputSchema = discountCreateRequestSchema`,
`discountUpdateInputSchema = discountUpdateRequestSchema` (all from
`@senly/core/schemas`). The one Studio-owned write input is
`priceCreateInputSchema = priceCreateSchema.extend({ tiers:
z.array(priceTierCreateRequestSchema).min(1).max(50).optional(),
makeDefault: z.boolean().optional() })`, refined so `tiers` is required
for `TIERED`/`VOLUME` and forbidden otherwise. Tier ordering rules
(ascending `up_to`, exactly one final `null`) stay the route's; the form
enforces them structurally and a violation comes back as the route's own
400 sentence.

**Lists** share Phase 3's shape: `{ data, hasMore }`, limit default 25,
max 100, mutually exclusive cursors. Filters:

| List      | Filters                                                                                  |
| --------- | ---------------------------------------------------------------------------------------- |
| products  | `active` (boolean), `search` (name contains)                                             |
| prices    | `product` (`prod_` id), `status` (`active` \| `inactive` \| `archived`), `type`, `model` |
| discounts | `code`, `active`                                                                         |
| meters    | none (active meters only)                                                                |

**Details:**

- `ProductDetail` = product + prices (`findPricesByProduct`, all
  non-archived) + archived prices (the Ruling 7 read, newest 25) and their
  total (`adapter.count` with the same clauses) + timeline events (capped
  10, `object_type: "product"`).
- `PriceDetail` = price + tiers (`findPriceTiersByPrice`) + product
  summary + meter summary when metered + timeline events (capped 10).
- `DiscountDetail` = discount + target ids resolved to summaries
  (products, prices, customers; capped 25 each, count beside) + recent
  redemptions (`listDiscountRedemptions`, capped 10) + timeline events
  (capped 10).

**Write results:**

- `products.create|update` answer `ProductSummary`; `products.delete`
  answers `{ id, deleted: true }`.
- `prices.create` answers `{ price: PriceSummary }` when every step
  succeeded, or `{ partial: { priceId, failedStep: "activate" |
"make_default", message } }` when the price exists but a later step
  failed (Ruling 4). Both are 201: the price was created either way.
  `prices.update` answers `PriceSummary`; `prices.archive` answers
  `{ id, archived: true }`.
- `discounts.create|update` answer `DiscountSummary`;
  `discounts.delete` answers `{ id, deleted: true }`.

**New error codes**, all with the two-sentence shape Phase 2 established:
`unknown_product`, `unknown_price`, `unknown_discount` (404; malformed and
missing ids are the same verdict). A partial price write is a success
variant, not an error code, so it carries no status of its own.

**New ops:** `products.list|get|create|update|archive|delete`,
`prices.list|get|create|update|archive`,
`discounts.list|get|create|update|delete`, `meters.list`.
`products.archive` is `products.update({ active: false })` under its own
op name so the journal says what the user did.

**404 re-coding.** `toDomainError` maps every callable 404 to
`unknown_customer`. Catalog writes re-code it, as `retryWebhookDelivery`
already does: a 404 on a write addressed by id becomes that resource's
`unknown_*`; a 404 on a create (a referenced product, price, meter or
customer does not exist) becomes `invalid_input` carrying the API's own
sentence. 409s (`PRODUCT_HAS_ACTIVE_PRICES`, `DISCOUNT_CODE_TAKEN`,
duplicate product name) already pass through as `invalid_input` with the
API's sentence.

## Surfaces

### Products

- **List** (`/products`): name, status badge (Active / Archived), default
  price (formatted amount and interval), created. Filters:
  status select, name search. Cursor pager, filtered empty state naming the
  filter, rows are links.
- **Detail** (`/products/$id`): title row with name, status badge, id chip,
  Edit / Archive (or Unarchive) / Delete. Details card (description, type,
  URL, shippable, package dimensions, tax, marketing features, images as
  links, metadata). Prices card: rows (amount, model, billing, status,
  default marker; rows link to price detail), "Show archived (N)" toggle,
  "Add price", per-row Duplicate / Archive. Timeline card.
- **Create / Edit** (right-side Sheet, the customer sheet pattern): name,
  description, type (Service / Good), shipping fields shown for Good
  (shippable, package dimensions), URL, tax, marketing features list,
  metadata editor; create adds the optional Pricing section (Ruling 5).
  Edit also lets the default price be chosen from the product's active
  prices (`default_price`).
- **Archive / Delete** confirmations per Ruling 6.

### Prices

- **List** (`/prices`): amount (or "Tiered"/"Volume" with the first tier),
  product (link), model, billing (one-time / every N interval / metered),
  status badge, created. Filters: product picker, status, type, model.
- **Detail** (`/prices/$id`): title row with the formatted amount, status
  badge, id chip, Edit / Duplicate / Archive. Details card (model, billing,
  trial, aggregation, package size and rounding, meter link, metadata).
  Tiers card for Graduated / Volume (from, up to, per unit, flat fee;
  final tier reads "and above"). Product card. Timeline card.
- **Price form** (Sheet, used by Add price, Duplicate and product create):
  billing type segmented control; model select with a one-line description
  of each model; the fields Ruling 3 names for the chosen model; tier
  table editor for Graduated / Volume (add/remove rows, the final row's
  "up to" fixed as "and above", amounts in major units converted to minor
  units once); meter picker for Usage-based; "Make this the default
  price" checkbox; metadata. Validation runs `priceCreateInputSchema`
  client-side, the same schema the lane parses.
- **Edit** (Sheet): Active switch and metadata only, with the sentence
  "Amount, billing and model can't change once a price exists. Duplicate
  this price to create a new one, then archive this one."
- **Archive** confirmation: states that existing subscriptions on the
  price keep running and new ones cannot use it.

### Discounts

- **List** (`/discounts`): code (monospace), name, value ("20%" or the
  formatted amount), duration ("Once", "Forever", "3 months"), redemptions
  ("4 / 100" or "4"), state badge (Valid / Scheduled / Expired / Used up /
  Inactive), created. Filters: code, active.
- **Detail** (`/discounts/$id`): title row with the code, state badge, id
  chip, Edit / Delete. Terms card (type, value, minimum spend, maximum
  discount, duration, window, per-customer limit, first-time only).
  Applies-to card (products, prices, customers as links, or "All ..." per
  flag). Redemptions card. Timeline card.
- **Create** (Sheet): code, name, description, type and value, minimum
  spend, maximum discount, max uses, max uses per customer, duration and
  months, starts / expires, first-time customers only, applies-to (Ruling
  8), metadata; the "can't change after creation" sentence above the
  submit button.
- **Edit** (Sheet): name, description, active, metadata.
- **Delete** confirmation: type the code.

### Shell

`shell/nav.ts`: Products, Prices, Discounts replace `phase: 4` with
`to: "/products" | "/prices" | "/discounts"`. `router.tsx` registers the
three parents with list and `$id` children. Customer detail's related
targets that point at products or prices link to the new pages instead of
the Database explorer. Every write button is disabled, never hidden, in
read-only mode, with the reason in its accessible name.

## Error handling

The domain lane's codes carry the new resources; the three new
`unknown_*` codes are 404; a partial price write (Ruling 4) is rendered
as a warning alert on the page it lands on, never a toast that
disappears. Driver and callable messages still never reach the wire except
where Phase 2 already allows it (`invalid_input` carries the API's own
sentence). `lib/domain-errors.ts` gains a copy entry per new code; the
typed record makes a missing entry a type error. `DomainErrorPanel`'s
back-link switch gains the three list targets.

## Testing strategy

- **Pure:** contract round-trips (list query encode/decode, cursor mutual
  exclusion, id shapes, `priceCreateInputSchema`'s tiers refinement);
  route table and matcher verdicts with journal op names; `toDomainError`
  re-coding per write; the price sequence against fake callables,
  covering every failure step (tiers fail → archive called, answer is the
  tier error; activate fails → `partial` with `failedStep: "activate"`;
  make-default fails → `partial` with `failedStep: "make_default"`).
- **Real Postgres + Redis (Docker-gated, the domain-lane harness):** each
  list's filters and cursor walk, archived prices read, detail related
  lists, malformed vs missing ids; every write through the real `$api`
  asserting the `events` and `audit_logs` rows written; the Graduated
  sequence end to end (inactive → tiers → active → default); the tier
  failure path leaving an archived price and no live one.
- **UI (pure):** search schemas per list, form logic (the price form's
  per-model field set and major-to-minor conversion, tier table
  invariants, the discount form's targeting payload, update patches
  sending only changed fields), nav and router assertions.
- **Browser gate per PR:** the fixture app at 360 and 1440 px, light and
  dark, DOM-measured; verbatim copy for every new string; a server-side
  probe of the rows each write created; fixture restored afterwards.

## Delivery

One PR per unit, each merged to `dev` after green CI, in order:

1. **Fixture seed** (Ruling 10) — `apps/studio-fixture`.
2. **Products** — contract, reads, writes, routes, pages; product detail's
   prices card read-only (rows, archived toggle; no Add / Duplicate /
   Archive yet).
3. **Prices** — contract, the price sequence, reads, routes, pages, the
   price form, meter picker; wires Add price / Duplicate / Archive on the
   product detail and the Pricing section on product create.
4. **Discounts** — contract, reads, writes, routes, pages, product / price
   / customer pickers.

Each PR updates this spec's As-built block and the parent spec's roadmap
note for what it shipped.

## As built (products)

Shipped as designed — the Products list and detail, the create and edit
sheets, archive, unarchive and delete, with the detail's prices card
read-only as PR 2 scoped it — with these deviations, the code winning over
the plan:

- **Form verdicts discriminate on `state`, not `status`.** The plan wrote
  `{ status: "invalid" | "ready" }`; the customer form already answers
  `{ state: … }`, so the product form matches it, `"unchanged"` included
  (`packages/studio/ui/src/routes/products/write-form.ts`).
- **Tax is create-only.** The SDK's update request takes no `tax` and its
  product response omits it, so the detail reads it from the product's own
  row (`readProductDetail` in `packages/studio/src/lanes/domain/read.ts`)
  and the edit sheet shows it read-only, described by "Tax is set when the
  product is created." (`packages/studio/ui/src/routes/products/write.tsx`).
- **A malformed `package_dimensions` reads as null.** The column is jsonb
  and takes whatever a migration, seed or raw SQL writes; a value that is
  not the SDK's four numbers answers `null` ("—") instead of failing the
  whole detail as a protocol error (`packageDimensionsFrom` in
  `packages/studio/src/lanes/domain/read.ts`, `packageDimensionsSchema` in
  `packages/studio/src/lanes/domain/contract.ts`). The fixture seeds the
  SDK's shape (`apps/studio-fixture/src/seed.ts`).
- **Search sorts `created_at` descending with `id` cursors.** That is
  `listProducts`' own order and cursor comparison, so a searched page lists
  rows as the unsearched list does; the scan steps by offset and keeps each
  id once across batches (`searchProducts` in
  `packages/studio/src/lanes/domain/read.ts`).
- **A toolbar with a filter and a search sizes them apart at phone
  width.** Products is the first list with both; below `40rem` the filter
  keeps its label's width and the search takes the rest on an `8rem` basis.
  The rule matches only a `.domain-list__tools` holding both, so
  filter-only and search-only toolbars are unchanged
  (`packages/studio/ui/src/routes/domain.css`).
- **The customer page helpers are shared, not copied.** `MetadataEditor`,
  `DiscardGuard` and `useInvalidFocus` are exported from
  `packages/studio/ui/src/routes/customers/write.tsx`, and the metadata
  form helpers from `packages/studio/ui/src/routes/customers/write-form.ts`.
  `useInvalidFocus` walks dotted field names into the errors object, so the
  four dimension boxes (`packageDimensions.height`, …) are focused like a
  flat field.
- **Archived prices come from the Ruling 7 read, capped at 25.** The detail
  carries the newest 25 archived prices and their total from
  `adapter.count` with the same clauses (`ARCHIVED_PRICES_LIMIT` in
  `packages/studio/src/lanes/domain/read.ts`); past the cap the card says
  "Showing the newest N of M archived prices."
  (`packages/studio/ui/src/routes/products/detail.tsx`).

## As built (prices)

Shipped as designed — the Prices list and detail, the price form in the
Add price and Duplicate sheets, the edit sheet, archive and the meter
picker, with the product detail's Add price, Duplicate and Archive and
product create's Pricing section wired — with these deviations, the code
winning over the plan:

- **Two SDK bugs were fixed at their cause on the way (#30).** The link
  tables `price_tiers`, `discount_products`, `discount_prices`,
  `discount_customers` and `product_benefits` had a `bigint` primary key
  with no default, so every tier insert failed with Postgres 23502; the
  registry now declares them `.autoIncrement()` (`bigserial`)
  (`packages/senly/src/schema-registry/versions/2026-08-27/tables/`). And
  the native `pg` pool binding read bigint columns as `BigInt`, which
  `JSON.stringify` refuses, so `prices.tiers.list` failed; the runtime
  compiler now reads them in `number` mode
  (`packages/senly/src/db/runtime/compiler.ts`). Both are pinned by
  `packages/senly/tests/schemas/link-table-ids.integration.test.ts`.
- **SDK lists page on the key they sort by (#33).** Lists sorted by
  `created_at` but paged on `id`, so a prices page could repeat rows when
  id order and creation order disagree (seeded ids beside runtime uuidv7
  ones). Every id-cursor list now sorts `id` descending through one pager
  (`packages/senly/src/db/adapters/internal/pagination.ts`); the cursor
  semantics are unchanged.
- **No re-read after the price sequence.** `createPrice` answers from the
  last price callable that succeeded — the activating update's answer, or
  the create's when nothing followed it — and `isDefault` is true only when
  make-default succeeded; no retrieve callable was added
  (`packages/studio/src/lanes/domain/write.ts`).
- **`updatePrice` takes the default price id from a context read.**
  `updatePrice(api, id, patch, defaultPriceId)` keeps `write.ts` read-free;
  the lane parses the patch with `priceUpdateInputSchema` first, then
  `readDefaultPriceId` reads the price and its product's default
  (`packages/studio/src/lanes/domain/index.ts`). A bad patch answers
  `invalid_input` before any read, a missing price `unknown_price`.
- **`PriceDetail.product` is nullable.** A product can be soft-deleted
  while its inactive prices remain; `priceDetailSchema.product` is
  `productSummarySchema.nullable()`
  (`packages/studio/src/lanes/domain/contract.ts`), and the detail's
  product card and the list's product cell read "Deleted product"
  (`packages/studio/ui/src/routes/prices/detail.tsx`, `list.tsx`).
- **Price list rows carry `productName`.** The spec's product link names
  the product, so `priceListRowSchema` is `priceSummarySchema` plus
  `productName`, filled from the `findProductsByIds` batch `readPrices`
  already makes for `isDefault` (`contract.ts`, `readPrices` in
  `packages/studio/src/lanes/domain/read.ts`).
- **List rows show the model without the first tier.** A Graduated or
  Volume row's price cell reads "Tiered" or "Volume", beside the Model
  column's "Graduated" or "Volume", not the first tier § Prices asks for:
  the tiers live in `price_tiers`, and a per-page tier read is one the
  adapter cannot batch (it has no `IN` operator), so it would be one read
  per row (`formatPriceAmount` in
  `packages/studio/ui/src/routes/products/detail.tsx`). The detail's Tiers
  card shows every tier.
- **The archived path sorts `id` descending.** `readArchivedPrices` is one
  `limit + 1` read with every filter applied by the database, paging with
  `id` cursors in `id` order — the order #33 gives `listPrices`, so the two
  status paths list alike (`packages/studio/src/lanes/domain/read.ts`).
- **A Usage-based price's aggregation is taken from its meter.** The SDK
  refuses a metered price whose aggregation differs from its meter's, so
  `MeterPicker` hands back the whole meter and `priceAggregation` sends the
  meter's aggregation; the form shows it read-only, described by "A
  usage-based price adds up units the way its meter does."
  (`packages/studio/ui/src/components/meter-picker.tsx`,
  `packages/studio/ui/src/routes/prices/price-form.ts`).
- **Integer caps on tier and count fields.** The amount, tier bounds and
  tier amounts, package size, interval count and trial days are `integer`
  columns the SDK's schema leaves unbounded, so the form caps them at
  2,147,483,647: "Enter an amount up to 21,474,836.47" and "Enter a number
  up to 2,147,483,647" (`price-form.ts`).
- **A tier failure says the price was archived, inline.** When the tiers
  call fails and the archive succeeds, the lane keeps the code and appends
  "The new price was archived, so nothing is live." (`write.ts`). The Add
  price and Duplicate sheet shows an `invalid_input` or `write_failed`
  refusal as a destructive alert in the sheet (`priceCreateFailure` in
  `price-form.ts`, `packages/studio/ui/src/routes/prices/write.tsx`);
  `useCreatePrice` sets `meta.surface: "inline"` and invalidates when it
  settles (`packages/studio/ui/src/lib/queries.ts`).
- **`@senly/ui` gained a warning `Alert` variant.** shadcn ships only
  default and destructive; the partial-write alerts need warning
  (`packages/ui/src/components/alert.tsx`, `alert.css`).
- **Product create's first price is single-call or two-step.** A Standard,
  Per unit or Package first price folds into `default_price_data` on the
  one `products.create`; a Graduated or Volume one creates the product,
  then runs the price sequence with `active` and `makeDefault` set
  (`productCreatePlan` in
  `packages/studio/ui/src/routes/products/write-form.ts`). A failed second
  step lands on the product with "Product created. Its price wasn't: …"
  and Add price (`firstPriceFailure` in `write-form.ts`,
  `packages/studio/ui/src/routes/products/detail.tsx`).
- **The CI job timeout was raised (#32).** The Docker-backed catalog and
  link-table suites pushed the test step past the 10-minute limit, which
  cancelled passing runs; it is 20 minutes now
  (`.github/workflows/ci.yml`).

## As built (discounts)

Shipped as designed — the Discounts list and detail, the create sheet
with the product, price and customer pickers, the edit sheet and delete —
with these deviations, the code winning over the plan:

- **One state rule, fed by the lane's clock.**
  `discountStateFrom(row, now)`
  (`packages/studio/src/lanes/domain/contract.ts`) is the only place a
  state is decided, first reason winning: inactive, used up, scheduled,
  expired, else valid; a window edge equal to `now` counts as reached. The
  SDK's single `valid` boolean is not used. `toDiscountSummary`
  (`packages/studio/src/lanes/domain/read.ts`) calls it for every list row,
  detail and write answer, and the lane passes its injected `now()` to
  `readDiscounts`, `readDiscountDetail`, `createDiscount` and
  `updateDiscount` (`packages/studio/src/lanes/domain/index.ts`), so a
  test's clock decides the badge.
- **A redemption's amount is `discountAmount`.** The plan named it
  `amount`; the SDK's column is `discount_amount`, so
  `discountRedemptionSchema` is
  `{ id, customerId, discountAmount, createdAt }` (`contract.ts`), shown in
  KES on the Redemptions card.
- **Targets are capped at 25, with the count beside.** Each target list is
  cut to its first 25 join rows, resolved in the join's order
  (`resolveTargets` in `read.ts`), and `productCount`, `priceCount` and
  `customerCount` are the full join lengths. The finders leave out
  soft-deleted products and archived prices, so the count includes
  targets that did not resolve and a resolved list can be shorter than
  its count; the Applies-to card ends with "N more" for the difference
  (`TargetField` in `packages/studio/ui/src/routes/discounts/detail.tsx`).
- **Price targets carry `productName`.** `discountTargetsSchema.prices` is
  `priceListRowSchema`, the prices list's row, filled from the product
  batch `readDiscountTargets` already reads for `isDefault`, so two prices
  with the same amount on different products read apart: "Starter Plan ·
  KES 15,000.00 · Every year", or "Deleted product" when the name is null.
- **The pickers** (`packages/studio/ui/src/components/catalog-pickers.tsx`)
  are multi-select comboboxes that debounce the search by 250 ms, ask for
  10 matches and announce the result count in an always-rendered
  `role="status"` region ("4 products found."). `PricePicker` is two steps:
  a product search ("Product whose prices to choose"), then a checklist of
  that product's active prices, keyed by the product id so switching
  product remounts it, and a placeholder page counts as loading, so no
  price is ever labelled with another product. The region then reads "2
  active prices for Growth Plan.", and picks from several products
  accumulate as "Product · amount · billing" chips.
- **"Applies to all" starts on for all three lists.** `emptyDiscountForm`
  (`packages/studio/ui/src/routes/discounts/write-form.ts`) sets every
  flag, so an unscoped discount submits as it opens, and the form sends
  each flag explicitly; the SDK alone would default products and prices
  to off. A scoped list with nothing picked is refused with "Choose at
  least one product, or apply to all products" and its price and customer
  twins.
- **Ticking "All …" clears the hidden picks.** Ticking "All products",
  "All prices" or "All customers" empties that list; unticking only clears
  the flag, so nothing hidden is sent, kept or brought back as an unnamed
  chip (`packages/studio/ui/src/routes/discounts/write.tsx`).
- **One type-to-confirm delete dialog.** `ConfirmDeleteDialog`, exported
  from `packages/studio/ui/src/routes/customers/write.tsx`, owns the typed
  text and the `confirmationMatches` gate; the box sits in a form whose
  submit is the destructive button, so Enter deletes when the text
  matches and does nothing otherwise. The customer, product and discount
  delete dialogs all render it; the discount's matches its code in any
  case.
- **The code filter matches a whole code.** The SDK compares the
  trimmed, upper-cased term with `normalized_code`, so a partial code
  finds nothing; the filtered empty state says "The search matches a
  whole code, in any case."
  (`packages/studio/ui/src/routes/discounts/list.tsx`).

## Out of phase (recorded, deliberately)

- Meter pages and meter creation (Phase 5 usage).
- Product benefits (Phase 5 billing).
- Editing tiers on an existing price (archive and replace instead).
- Multi-currency prices (the SDK accepts `KES` only).
- The audit_logs actor gap (packages/senly enum), restated as a boundary.

## Follow-ups (recorded)

- `listUsageEvents` and `listSubscriptionSchedules` still compare `id`
  cursors while sorting by another key, so their pages can repeat or skip
  rows when the two orders disagree; #33 moved every other list to `id`.
- `starting_after` under a descending sort answers the newest page, not
  the one adjacent to the cursor. Changing it changes the public API's
  cursor semantics, so it waits on that decision.
