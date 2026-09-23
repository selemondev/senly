# Studio Catalog Phase 4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Products, Prices and Discounts in Studio — list, detail, create, edit, archive and delete — read through the instance's adapters and written only through `senly.$api`.

**Architecture:** The domain lane extends exactly as Phases 2 and 3 built it: contract first (`lanes/domain/contract.ts`), typed `internalAdapter` reads plus the model-typed `adapter.findMany`/`count` where the typed list cannot express the read (`read.ts`), writes through `$api` callables only (`write.ts`), routes in `index.ts`. The UI adds one directory per resource (`search.ts`, `list.tsx`, `detail.tsx`, `write-form.ts`, `write.tsx`) wired through `lib/domain-client.ts`, `lib/queries.ts`, `router.tsx` and `shell/nav.ts`. Graduated and Volume prices are written by a lane-side inactive-first sequence with compensation.

**Tech Stack:** TypeScript, zod 4, `@senly/core/schemas`, `@senly/ui` (Table, Sheet, AlertDialog, Field, Select, Combobox, InputGroup), TanStack Router and Query, vitest, the Docker fixture (`apps/studio-fixture`).

**Spec:** `docs/superpowers/specs/2026-09-23-studio-catalog-phase4-design.md`

## Global Constraints

- **Delivery:** four PRs to `dev`, in order: A seed, B products, C prices, D discounts. Each PR is its own branch in its own worktree under `~/Work/senly-wt/<branch-tail>`, created from the latest `origin/dev` after the previous PR merged. Main pushes, opens the PR, waits for green CI and merges; executors only commit.
- **Paths:** every read/edit/write uses ABSOLUTE worktree paths. Relative paths resolve to `~/Work/senly`, the user's checkout, which no task may touch.
- **Setup per worktree:** `bun install --frozen-lockfile`, then `bunx turbo build --filter='@senly/studio^...'` (workspace packages resolve through `dist`).
- Tabs, 80 columns. Comments say why, never what. `bunx oxfmt <changed files>` before every commit (the pre-commit hook runs `oxlint` and `oxfmt --check` repo-wide). Never `--no-verify`.
- **Commits:** conventional, lowercase imperative subject, body lines ≤ 100 characters (commitlint). One commit per task. Message `Main` on hub for "index granted" before each commit, because tasks in one PR share one worktree index; `git add <exact files>`; never `stash`/`reset`/`checkout`/`restore`.
- **Types:** vitest does not type-check. Run `bunx tsc -p packages/studio/tsconfig.json --noEmit`, `-p packages/studio/tsconfig.tests.json --noEmit` and `-p packages/studio/ui/tsconfig.json --noEmit`. `bunx oxlint packages/studio` must exit 0 (warnings are the standing baseline).
- **Tests:** plain `cd packages/studio && bunx vitest run --config ../../vitest.config.ts <file>`. Docker-gated suites need the fixture containers running; a skipped suite is not a pass.
- **Writes go through `$api` only.** Reads prefer typed `internalAdapter` methods; `adapter.findMany`/`adapter.count` only for the reads the spec names (product search, archived prices).
- **Edge formats:** timestamps ISO 8601 (unix seconds converted once, in the lane, via `isoFromUnix`); money a minor-unit integer beside `currency`; public ids keep the SDK prefixes `prod_`, `price_`, `di_`, `mtr_`.
- **Write inputs come from `@senly/core/schemas`, never retyped**, except `priceCreateInputSchema` (spec § Wire contract).
- **UI:** read `/home/selemondev/Work/senly-polish/.omp/rules/interface-craft.md` before any UI task. Every write button is disabled (never hidden) under `handshake.readOnly`, with the reason in its accessible name. Lists use the `@senly/ui` Table, not DataGrid.
- **Browser gate servers:** connector ports must be 4983–4993 and 4983 is the user's; vite needs env `STUDIO_CONNECTOR_PORT=<connector port>`. Start both through `hub` `op:"start"`, never bash. Use a uniquely named browser tab.
- **Parallel waves:** a task's Files list is exclusive. Touching a file outside it means STOP and message `Main`.
- **Model roles:** executors run on glm-5.3 (flash for mechanical tasks); each PR's review runs on opus 5; Main (opus 4.8) orchestrates. If the session model differs, proceed and note it.
- The `audit_logs` actor gap is out of scope.

---

## PR A — Fixture seed (`test/studio-catalog-seed`)

### Task A1: Seed catalog coverage

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts`

**Interfaces:**

- Consumes: `uuidFor(family, index)`, `iso`, `insertRows`, `SEEDED_TABLES`, the family constants (`PRODUCT = 2`, `PRICE = 3`, `EVENT = 8`, `REFUND = 12`), `PRODUCT_NAMES`, `PRICE_SPECS`, `seedPrices`, `seedEvents`, `EVENT_OBJECTS`.
- Produces (PRs B–D rely on these rows existing): one active meter; three new prices (Graduated with three tiers, Volume with two tiers, Package); six discounts; catalog events. New families `METER = 13`, `PRICE_TIER = 14`, `DISCOUNT = 15`.

- [ ] **Step 1: Read the DDL** in `packages/senly/tests/support/schema.pg.sql` for `meters`, `prices`, `price_tiers`, `discounts`, `discount_products`, `discount_prices`, `discount_customers`, `events`. Record every NOT NULL column and every check constraint (the `prices` table has six interlocking checks; `seed.ts` ~L286 names them). Column names come from the DDL, never from the API schemas (for example `prices.model`, not `pricing_model`).
- [ ] **Step 2: Implement `seedMeters`** — one row `uuidFor(METER, 0)`, name "API calls", slug `api-calls`, event name `api.call`, aggregation `SUM`, active. Insert before `seedPrices`.
- [ ] **Step 3: Extend `PRICE_SPECS`** with three prices on the "Usage Credits" product: Graduated (`model TIERED`, `type RECURRING` monthly, `usage_aggregation SUM`, `unit_amount` null), Volume (`model VOLUME`, same billing), Package (`model PACKAGE`, `unit_amount 50000`, `transform_quantity_divide_by 10`, `transform_quantity_round UP`). Implement `seedPriceTiers`: Graduated tiers `(up_to 100, unit 500, flat 0)`, `(up_to 1000, unit 300, flat 0)`, `(null, unit 100, flat 0)`; Volume tiers `(up_to 50, unit 1000, flat 0)`, `(null, unit 700, flat 0)`. The check constraints decide exact column values — satisfy them rather than dropping a price.
- [ ] **Step 4: Implement `seedDiscounts`** (family `DISCOUNT`), six rows, with `normalized_code` = trimmed upper-case code:
  1. `WELCOME20` — PERCENTAGE 20, ONCE, applies to all products/prices/customers, active.
  2. `KES500OFF` — FIXED_AMOUNT 50000, FOREVER, `minimum_amount 200000`, active.
  3. `WORKSHOP10` — PERCENTAGE 10, REPEATING 3 months, `applies_to_all_products false`, `discount_products` rows for products 0 and 3.
  4. `SUMMER` — expired: `starts_at` 60 days ago, `expires_at` 30 days ago.
  5. `LAUNCH100` — `max_uses 100`, `times_redeemed` 100 if the column exists; otherwise the redemption rows the DDL needs to make the count reach the limit. Read `countDiscountRedemptions` in `internal-adapter.ts` to learn which one the SDK counts.
  6. `RETIRED` — soft-deleted (`deleted true`, `deleted_at` set).
- [ ] **Step 5: Seed catalog events.** Add `product`, `price` and `discount` to `EVENT_OBJECTS` so `seedEvents` spreads some of its 80 events over them with types `product.created`, `product.updated`, `price.created`, `price.deleted`, `discount.created`, pointing at seeded rows' uuids. Keep the total at 80 and keep every existing object type represented.
- [ ] **Step 6: Wire and run.** Add the new tables to `SEEDED_TABLES` in FK order (meters before prices; price_tiers after prices; discounts, then the junction tables). Run `cd apps/studio-fixture && bun run up && bun run seed`. Expected: the seeded-rows table lists `meters 1`, `prices 15`, `price_tiers 5`, `discounts 6`, `discount_products 2`, and `events 80`. Then run `grep -rn "prices.*12\|12.*prices" packages/studio/tests apps/studio-fixture` to find any test pinning the old count and fix it.
- [ ] **Step 7: Commit.** `git add apps/studio-fixture/src/seed.ts && git commit -m "test(studio-fixture): seed catalog coverage"` with a body naming the rows added and why (every Phase 4 surface needs real data).

**Gate (Main):** push, PR "test(studio-fixture): seed catalog coverage", CI green, merge.

---

## PR B — Products (`feat/studio-catalog-products`)

Wave 1 (B1) lands first; Wave 2 (B2, B3, B5) runs in parallel; Wave 3 (B4, B6) in parallel; Wave 4 (B7, B8); B9 is the gate.

### Task B1: Products contract, codes, copy

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts`
- Modify: `packages/studio/src/lanes/domain/errors.ts`
- Modify: `packages/studio/ui/src/lib/domain-errors.ts`
- Modify: `packages/studio/ui/src/routes/customers/errors.tsx` (the `backToList` switch only)
- Test: `packages/studio/tests/domain-catalog-contract.test.ts` (create)

**Interfaces — Produces** (later tasks import exactly these names):

- `productIdSchema`, `priceIdSchema`: regex `^prod_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i` (and `price_`), message `Expected a product id of the form prod_<uuid>` (and price), mirroring `customerIdSchema`.
- `priceTypeSchema = z.enum(["ONE_TIME","RECURRING","METERED"])`, `pricingModelSchema = z.enum(["FLAT","PER_UNIT","TIERED","VOLUME","PACKAGE"])`, `billingIntervalSchema = z.enum(["DAY","WEEK","MONTH","YEAR"])`, each with a comment naming the `@senly/shared` enum it mirrors (studio does not depend on `@senly/shared`).
- `priceSummarySchema = z.object({ id, productId, unitAmount: z.number().int().nullable(), currency: z.string(), type: priceTypeSchema, model: pricingModelSchema, billingInterval: billingIntervalSchema.nullable(), billingIntervalCount: z.number().int().nullable(), active: z.boolean(), archivedAt: z.string().nullable(), isDefault: z.boolean(), createdAt: z.string() })`.
- `productSummarySchema = z.object({ id, name, description: z.string().nullable(), type: z.enum(["service","good"]).nullable(), active: z.boolean(), defaultPrice: priceSummarySchema.nullable(), createdAt })`; `productListSchema = { data, hasMore }`.
- `productFullSchema = productSummarySchema.extend({ images: z.array(z.string()), url: z.string().nullable(), shippable: z.boolean().nullable(), packageDimensions: z.object({ height, length, weight, width: z.number() }).nullable(), tax: z.number().nullable(), marketingFeatures: z.array(z.object({ name: z.string() })), metadata: z.unknown(), updatedAt: z.string().nullable() })`.
- `productDetailSchema = z.object({ product: productFullSchema, prices: z.array(priceSummarySchema), archivedPrices: z.array(priceSummarySchema), archivedPriceCount: z.number().int(), events: z.array(eventSummarySchema) })`.
- `productListQuerySchema` (`limit`, `startingAfter`, `endingBefore` with the mutual-exclusion refine, `active?: z.boolean()`, `search?: z.string().trim().min(1).max(100)`) + `encodeProductListQuery` / `decodeProductListQuery` (wire: `limit`, `starting_after`, `ending_before`, `active` as `"true"|"false"`, `search`), copied from the customers pair.
- `productCreateInputSchema = productCreateRequestSchema`, `productUpdateInputSchema = productUpdateRequestSchema` (imported from `@senly/core/schemas`), `productDeletedSchema = z.object({ id: z.string(), deleted: z.literal(true) })`.
- `domainErrorCodeSchema` gains `"unknown_product"`; `DOMAIN_ERROR_STATUS.unknown_product = 404`.
- `domainOpSchema` gains `"products.list" | "products.get" | "products.create" | "products.update" | "products.archive" | "products.delete"`.
- `LANE_COPY.unknown_product = { title: "Product not found", body: "It may have been deleted, or the link has a typo." }` (match the existing entries' voice exactly; read two first). `backToList("unknown_product")` returns the Products list link with `initialProductsSearch` — import it lazily from `../products/search` (created by B5): until B5 lands, point it at `"/products"` with `search: {}` and leave a `// B5 replaces` marker that B5 removes.

- [ ] **Step 1: Write failing tests** in `tests/domain-catalog-contract.test.ts`: (a) `productIdSchema` accepts `prod_01234567-89ab-cdef-0123-456789abcdef`, rejects `price_…` and a bare uuid; (b) `decodeProductListQuery(new URLSearchParams("active=false&search=%20kit%20"))` gives `{ active: false, search: "kit", limit: 25 }`; (c) cursors together fail with a message containing `mutually exclusive`; (d) `encodeProductListQuery` round-trips through decode; (e) `productCreateInputSchema.safeParse({ name: "" }).success === false`; (f) `DOMAIN_ERROR_STATUS.unknown_product === 404`.
- [ ] **Step 2: Run red.** `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-catalog-contract.test.ts` → FAIL (exports missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green + all three tsc configs.**
- [ ] **Step 5: Format, lint, commit** `feat(studio): contract for catalog products`.

### Task B2: Product reads

**Files:**

- Modify: `packages/studio/src/lanes/domain/read.ts`
- Test: `packages/studio/tests/domain-reads-catalog.test.ts` (create, Docker-gated)

**Interfaces:**

- Consumes: B1's schemas and types.
- Produces: `readProducts(ctx, query: ProductListQuery): Promise<ProductList>`, `readProductDetail(ctx, productId: string): Promise<ProductDetail>`, mappers `toPriceSummary(price: SdkPrice, defaultPriceId: string | null): PriceSummary` and `toProductSummary(product: SdkProduct): ProductSummary` (exported; PR C reuses `toPriceSummary`), and the `PRODUCT_ID_PREFIX = "prod_"` / `PRICE_ID_PREFIX = "price_"` physical-id slicers.
- `DomainContext.internalAdapter` gains (structural, the existing style): `listProducts(limit?, startingAfter?, endingBefore?, where?: { active?: boolean }): Promise<SdkList<SdkProduct>>`, `findProductById(id: string): Promise<SdkProduct | null>`, `findPricesByProduct(productId: string): Promise<SdkPrice[]>`. `DomainModel` gains `"prices"`; `adapter.findMany` gains overloads for `model: "products"` (row type `ProductRow`) and `model: "prices"` (row type `PriceRow`), with the drizzle row-type caveat comment copied from `CustomerRow`.

Read rules:

- `readProducts` without `search` forwards to `listProducts` verbatim. With `search`, it runs `adapter.findMany({ model: "products", … })` reproducing `listProducts`' contract exactly as `searchCustomers` does: `name contains caseFoldedPattern(term)`, `deleted eq false`, cursor clauses on `id`, `limit + 1` rows, `hasMore` from the extra row, `sortBy id desc`. Rows from `findMany` are DB rows: map them through a `productFromRow` that yields the same `SdkProduct` shape `listProducts` returns (its `default_price` join included — read `listProducts` L2412 and do the same join with one `findPricesByIds` call for the page).
- `readProductDetail` validates the id with `productIdSchema` first (malformed → `StudioDomainError("unknown_product", "\"<id>\" is not a product id.")`), then `findProductById(physicalId)` (null → `unknown_product` with the "no product … on this instance" sentence, mirroring `readCustomerDetail`). Then, in parallel: `findPricesByProduct(physicalId)`; the archived read `adapter.findMany({ model: "prices", where: [{ field: "product_id", value: physicalId }, { field: "archived_at", value: new Date(0), operator: "gt" }], limit: 25, sortBy: { field: "id", direction: "desc" } })`; `adapter.count` with the same two clauses; `listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, { object_type: "product", object_id: physicalId })`.
- `isDefault` is `price.id === product.default_price?.id`.

- [ ] **Step 1: Write failing tests** (copy the `beforeAll`/`afterAll` harness from `tests/domain-lane.test.ts`, which boots real Postgres + `createSenly`). Seed through `senly.$api.products.create` and `.prices.create`/`.archive` so rows are exactly what the SDK writes. Cases: (a) `readProducts({ active: false })` returns only the inactive product; (b) cursor walk with limit 2 visits every product once, `hasMore` false on the last page; (c) `search: "KIT"` matches a product named "Starter kit" and not "Pro plan"; (d) search pages walk like (b); (e) a soft-deleted product never appears in either path; (f) the detail lists active + inactive prices, one archived price in `archivedPrices`, `archivedPriceCount === 1`, `isDefault` true on exactly the default; (g) malformed id and missing id both reject with `code === "unknown_product"`.
- [ ] **Step 2: Run red** with the fixture containers up.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green (0 skipped) + tsc.** Errors are allowed only in `index.ts`, which B4 owns.
- [ ] **Step 5: Commit** `feat(studio): read catalog products`.

### Task B3: Product writes

**Files:**

- Modify: `packages/studio/src/lanes/domain/write.ts`
- Test: `packages/studio/tests/domain-writes-catalog.test.ts` (create; pure section plus a Docker-gated section)

**Interfaces:**

- Consumes: B1's input schemas; `toDomainError`, `invalidInput`, `DomainWriteCallable`; B2's `toProductSummary` (import from `./read`).
- Produces: `DomainWriteCallables` gains `products: { create; update; delete: DomainWriteCallable }`. Exports `createProduct(api, input: unknown): Promise<ProductSummary>`, `updateProduct(api, id: string, patch: unknown): Promise<ProductSummary>`, `setProductActive(api, id: string, active: boolean): Promise<ProductSummary>`, `deleteProduct(api, id: string): Promise<{ id: string; deleted: true }>`, and the helper `recodeNotFound(error: StudioDomainError, code: DomainErrorCode): StudioDomainError` (PRs C and D reuse it).

Rules:

- Each write `safeParse`s its input (failure → `invalidInput`), calls the callable (`{ body }` / `{ params: { id }, body }` / `{ params: { id } }`), guards the answer's shape with a local `productFrom(value: unknown): SdkProduct` (a wrong shape is `write_failed`), maps through `toProductSummary`, and catches with `toDomainError(e, "write_failed")`.
- Writes addressed by id re-code `unknown_customer` to `unknown_product` via `recodeNotFound`, mirroring `retryWebhookDelivery`. On `createProduct` a 404 (a missing `default_price`) becomes `invalid_input` carrying the API's sentence.
- `setProductActive` is `products.update({ params: { id }, body: { active } })`. It is a separate export because its op name differs (`products.archive`), not because its call does.

- [ ] **Step 1: Write failing tests.** Pure, with fake callables recording their calls: (a) `createProduct` with `{ name: "" }` rejects `invalid_input` and never calls the callable; (b) `updateProduct` passes `{ params: { id }, body }` through verbatim; (c) a callable rejecting with a 404 "No product found…" error makes `updateProduct` reject `unknown_product`; (d) a malformed callable answer rejects `write_failed`. Docker-gated, through the real `$api`: (e) create writes a `product.created` row to `events` and one `audit_logs` row; (f) `setProductActive(false)` flips every price on the product to inactive (the SDK cascade the spec's Ruling 6 depends on); (g) `deleteProduct` on a product with an active price rejects `invalid_input` whose message is the API's `PRODUCT_HAS_ACTIVE_PRICES` sentence, then succeeds after the price is archived.
- [ ] **Step 2: Run red.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green + tsc.**
- [ ] **Step 5: Commit** `feat(studio): write catalog products through the sdk`.

### Task B4: Product routes

**Files:**

- Modify: `packages/studio/src/lanes/domain/index.ts`
- Test: `packages/studio/tests/domain-routes-catalog.test.ts` (create)

**Interfaces:**

- Consumes: B2's reads, B3's writes, B1's query decode.
- Produces: `DomainLane` gains `listProducts(query)`, `getProduct(id)`, `createProduct(payload)`, `updateProduct(id, payload)`, `archiveProduct(id)`, `unarchiveProduct(id)`, `deleteProduct(id)`. Routes under `/api/studio/domain`:

| Method | Path                      | Op                 | Answer                      |
| ------ | ------------------------- | ------------------ | --------------------------- |
| GET    | `/products`               | `products.list`    | 200 `ProductList`           |
| GET    | `/products/:id`           | `products.get`     | 200 `ProductDetail`         |
| POST   | `/products`               | `products.create`  | 201 `ProductSummary`        |
| PUT    | `/products/:id`           | `products.update`  | 200 `ProductSummary`        |
| POST   | `/products/:id/archive`   | `products.archive` | 200 `ProductSummary`        |
| POST   | `/products/:id/unarchive` | `products.update`  | 200 `ProductSummary`        |
| DELETE | `/products/:id`           | `products.delete`  | 200 `{ id, deleted: true }` |

The two-segment action paths need `pathMatches`/`idFrom` to accept one trailing literal segment. Read how `retryWebhookDelivery`'s `/webhook-deliveries/:id/retry` path is matched and reuse that mechanism; add nothing new if it already exists.

- [ ] **Step 1: Write failing tests** against a recording lane (the `domain-routes-phase3.test.ts` pattern): every row of the table resolves to its op; `PATCH /products/x` answers 405 with an `allow` list; `/products/x/nope` answers 404 `unknown_route`; create answers 201.
- [ ] **Step 2: Run red.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green + tsc**, now clean in all three configs.
- [ ] **Step 5: Commit** `feat(studio): route catalog product reads and writes`.

### Task B5: UI lib — products client, queries, search

**Files:**

- Modify: `packages/studio/ui/src/lib/domain-client.ts`
- Modify: `packages/studio/ui/src/lib/queries.ts`
- Create: `packages/studio/ui/src/routes/products/search.ts`
- Modify: `packages/studio/ui/src/routes/customers/errors.tsx` (replace B1's `// B5 replaces` marker only)
- Test: `packages/studio/ui/tests/products-page.test.ts` (create)

**Interfaces:**

- Consumes: B1's contract (through the lane barrel the UI already imports).
- Produces: `DomainClient` gains `listProducts(query, signal)`, `getProduct(id, signal)`, `createProduct(input)`, `updateProduct(id, patch)`, `archiveProduct(id)`, `unarchiveProduct(id)`, `deleteProduct(id)`. `studioQueryKeys.domain.products(clientId, query)` and `.product(clientId, id)`. Hooks `useProductList`, `useProduct`, `useCreateProduct`, `useUpdateProduct(client, id)`, `useArchiveProduct(client, id)`, `useUnarchiveProduct(client, id)`, `useDeleteProduct(client)`, each mutation invalidating `domain.all`. `search.ts`: `productsSearchSchema` (limit ∈ `PAGE_SIZES`, cursor trail, `status: "active" | "archived" | "all"` default `"all"`, `q: string` default `""`, each `.catch()`-healed), `initialProductsSearch`, `productQueryFromSearch(search): ProductListQuery` (`status` maps to `active`; empty `q` omits `search`).

- [ ] **Step 1: Write failing tests:** (a) `productsSearchSchema.parse({ limit: "7", status: "nope" })` heals to the defaults; (b) `productQueryFromSearch({ …, status: "archived", q: " kit " })` gives `{ active: false, search: "kit" }`; (c) stubbed `fetch`: `createProduct` POSTs to `…/domain/products` with `x-studio-token` and parses a 201; a `{ code: "unknown_product" }` 404 body becomes a `DomainLaneError`.
- [ ] **Step 2: Run red.** `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/products-page.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run green + UI tsc.**
- [ ] **Step 5: Commit** `feat(studio): products client, queries and url state`.

### Task B6: Product form logic

**Files:**

- Create: `packages/studio/ui/src/routes/products/write-form.ts`
- Test: `packages/studio/ui/tests/product-write-form.test.ts` (create)

**Interfaces:**

- Consumes: B1's `productCreateInputSchema` / `productUpdateInputSchema`; the customers form's `MetadataRow` helpers (import from `../customers/write-form`, never copy).
- Produces: `ProductFormValues = { name; description; type: "service" | "good"; url; tax: string; shippable: boolean; packageDimensions: { height; length; weight; width: string }; marketingFeatures: string[]; metadata: MetadataRow[] }`, `emptyProductForm()`, `productFormFrom(product: ProductFull): ProductFormValues`, `validateProductCreate(values): { status: "invalid"; errors: Record<string, string> } | { status: "ready"; input: ProductCreateInput }`, `productUpdatePatch(shown, values, defaultPriceId: string | null, chosenDefault: string | null)` → `unchanged | invalid | ready` (only changed fields; `null` clears `url`/`package_dimensions`; `default_price` only when changed), `createFormDirty`, `editFormDirty`, `deleteConfirmationTarget(product) = product.name`.
- Rules: shipping fields are sent only when `type === "good"`; empty numeric strings are omitted, never sent as `0`; tax parses as a positive number or is an error "Enter a tax rate above 0".

- [ ] **Step 1: Write failing tests** for each rule, plus: a `good` with all four dimensions builds `package_dimensions`; three of four dimensions is an error on the missing one; switching `good` to `service` drops the shipping fields from the payload.
- [ ] **Step 2: Run red.** **Step 3: Implement.** **Step 4: Run green + UI tsc.**
- [ ] **Step 5: Commit** `feat(studio): product form logic`.

### Task B7: Product pages

**Files:**

- Create: `packages/studio/ui/src/routes/products/list.tsx`, `detail.tsx`, `write.tsx`
- Modify: `packages/studio/ui/src/routes/domain.css` (only if a class the Phase 3 vocabulary lacks is needed; prefer existing classes)

**Interfaces:**

- Consumes: B5's hooks and search; B6's form logic; `DomainErrorPanel`, `IdChip`, `useBackToList`, `JsonCode`, `formatMoney`, `formatDateTime`, `statusTone`, `MetadataEditor`, `DiscardGuard`, `useInvalidFocus` (all existing; read `routes/customers/*` and `routes/payment-intents/*` first and copy their structure).
- Produces: `ProductsListPage`, `ProductDetailPage` components; `ProductCreateDialog`, `ProductEditDialog`, `ProductArchiveDialog`, `ProductDeleteDialog`; `formatPriceAmount(price: PriceSummary): string` and `formatBilling(price: PriceSummary): string` in `detail.tsx`, exported for PR C.

Page behaviour, verbatim copy:

- List per spec § Products; the empty state for a filtered list reads `No archived products` / `No products match "<q>"`, with "Clear filters".
- Detail prices card, read-only in this PR: rows link to `/database/prices?filter=id:eq:<physical id>` (PR C repoints them), archived rows behind a `Show archived (N)` toggle.
- Archive dialog body: `Archiving hides this product from new checkouts and deactivates all N of its prices. Existing subscriptions keep running.` Unarchive needs no dialog and does not reactivate prices; its toast says so: `Product unarchived. Its prices stay inactive until you activate them.`
- Delete is disabled while any price is active, with accessible name `Delete product — archive its N active prices first`. The dialog asks for the product name.
- Edit sheet: "Default price" select over the product's active prices.

- [ ] **Step 1:** Implement the three files.
- [ ] **Step 2:** UI tsc clean, oxlint exit 0.
- [ ] **Step 3: Commit** `feat(studio): product pages`.

### Task B8: Router, nav, customer links

**Files:**

- Modify: `packages/studio/ui/src/router.tsx`, `packages/studio/ui/src/shell/nav.ts`
- Modify: `packages/studio/ui/src/routes/customers/detail.tsx` (`relatedTarget` only)
- Modify: `packages/studio/ui/tests/router-phase3.test.ts`

- [ ] **Step 1:** Register `/products` (list with `validateSearch: productsSearchSchema.parse`, `$id` detail) in the flat `routeTree`. `nav.ts`: Products `phase: 4` → `to: "/products"`. `relatedTarget("products", id)` returns the product page. Extend `router-phase3.test.ts` so it asserts the Products item is a live link.
- [ ] **Step 2:** Run the UI tests (`ui/tests/router-phase3.test.ts`, `ui/tests/nav-title.test.ts`, `ui/tests/customer-detail-phase3.test.ts`) → PASS; UI tsc clean.
- [ ] **Step 3: Commit** `feat(studio): open the products pages from the nav`.

### Task B9: Gate — browser pass, review, as-built

- [ ] **Step 1: Browser pass** (connector 4984, vite 4501, fixture seeded by PR A), 360 and 1440 px, light and dark. Measure and report:
  - Page and table overflow.
  - Control-row alignment.
  - Every verbatim string above.
  - Create, edit, archive, unarchive and delete run end to end, each probed server-side: the `products` row, the `events` row, and every price's `active` after archive.
  - Read-only mode: launch with `--read-only` and check every write button is disabled with its reason.
  - Afterwards, restore the fixture with `bun run seed`.
- [ ] **Step 2: Review** of the branch diff (opus 5, reviewer agent) against the spec and interface-craft rules; fix findings at their cause.
- [ ] **Step 3: Docs.** Add an `## As built (products)` block to the spec and update the parent spec's roadmap note. Commit `docs(studio): record catalog products as built`.
- [ ] **Step 4 (Main):** push, PR, CI green, merge.

---

## PR C — Prices (`feat/studio-catalog-prices`)

Wave 1 (C1); Wave 2 (C2, C3, C5, C6 in parallel); Wave 3 (C4, C7); Wave 4 (C8); C9 gate.

### Task C1: Prices contract

**Files:** `contract.ts`, `errors.ts`, `ui/src/lib/domain-errors.ts`, `routes/customers/errors.tsx` (`backToList` only); Test: extend `tests/domain-catalog-contract.test.ts`.

**Interfaces — Produces:**

- `meterIdSchema` (`mtr_`), `meterSummarySchema = { id, name, slug, eventName, aggregation: z.string() }`, `meterListSchema = { data: z.array(meterSummarySchema) }`.
- `priceTierSchema = { upTo: z.number().int().nullable(), unitAmount: z.number().int(), flatAmount: z.number().int() }`.
- `priceFullSchema = priceSummarySchema.extend({ meterId: z.string().nullable(), trialPeriodDays: z.number().int().nullable(), usageAggregation: z.string().nullable(), transformQuantity: z.object({ divideBy: z.number().nullable(), round: z.string().nullable() }), metadata: z.unknown(), updatedAt: z.string().nullable() })`.
- `priceDetailSchema = { price: priceFullSchema, tiers: z.array(priceTierSchema), product: productSummarySchema, meter: meterSummarySchema.nullable(), events: z.array(eventSummarySchema) }`.
- `priceStatusSchema = z.enum(["active","inactive","archived"])`; `priceListQuerySchema` (+ `product?: productIdSchema`, `status?: priceStatusSchema`, `type?: priceTypeSchema`, `model?: pricingModelSchema`) + encode/decode (wire: `product`, `status`, `type`, `model`).
- `priceCreateInputSchema` exactly as the spec's Wire contract, refined with the message `Graduated and volume prices need a tier table; other models take none.`
- `priceUpdateInputSchema = priceUpdateSchema`; `priceArchivedSchema = { id, archived: z.literal(true) }`.
- `priceCreateResultSchema = z.union([z.object({ price: priceSummarySchema }), z.object({ partial: z.object({ priceId: z.string(), failedStep: z.enum(["activate","make_default"]), message: z.string() }) })])`.
- Code `unknown_price` (404) with copy; ops `prices.list|get|create|update|archive`, `meters.list`.

- [ ] Steps 1–5 as B1. Tests: the tiers refinement both ways; `unit_amount` with `TIERED` rejected by the SDK refinement ("unit_amount not allowed…"); query round-trip; result union parses both variants. Commit `feat(studio): contract for catalog prices`.

### Task C2: Price and meter reads

**Files:** `read.ts`; Test: extend `tests/domain-reads-catalog.test.ts`.

**Produces:** `readPrices(ctx, query)`, `readPriceDetail(ctx, id)`, `readMeters(ctx)`, `toPriceFull`, `toMeterSummary`. `DomainContext.internalAdapter` gains `listPrices(limit?, startingAfter?, endingBefore?, where?: { product_id?; active?; type?; pricing_model? })`, `findPriceById(id, options?: { includeArchived?: boolean })`, `findPriceTiersByPrice(priceId)`, `listMeters(limit?, startingAfter?, endingBefore?, where?: { active?: boolean })`, `findMeterById(id)`.

Rules:

- `status: "archived"` reads through the Ruling 7 `adapter.findMany` path with the same cursor contract; `active`/`inactive` map to `listPrices`' `active`; no status means `listPrices` without `active` (non-archived only, as the SDK lists).
- `isDefault` needs each price's product `default_price_id`. Batch it: one `findProductsByIds` over the page's distinct product ids.
- Detail uses `findPriceById(physicalId, { includeArchived: true })`, so an archived price has a page.
- Meters: `listMeters(100, undefined, undefined, { active: true })`. The picker never needs more; document the cap.

- [ ] Tests: each status filter; archived cursor walk; a Graduated price's tiers ordered by `up_to` with null last; a metered price's meter summary; malformed and missing ids reject `unknown_price`; `readMeters` returns only active meters. Commit `feat(studio): read catalog prices and meters`.

### Task C3: Price writes and the tier sequence

**Files:** `write.ts`; Test: extend `tests/domain-writes-catalog.test.ts`.

**Produces:** `DomainWriteCallables` gains `prices: { create; update; archive; tiers: { create } }`. Exports `createPrice(api, input: unknown): Promise<PriceCreateResult>`, `updatePrice(api, id, patch)`, `archivePrice(api, id)`.

`createPrice` algorithm (spec Ruling 4). `wantActive = input.active ?? true`.

```ts
const parsed = priceCreateInputSchema.safeParse(input);
if (!parsed.success) throw invalidInput(parsed.error);
const { tiers, makeDefault, ...body } = parsed.data;
const tiered = tiers !== undefined;
const created = priceFrom(
	await call(() =>
		api.prices.create({ body: tiered ? { ...body, active: false } : body }),
	),
);
if (tiered) {
	try {
		await api.prices.tiers.create({
			params: { price_id: created.id },
			body: { tiers: tiers.map(toSdkTier) },
		});
	} catch (error) {
		await api.prices.archive({ params: { id: created.id } }).catch(() => {});
		throw toDomainError(error, "write_failed");
	}
	if (wantActive) {
		try {
			await api.prices.update({
				params: { id: created.id },
				body: { active: true },
			});
		} catch (error) {
			return partial(created.id, "activate", error);
		}
	}
}
if (makeDefault) {
	try {
		await api.products.update({
			params: { id: body.product_id },
			body: { default_price: created.id },
		});
	} catch (error) {
		return partial(created.id, "make_default", error);
	}
}
return {
	price: toPriceSummary(
		await reread(created.id),
		makeDefault ? created.id : null,
	),
};
```

`call` wraps a callable so its rejection goes through `toDomainError` with 404 re-coded to `invalid_input` (a missing product or meter on create). `partial(id, step, error)` builds the partial variant, whose message states what exists. The two templates are `Price <id> was created but is still inactive: <reason>.` and `Price <id> was created but isn't the default: <reason>.` The `reason` is the `toDomainError` message. Read the tiers route (`routes/price-tiers/index.ts` L394) for its exact params key before wiring, and correct `price_id` if it differs. The archive compensation swallows its own failure, but the thrown tier error then carries the sentence ` The half-created price <id> could not be archived; archive it from its page.`

- [ ] Tests. Pure, fake callables:
  - (a) Standard price: one `create` call, `active` untouched.
  - (b) Graduated: create is called with `active: false`, then tiers, then update `active: true`, in that order.
  - (c) The tiers call rejects: archive is called with the new id, and the answer is the tier error.
  - (d) The tiers call rejects and so does archive: the message names the price id.
  - (e) Update rejects: the answer is `partial` with `failedStep: "activate"`.
  - (f) `makeDefault` with a failing product update: `partial` with `failedStep: "make_default"`.
  - (g) `active: false` requested on a Graduated price: no activation call.

  Docker-gated, real `$api`:
  - (h) The Graduated sequence end to end leaves an active price with three tiers and `price.created` and `price.updated` events.
  - (i) An invalid tier table (last `up_to` not null) leaves one archived price and no active one.
  - (j) `archivePrice` sets `archived_at`, and a second archive rejects `invalid_input`.

  Commit `feat(studio): write catalog prices with a safe tier sequence`.

### Task C4: Price and meter routes

**Files:** `index.ts`; Test: extend `tests/domain-routes-catalog.test.ts`.

Routes: `GET /prices` (`prices.list`), `GET /prices/:id` (`prices.get`), `POST /prices` (`prices.create`, 201 for both result variants), `PUT /prices/:id` (`prices.update`), `POST /prices/:id/archive` (`prices.archive`), `GET /meters` (`meters.list`). Tests per B4. Commit `feat(studio): route catalog price and meter reads and writes`.

### Task C5: UI lib — prices client, queries, search

**Files:** `lib/domain-client.ts`, `lib/queries.ts`, create `routes/prices/search.ts`, `routes/customers/errors.tsx` (`backToList` only); Test: `ui/tests/prices-page.test.ts`.

**Produces:** client methods `listPrices`, `getPrice`, `createPrice` (answers the result union), `updatePrice`, `archivePrice`, `listMeters`; hooks `usePriceList`, `usePrice`, `useMeterList`, `useCreatePrice`, `useUpdatePrice`, `useArchivePrice`; `pricesSearchSchema` (`product`, `status`, `type`, `model`, pager), `initialPricesSearch`, `priceQueryFromSearch`. Tests per B5, plus: a 201 with a `partial` body parses to the partial variant. Commit `feat(studio): prices client, queries and url state`.

### Task C6: Price form logic

**Files:** create `routes/prices/price-form.ts`; Test: `ui/tests/price-form.test.ts`.

**Produces:**

- `PRICING_MODELS` — the ordered Stripe-named list `[{ model: "FLAT", label: "Standard", description: "Charge the same amount for each unit or purchase." }, { model: "PER_UNIT", label: "Per unit", … }, { model: "PACKAGE", label: "Package", description: "Charge per group of units, like KES 500 for every 10." }, { model: "TIERED", label: "Graduated", description: "Each tier prices only the units that fall inside it." }, { model: "VOLUME", label: "Volume", description: "The tier the total lands in prices every unit." }]`.
- `PriceFormValues = { billing: "ONE_TIME" | "RECURRING" | "METERED"; model; amount: string; interval; intervalCount: string; trialDays: string; aggregation; packageSize: string; rounding; meterId: string | null; tiers: Array<{ upTo: string; unitAmount: string; flatAmount: string }>; active: boolean; makeDefault: boolean; metadata: MetadataRow[] }`.
- `emptyPriceForm()`, `duplicatePriceForm(detail: PriceDetail): PriceFormValues`, `visibleFields(values): ReadonlySet<PriceField>`, `toMinorUnits(major: string): number | null` (KES has two decimals; `"1,500.50"` → `150050`; more than two decimals is null), `validatePriceCreate(values, productId): { status: "invalid"; errors } | { status: "ready"; input: PriceCreateInput }` (runs `priceCreateInputSchema`), `addTier`, `removeTier`, `tierRangeLabel(tiers, index)` ("1–100", "101–1,000", "1,001 and above").
- Tier invariants the editor keeps: at least one row; the last row's `upTo` is always `""`, rendered "and above" and sent as `null`; each earlier `upTo` must exceed the previous (error `Must be more than <previous>`).

- [ ] Tests: each model's visible field set matches the spec's Ruling 3; money conversion edge cases; tier invariants; a Duplicate of a Graduated price reproduces its tiers and billing; Usage-based without a meter errors `Choose a meter`. Commit `feat(studio): price form logic for every pricing model`.

### Task C7: Price pages and sheets

**Files:** create `routes/prices/list.tsx`, `detail.tsx`, `write.tsx`, `components/meter-picker.tsx`.

**Produces:** `PricesListPage`, `PriceDetailPage`, `PriceCreateSheet({ productId, prefill?: PriceFormValues, onCreated })`, `PriceEditSheet`, `PriceArchiveDialog`, `PartialPriceAlert({ partial })`. `MeterPicker` is a `@senly/ui` Combobox over `useMeterList`; with no meters it renders `No meters yet. Create one through the API, then come back.`

Verbatim copy:

- Edit sheet note: `Amount, billing and model can't change once a price exists. Duplicate this price to create a new one, then archive this one.`
- Archive dialog: `Archived prices can't be used for new purchases or subscriptions. Existing subscriptions on this price keep running.`
- The partial alert is a warning `Alert` carrying the lane message, plus the action that finishes the job ("Activate price" / "Make default").

- [ ] UI tsc + oxlint. Commit `feat(studio): price pages and the price form`.

### Task C8: Product integration

**Files:** `routes/products/detail.tsx`, `routes/products/write.tsx`, `routes/products/write-form.ts`, `ui/tests/product-write-form.test.ts`.

- [ ] **Step 1:** Product detail prices card: rows link to `/prices/<id>`; "Add price" opens `PriceCreateSheet`; per-row Duplicate (opens it with `duplicatePriceForm`) and Archive; `PartialPriceAlert` renders when a create answered partial.
- [ ] **Step 2:** Product create gains the Pricing section (spec Ruling 5). Add `productCreatePlan(values, price?: PriceFormValues): { kind: "single"; input } | { kind: "two-step"; product; price }` to `write-form.ts`: single-call models fold into `default_price_data`; Graduated/Volume return two-step. Tests: both plan kinds; the two-step price carries `makeDefault: true`.
- [ ] **Step 3:** Two-step UI: create the product, then `createPrice`. If the price fails, navigate to the new product with `state: { priceError }` and render `Product created. Its price wasn't: <reason>` with an "Add price" button.
- [ ] **Step 4:** Tests green, UI tsc, commit `feat(studio): add, duplicate and archive prices from a product`.

### Task C9: Router, nav, gate

- [ ] Register `/prices` + `$id`; nav Prices → `to: "/prices"`; `relatedTarget("prices", id)` → the price page; router test updated. Commit `feat(studio): open the prices pages from the nav`.
- [ ] **Browser pass** as B9, plus:
  - Create one price of each of the five models, and one each of the three billing types. For every one, probe the `prices` and `price_tiers` rows server-side.
  - Force a tier failure by editing the request in devtools, or with an overlapping table. Then confirm an archived price exists and no half-configured price is active.
  - Run Duplicate followed by Archive; the product's default moves.
  - Product create with a Graduated first price.
  - Restore the fixture afterwards.
- [ ] Review (opus 5), fixes, As-built block `## As built (prices)`, parent roadmap note. Commit `docs(studio): record catalog prices as built`. Main: push, PR, CI, merge.

---

## PR D — Discounts (`feat/studio-catalog-discounts`)

Wave 1 (D1); Wave 2 (D2, D3, D5, D6); Wave 3 (D4, D7); D8 gate.

### Task D1: Discounts contract

**Produces:**

- `discountIdSchema` (`di_` + uuid).
- `discountTypeSchema = z.enum(["PERCENTAGE","FIXED_AMOUNT"])`.
- `discountDurationSchema = z.enum(["ONCE","FOREVER","REPEATING"])`.
- `discountStateSchema = z.enum(["valid","scheduled","expired","used_up","inactive"])`.
- `discountSummarySchema = { id, code, name: nullable, type, value: int, duration, durationInMonths: nullable int, maxUses: nullable int, timesRedeemed: int, state: discountStateSchema, active, startsAt: nullable, expiresAt: nullable, createdAt }`. Fixed amounts are KES minor units: the discount response has no currency field, and KES is the SDK's only currency.
- `discountFullSchema` extends the summary with `{ description, minimumAmount, maximumDiscountAmount, maxUsesPerCustomer, firstTimeCustomerOnly, appliesToAllProducts, appliesToAllPrices, appliesToAllCustomers, metadata, updatedAt }`.
- `discountTargetsSchema = { products: z.array(productSummarySchema), productCount: int, prices: z.array(priceSummarySchema), priceCount: int, customers: z.array(customerSummarySchema), customerCount: int }`.
- `discountRedemptionSchema = { id, customerId, amount: int, createdAt }` — read the redemption response type in `discount-redemption.schema.ts` for the real field names and use those.
- `discountDetailSchema = { discount: discountFullSchema, targets: discountTargetsSchema, redemptions: z.array(discountRedemptionSchema), events }`.
- `discountListQuerySchema` (+ `code?: z.string().trim().min(1).max(50)`, `active?: boolean`) + encode/decode.
- Input schemas from the SDK; `discountDeletedSchema`.
- Code `unknown_discount`; ops `discounts.list|get|create|update|delete`.

`state` precedence, computed in the lane: `inactive` if `!active`, else `used_up` if `maxUses !== null && timesRedeemed >= maxUses`, else `scheduled` if `startsAt > now`, else `expired` if `expiresAt <= now`, else `valid`. Tests pin every branch of that order. Commit `feat(studio): contract for catalog discounts`.

### Task D2: Discount reads

**Produces:** `readDiscounts(ctx, query, now)`, `readDiscountDetail(ctx, id, now)`, `toDiscountSummary(row, now)`. Adapter additions: `listDiscounts`, `findDiscountById`, `findDiscountProductIds`, `findDiscountPriceIds`, `findDiscountCustomerIds`, `findProductsByIds`, `findPricesByIds`, `findCustomersByIds`, `listDiscountRedemptions`.

Targets resolve each id list capped at 25 (count = full list length) through the `*ByIds` finders. Redemptions: `listDiscountRedemptions(DETAIL_RELATED_LIMIT, undefined, undefined, { discount_id })`. Events: `object_type: "discount"`. The lane's existing `now?` injection feeds `state`.

- [ ] Tests: the seeded six discounts produce states valid, valid, valid, expired, used_up; `RETIRED` is absent from the list and its detail rejects `unknown_discount`; `WORKSHOP10`'s targets list exactly two products; the code filter is case-insensitive (the SDK normalises). Commit `feat(studio): read catalog discounts`.

### Task D3: Discount writes

**Produces:** `DomainWriteCallables.discounts: { create; update; delete }`; `createDiscount`, `updateDiscount`, `deleteDiscount`. Note: the discounts update route is **POST** `/discounts/:id` on the SDK side; the callable hides the verb, so call `api.discounts.update({ params: { id }, body })` like the others.

- [ ] Tests: a duplicate code rejects `invalid_input` with the API's `DISCOUNT_CODE_TAKEN` sentence; a missing product id in `product_ids` rejects `invalid_input` (the create 404 re-code); update sends only the four allowed fields; delete re-codes 404 to `unknown_discount`; the Docker path writes `discount.created` and the `discount_products` rows. Commit `feat(studio): write catalog discounts through the sdk`.

### Task D4: Discount routes

`GET /discounts`, `GET /discounts/:id`, `POST /discounts` (201), `PUT /discounts/:id` (Studio's route stays PUT like its siblings; the lane translates), `DELETE /discounts/:id`. Tests per B4. Commit `feat(studio): route catalog discount reads and writes`.

### Task D5: UI lib — discounts client, queries, search

Per B5: client methods, hooks, `discountsSearchSchema` (`code`, `active`, pager), `initialDiscountsSearch`, `discountQueryFromSearch`. Commit `feat(studio): discounts client, queries and url state`.

### Task D6: Discount form logic and pickers

**Files:** create `routes/discounts/write-form.ts`, `components/catalog-pickers.tsx`; Test: `ui/tests/discount-write-form.test.ts`.

**Produces:**

- `DiscountFormValues`, `emptyDiscountForm()`.
- `validateDiscountCreate(values): invalid | ready`. Its rules:
  - Percentage values are 1–100.
  - Fixed amounts go through `toMinorUnits`.
  - `durationInMonths` is required for REPEATING.
  - `startsAt < expiresAt`.
  - When "applies to all products" is off and no products are chosen, the error is `Choose at least one product, or apply to all products`. The same rule applies to prices and customers.
- `discountUpdatePatch`.
- `discountValueLabel(summary)` gives `"20%"` or the formatted amount.
- `durationLabel(summary)` gives `"Once"`, `"Forever"` or `"3 months"`.
- Pickers built on `@senly/ui` Combobox, multi-select, and debounced by 250 ms:
  - `ProductPicker` searches with `useProductList({ search })`.
  - `PricePicker` is two-step: pick a product, then check its prices through `usePriceList({ product, status: "active" })`.
  - `CustomerPicker` uses the existing customer search.
  - Chosen items render as removable chips.
  - Each picker announces its result count through a polite live region.

- [ ] Tests cover every validation rule and label. Commit `feat(studio): discount form logic and catalog pickers`.

### Task D7: Discount pages

**Files:** create `routes/discounts/list.tsx`, `detail.tsx`, `write.tsx`.

Copy:

- The create note above the submit button: `Code, type, value, duration and who it applies to can't change after the discount is created.`
- The delete dialog asks for the code.

Commit `feat(studio): discount pages`.

### Task D8: Router, nav, gate

- [ ] Register `/discounts` + `$id`; nav Discounts → `to: "/discounts"`; router test updated; no `phase: 4` item remains (assert it). Commit `feat(studio): open the discounts pages from the nav`.
- [ ] **Browser pass** as B9, plus:
  - Create a scoped discount with the product, price and customer pickers, checked by keyboard only.
  - Confirm the state badges for all five seeded states.
  - Probe server-side that the junction rows were written.
  - Restore the fixture afterwards.
- [ ] Review (opus 5) and fixes.
- [ ] Spec: flip Status to `Implemented`, add `## As built (discounts)`. Parent spec: roadmap row 4 recorded as shipped, and the nav note updated (Phase 4 items live). Commit `docs(studio): record the catalog phase as built`.
- [ ] Main: push, PR, CI, merge.

---

## Self-review notes

- **Spec coverage:**
  - Ruling 1 → B7, C8. Ruling 2 → C7, C8. Ruling 3 → C6. Ruling 4 → C3. Ruling 5 → C8. Ruling 6 → B3, B7. Ruling 7 → B2, C2. Ruling 8 → D6. Ruling 9 → B2 (search), C2 (meters), D6. Ruling 10 → A1.
  - The wire contract → B1, C1, D1. Error handling → B1/C1/D1 copy entries, C7 partial alert. Testing strategy → every task's Step 1 plus the B9/C9/D8 gates. Delivery → the four PR sections.
- **Interface names cross-checked:**
  - `toPriceSummary` (B2) is reused in C2 and C3.
  - `recodeNotFound` (B3) is reused in C3 and D3.
  - `formatPriceAmount` and `formatBilling` (B7) are reused in C7 and D7.
  - `toMinorUnits` (C6) is reused in D6.
  - `productSummarySchema` and `priceSummarySchema` (B1) are reused in C1 and D1.
  - `initialProductsSearch` is created in B5 and consumed by B1's `backToList` marker, which B5 removes.
- **Known assumptions to confirm in the first task that touches them:**
  - The tiers callable's params key (`price_id`) — C3.
  - Whether `times_redeemed` is a column or a count — A1.
  - The redemption response field names — D1.
  - Whether `pathMatches` already supports a trailing action segment — B4.

  Each is phrased as "read X, then use what it says", not as a guess.
