# Studio fuller tables and UI polish — Design

**Status:** Approved (2026-10-01)
**Branch:** `feat/studio-fuller-tables`
**Governing rules:** Laws of UX (lawsofux.com) and `.omp/rules/interface-craft.md` (cited below as §N).

## Goals

1. Show more of each list per screen: at least 18 rows visible at 1440×900, up from 15.
2. Give every domain list the columns a reader actually scans: names instead of ids, M-Pesa identifiers, per-row summaries. Drop columns that hold booleans or repeat another cell.
3. Build all 13 domain lists, plus a new paged Deliveries list, from one column model. Alignment, skeletons, empty states, paging, priority hiding and the sticky identity column then behave the same on every list.
4. Fix the polish defects the six audits measured on detail pages, the database explorer, the live tail, the shell and the copy.

## Baseline (measured 2026-10-01, fixture data, `localhost:4400`)

| What                                                     | Measured                                                                                                                                                                                                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain list row height                                   | 44px on all 13 lists. `domain.css:246-251` overrides `@senly/ui`'s 2.5rem (`packages/ui/src/components/table.css:62-64`).                                                                                   |
| Header row                                               | 40px (`table.css:51`)                                                                                                                                                                                       |
| Table viewport at 1440×900                               | 717–719px (events 599–601px, usage events 675–677px)                                                                                                                                                        |
| Rows visible at 1440×900                                 | 15 (customers, invoices, transactions, payment intents); 12 (events); 14 (usage events)                                                                                                                     |
| Default page size                                        | 25, options 25/50/100 (`packages/studio/src/lanes/domain/contract.ts:31,44`)                                                                                                                                |
| Lane latency, fixture                                    | transactions@50 20ms, events@50 14ms, PI@50 60ms, usage-events@50 370ms; PI 10/13/169ms and checkout 11/306/24ms at 25/50/100                                                                               |
| Hidden table width at 1024 (`scrollWidth − clientWidth`) | customers 79, invoices 48, transactions 125, events 93, checkout 72, prices 118, discounts 27, usage events 146, endpoints 24px                                                                             |
| Hidden table width at 768                                | customers 335, invoices 304, transactions 381, events 349, checkout 328px (40–45% of each table)                                                                                                            |
| Table container width                                    | 1142px at 1440, 726px at 1024, 470px at 768 (rail docked)                                                                                                                                                   |
| Short lists                                              | `/meters` (3 rows) has a 719px container: about 547px of empty card. Cause: `.domain-rows { flex: 1 }` (`domain.css:205`) and `.domain-rows .senly-table__container { flex: 1 }` (`domain.css:232`).        |
| Toolbar wrap                                             | Customers at 768 and invoices at 1024 wrap to 3 rows (centres y 81/119/157); "Create …" sits alone on row 3. Each extra row costs 38px.                                                                     |
| Badge contrast                                           | positive 5.16 light / 7.84 dark; negative 5.16 / 6.16; neutral 16.29 / 14.84 (neutral is louder than positive); muted text 6.26 / 6.87; warning (log badge) 5.22 / 7.79                                     |
| Row focus                                                | `J` focuses a 94×16px link; the 1142×44px row background stays transparent                                                                                                                                  |
| Row hover                                                | `table.css:33-35` applies hover without `@media (hover: hover)`                                                                                                                                             |
| Timestamps                                               | 12 lists show date only. Events page 1 shows 7 distinct Created values for 25 rows. The `title` is raw UTC ISO and can name a different day than the cell.                                                  |
| Live tail                                                | Events live Card is 104px plus a 14px gap (`events/list.tsx:322-367`); `LiveControl` is 28px (`live-control.tsx:34`, `size="sm"`) against 32px controls everywhere else                                     |
| Deliveries                                               | No list. The Queue (`webhooks/queue.tsx`) fetches 100 rows and keeps the last 24h, so on the fixture it always shows 0 of 50 deliveries                                                                     |
| Explorer grid                                            | Every column 180px (`data-grid.tsx:73`). Fully visible columns of 12 on `customers`: 5 at 1440, 2 at 1024 (grid 504px), 2 at 768. 37 JSON cells are tab stops; leaving the grid takes about 60 Tab presses. |
| Explorer collapse                                        | Rail (`root-layout.tsx:485`) and table list (`database/layout.tsx:188`) reset on reload. `COMPACT_SHELL_WIDTH = 640` (`database/layout.tsx:64`); at 1024 the shell is 728px.                                |
| Console                                                  | Result columns carry `dataType: null` (`console/results.tsx:375`, `console/results-view.ts:85`), so `created_at` shows raw `2025-12-25T00:00:00.000Z`                                                       |

## Laws applied

| Law                              | Decision it drives                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Miller's Law                     | 36px compact rows (18+ rows per view); one time format per list                                          |
| Doherty Threshold                | Summary aggregates under 400ms; page size 50 measured under 400ms; skeletons shaped like the loaded rows |
| Fitts's Law                      | Page size 50 (fewer pager trips); Create stays on the title row; row focus highlights the whole row      |
| Hick's Law / Choice Overload     | No column-visibility menu; filters wrap beneath a fixed title row                                        |
| Jakob's Law                      | Stripe-like column sets (names, amounts, "Jan 4, 5:02 PM"); Deliveries list; a real Not Found page       |
| Pareto Principle                 | Drop boolean and duplicate columns; priority hiding keeps the 80% columns at narrow widths               |
| Serial Position Effect           | Identity first and sticky; Created last; Status second                                                   |
| Von Restorff Effect              | Warning tone for states needing attention; neutral badges quieter than live ones; Canceled is neutral    |
| Law of Similarity                | One column model, one status system, one empty-state template, one pager                                 |
| Law of Proximity / Common Region | Short lists hug their content; pager sits under the last row                                             |
| Aesthetic-Usability Effect       | Density matches Stripe and Linear (36–40px)                                                              |
| Tesler's Law                     | The lane computes summaries once, so the reader doesn't open each record                                 |
| Postel's Law                     | `pageSizeField` heals any hand-edited `limit` to the default                                             |
| Cognitive Load                   | Events live Card becomes one toolbar control and a one-line banner                                       |

## 1. Foundation

### 1.1 Row density

- `@senly/ui` `Table` gets a `density` prop: `"default"` (40px cells, 40px header, as today) and `"compact"` (36px cells with no block padding, 32px header). It renders as `data-density` on the `<table>`.
- Every domain list table (`.domain-rows__table`) and every related table on detail pages (`components/related-cards.tsx`, the delivery tables) uses `compact`.
- Delete the 44px override at `domain.css:246-251` and keep only `font-variant-numeric: tabular-nums` on `.domain-rows__row td`.
- The database explorer's data grid stays at 32px rows (`data-grid.tsx:70`, `data-grid.css:54`).
- Expected: (719 − 32 − 2) / 36 = 19 rows at 1440×900.

### 1.2 Page size

- `DOMAIN_LIST_LIMIT_DEFAULT` and `CUSTOMERS_LIMIT_DEFAULT` change from 25 to 50 (`contract.ts:31,44`). Maximum stays 100.
- One `PAGE_SIZES = [25, 50, 100] as const`, `PageSize`, `isPageSize` and `pageSizeField` live in `packages/studio/ui/src/lib/cursor-pager.ts`. The 13 copies in `routes/*/search.ts` are deleted.
- `pageSizeField = z.coerce.number().refine(isPageSize).catch(DOMAIN_LIST_LIMIT_DEFAULT)`. Every list heals `?limit=10` the same way: 50 rows, and the size control reads "50 per page".
- The endpoint detail's deliveries card keeps its own 25 (`DELIVERIES_LIMIT`, `webhooks/search.ts:84`). The explorer keeps `[25, 50, 100, 200]` (`database/search.ts:23`); it is a separate surface.

### 1.3 Short lists hug their content

`.domain-rows { flex: 0 1 auto }` and `.domain-rows .senly-table__container { flex: 0 1 auto }`. A short list ends at its last row, and the pager sits under it. A long list still caps at the available height, scrolls inside the container and keeps the sticky header.

### 1.4 Column model

New files in `packages/studio/ui/src/components/`:

```ts
type ColumnKind =
	"id" | "text" | "money" | "count" | "status" | "date" | "datetime";
type ColumnPriority = 1 | 2 | 3;
type DomainColumn<T> = {
	id: string;
	header: string;
	kind: ColumnKind;
	priority: ColumnPriority;
	cell: (row: T) => ReactNode;
	title?: (row: T) => string | undefined;
	/** Role classes for this column's cells, e.g. "domain-cell--muted". */
	className?: string;
};
```

`<DomainListTable>` takes `label`, `columns`, `rows`, `pending`, `fetching`, `limit`, `rowsRef` and `empty`, and derives:

- **Alignment:** `money` and `count` align right in both `th` and `td` (`domain-cell--amount`, which also sets `tabular-nums`). Every other kind aligns left. Pages never compare header strings again (today `payment-intents/list.tsx:197`, `transactions/list.tsx:236`, `events/list.tsx:396` do).
- **Kind classes:** `id` → `domain-cell--mono` (mono, 12px); `date`/`datetime` → `domain-cell--time` (nowrap, muted).
- **Skeleton:** `min(limit, 18)` rows, one bar per column, with the bar's width set by `kind`: id 96px, text 128px, money 72px (end-aligned), count 32px (end-aligned), status 64×20px, date 72px, datetime 104px.
- **Empty row:** one cell with `colSpan = columns.length` holding the `empty` node.
- **Row click:** a click anywhere in a row that is not on a link, button or input clicks the row's `.domain-rows__link`. That link is the record's real `<Link>`, so state, Cmd/Ctrl-click and middle-click keep working. A row without a `.domain-rows__link` is not clickable and gets no pointer cursor.
- **Priority:** `data-priority` on every `th` and `td`.
- **Sticky identity:** the first column is `position: sticky; left: 0` with the card background (the `stickyFirstColumn` Table prop, §1.8).
- **Busy:** `data-busy` and `aria-busy` on the `.domain-rows` wrapper; the table has `aria-label={label}`.

The primary link (`.domain-rows__link`) always sits in a priority-1 column. Otherwise J/K (`use-list-hotkeys.ts:8`, which steps `.domain-rows__link`) and row click break at narrow widths.

`<DomainPager>` replaces the 14 copies of the pager JSX. It renders nothing while the first page is pending or when the page holds 0 rows. Otherwise it shows the range from `showingLabel`, a size Select (`{noun} per page`) with `PAGE_SIZES`, and Previous/Next.

No TanStack table, no sorting (the lane pages newest-first by uuidv7 id, `contract.ts:319`), no column-visibility menu.

### 1.5 Priority hiding

The container query lives on the existing `container-type: inline-size` of `.domain-rows .senly-table__container` (`domain.css:235`):

- `@container (width < 56rem)` hides `[data-priority="3"]`.
- `@container (width < 40rem)` hides `[data-priority="2"]`.

At 1440 (1142px) every column shows. At 1024 (726px) priority 3 is hidden. At 768 (470px) only priority 1 shows.

### 1.6 Time format

In `lib/domain-format.ts`:

- `formatListTime(iso, now = new Date())`:
  - `"Jan 4, 5:02 PM"` when the year equals `now`'s;
  - `"Jan 4, 2025"` otherwise;
  - `"—"` for null;
  - the raw string when it can't be parsed.
- `formatListDate(iso, now)`: `"Jan 4"` in the current year, `"Jan 4, 2025"` otherwise. Used for date-only cells such as Due, Renews and Expires.
- `listTimeTitle(iso)`: the full local date-time with its zone, then `·`, then the ISO string. Example: `"Jan 4, 2026, 5:02:30 PM GMT+3 · 2026-01-05T01:02:30.000Z"`.
- `formatRelativeTime(iso, now)`: `"in 3 days"`, `"2 hours ago"` (`Intl.RelativeTimeFormat("en-US", { numeric: "auto" })`, using the largest whole unit of seconds, minutes, hours, days, months or years).
- `formatDuration(ms)`: `"139 ms"` below 1,000; otherwise `"30.0 s"`; `"—"` for null.

`<TimeCell iso format? prefix?>` renders `<time dateTime={iso} title={listTimeTitle(iso)}>`, with an optional prefix ("Renews", "Due", "Paid", "Retry"). Every list's Created and timestamp column uses it, as do the related tables.

### 1.7 Status system

- `StatusTone = "positive" | "negative" | "warning" | "neutral"`. Tones by status:

  | Tone     | Statuses                                                                                                                                  |
  | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
  | positive | SUCCEEDED, COMPLETED, COMPLETE, ACTIVE, PAID, TRIALING                                                                                    |
  | negative | FAILED, UNPAID, UNCOLLECTIBLE                                                                                                             |
  | warning  | REQUIRES_ACTION, PAST_DUE, INCOMPLETE, RETRYING                                                                                           |
  | neutral  | everything else, including CANCELED (was negative), PENDING, PROCESSING, OPEN, DRAFT, VOID, REVERSED, EXPIRED, INCOMPLETE_EXPIRED, PAUSED |

- An OPEN invoice whose `dueDate` has passed shows **"Past due"** in the warning tone. The label changes as well as the colour, because colour must never be the only signal (§5).
- Checkout "Past expiry" is a second badge in the warning tone.
- `.domain-status[data-tone="warning"]` reads `--senly-color-warning`, `--senly-color-warning-subtle` and `--senly-color-warning-subtle-foreground` (light `#fff4de` / `#955816`, dark `#3d290e` / `#f3b94c`).
- `.domain-status[data-tone="neutral"]` sets `color: var(--senly-color-muted-foreground)`. This fixes the inversion where "Archived" and "Inactive" (16.29:1) out-shout "Active" (5.16:1).
- The tone layer stays `.domain-status[data-tone]` in `domain.css`, which §1 sanctions. No Badge variants are added to `@senly/ui`: its `destructive`/`success`/`warning` variants are fills, and a subtle family would be a second design axis with one consumer.
- New labels in `lib/domain-labels.ts`:
  - Transaction status: Pending, Completed, Failed, Reversed.
  - Transaction type: Payment, Refund.
  - Provider: `DARAJA` → "M-Pesa (Daraja)"; an unknown provider falls back to sentence case.
  - Delivery status: Pending, Sending (PROCESSING), Succeeded, Failed, Retrying.
  - Delivery trigger: Automatic (SYSTEM), Manual, Retry.
- `<StatusBadge tone>` wraps `Badge variant="secondary" className="domain-status" data-tone`. `<StatusCell note?>` wraps one or more badges and puts a muted note beside them, e.g. "Cancels Jan 24".

### 1.8 Row focus, hover and sticky columns (`@senly/ui` table.css)

- `.senly-table__row:has(:focus-visible)` gets `--senly-color-muted` as its background, so `J`/`K` highlight the whole row.
- Row hover moves inside `@media (hover: hover)`.
- `stickyFirstColumn` and `stickyLastColumn` Table props:
  - render `data-sticky-first` / `data-sticky-last`;
  - pin the first/last `th`/`td` (not a `colspan` cell) with `position: sticky`, the card background, and the hover/focus background mirrored onto the pinned cell.
- The product detail's price row actions use `stickyLastColumn`, so Archive no longer clips at 1024 (today the button sits at x 1008–1036 in a container ending at x 983).

### 1.9 Filtered-empty copy

`emptyFilterCopy(plural, filters)` in `lib/empty-filter-copy.ts`:

- `filters` is a list of `{ kind: "term" | "value", label, value }`. `value` is already the display label or the customer name, never a raw enum or id.
- No filters returns `null`, and the page shows its own "No … yet".
- **Title:** with a term filter, `No {plural} match “{term}”` (curly quotes, the first term). Otherwise `No {plural} match these filters`.
- **Body:** `Filtered by {list}.`, joined with `Intl.ListFormat("en-US", { type: "conjunction" })`. Each item is `{label} “{value}”` for a term, or `{label} {value}` for a value. Example: `Filtered by status Past due and customer Ruth Achieng.`
- **Action:** always "Clear filters" (§8).

### 1.10 Toolbar layout

The list head becomes three areas: `.domain-list__heading` (h1 plus count badge or tabs), `.domain-list__tools` (filters, search, refresh) and `.domain-list__primary` (the one Create action).

- On a `.domain-list` container 40rem or wider: a grid of `auto minmax(0, 1fr) auto` with `align-items: start`. Tools wrap inside the middle column; heading and Create stay on line 1.
- Below 40rem: `heading primary` on row 1, and `tools` spanning row 2 and below.
- The new grid applies only to heads that contain a `.domain-list__heading` child, so unmigrated pages keep today's layout until they migrate.

## 2. Lane changes (`packages/studio/src/lanes/domain/`)

Rules:

- Summary reads are batched: never one query per row. Each reads only the page's ids.
- They follow `readCustomerNames` (`read.ts:2589-2603`) and `readProductNames` (`read.ts:2821-2845`).
- Every aggregate is measured under 400ms on the fixture, at limit 100.

### 2.1 Defaults and enum order

- `CUSTOMERS_LIMIT_DEFAULT = 50`, `DOMAIN_LIST_LIMIT_DEFAULT = 50`.
- Move `invoiceStatusSchema` (now `contract.ts:1782`) and `subscriptionStatusSchema` (now `contract.ts:1990`) up into the enum block at `contract.ts:231-272`. The customer schemas below need them, and a `const` referenced before its declaration throws at import.
- `customerSubscriptionSchema.status` becomes `subscriptionStatusSchema`, and `customerInvoiceSchema.status` becomes `invoiceStatusSchema`. The customer detail can then use `SubscriptionStatusBadge` and `InvoiceStatusBadge`.

### 2.2 New fields

| Schema                                                                                                                 | New field             | Type                                                                              | Source                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `paymentIntentSummarySchema`                                                                                           | `phoneNumber`         | `string \| null`                                                                  | `phone_number` (remove it from `paymentIntentFullSchema`'s extension, which now inherits it)                                                |
|                                                                                                                        | `receiptNumber`       | `string \| null`                                                                  | `provider_metadata.provider_receipt_number` when it is a non-empty string (written at `packages/senly/src/queue/workers/worker.ts:651-656`) |
|                                                                                                                        | `failureMessage`      | `string \| null`                                                                  | `last_error.message` when it is a non-empty string                                                                                          |
|                                                                                                                        | `customerName`        | `string \| null`                                                                  | one `readCustomerNames` batch per page                                                                                                      |
| `transactionSummarySchema`                                                                                             | `providerReference`   | `string`                                                                          | `provider_reference` (for C2B, the M-Pesa TransID; `daraja-c2b.ts:479`)                                                                     |
|                                                                                                                        | `customerName`        | `string \| null`                                                                  | one `readCustomerNames` batch per page                                                                                                      |
| `invoiceSummarySchema`                                                                                                 | `paidAt`              | `string \| null`                                                                  | `paid_at` (unix seconds to ISO)                                                                                                             |
| `customerListRowSchema` (new, extends `customerSummarySchema`; `customerListSchema.data` uses it)                      | `subscription`        | `{ id: string; status: SubscriptionStatus; productName: string \| null } \| null` | newest subscription per customer (§2.3)                                                                                                     |
|                                                                                                                        | `totalPaid`           | `{ amount: number; currency: string }`                                            | sum of COMPLETED PAYMENT transactions (§2.3); currency is `"KES"` (`TRANSACTION_CURRENCY`, `read.ts:923`)                                   |
| `productListRowSchema` (new, extends `productSummarySchema`; `productListSchema.data` uses it)                         | `priceCount`          | `number`                                                                          | active prices per product (§2.3)                                                                                                            |
| `webhookEndpointListRowSchema` (new, extends `webhookEndpointSummarySchema`; `webhookEndpointListSchema.data` uses it) | `enabledEventCount`   | `number`                                                                          | `enabled_events.length`; `0` means every event (`webhooks/detail.tsx:161`)                                                                  |
|                                                                                                                        | `failedDeliveries24h` | `number`                                                                          | FAILED deliveries per endpoint created in the last 24h (§2.3)                                                                               |
| `deliveryListQuerySchema`                                                                                              | `createdAfter`        | ISO datetime, optional                                                            | query string `created_after` (§2.4)                                                                                                         |

The detail schemas keep the plain summaries. The list rows are separate schemas, as `priceListRowSchema` already is (`contract.ts:1377`).

### 2.3 Aggregate reads

`DomainContext.adapter` (`read.ts:654-685`) gains these typed members. The booted context's real adapter already has them (`packages/senly/src/db/hooks/index.ts:99-157`).

- `countBy({ model, groupBy, where })`
- `findMany` overloads for `transactions`, `subscriptions` and `subscription_items`

Where values are bare uuids; results are mapped back to public ids (`cus_`, `prod_`, `we_`).

- **`readCustomerSnapshots(ctx, customerIds)`**:
  - Paid: `findMany({ model: "transactions", where: [customer_id in ids, status = COMPLETED, type = PAYMENT] })`, summed per customer in the lane. The adapter has a grouped COUNT but no grouped SUM, so this is one batched read, not a SQL `SUM`.
  - In parallel, the subscription chain:
    1. `findMany({ model: "subscriptions", where: [customer_id in ids], sortBy: created_at desc })`, keeping the first row per customer;
    2. `findMany({ model: "subscription_items", where: [subscription_id in latest ids] })`, keeping the oldest item per subscription (the same rule as `itemsInOrder`, `read.ts:2729`);
    3. `findMany({ model: "prices", where: [id in price ids] })`;
    4. `readProductNames`, which names soft-deleted products too.
  - Both `readCustomers` branches (listed and searched) attach the snapshots.
- **`readPriceCounts(ctx, productIds)`**: `countBy({ model: "prices", groupBy: "product_id", where: [product_id in ids, active = true] })`. Archiving sets `active = false` (`internal-adapter.ts:2727-2731`).
- **`readFailedDeliveryCounts(ctx, endpointIds, since)`**: `countBy({ model: "webhook_deliveries", groupBy: "endpoint_id", where: [endpoint_id in ids, status = FAILED, created_at >= since] })`. `readWebhookEndpoints` takes `now: Date` (as `readDiscounts` and `readCheckoutSessions` already do); `since = now − 24h`.

### 2.4 Deliveries window

`readWebhookDeliveries` honours `createdAfter`. Ids are uuidv7, so id order is creation order (`packages/senly/src/db/adapters/internal/pagination.ts:3`).

- **Forward pages** (no `endingBefore`): fetch `limit + 1` rows from the SDK and keep those created at or after `createdAfter`.
  - More than `limit` kept: return the first `limit`, with `hasMore = true`.
  - Otherwise: return the kept rows, with `hasMore = false`.
- **Backward pages** (`endingBefore`): fetch `limit`, filter, and keep the SDK's `hasMore`.

### 2.5 Fixture (`apps/studio-fixture/src/seed.ts`)

Payment intents' `provider_metadata` takes the worker's real shape (`worker.ts:400-406`, `:651-656`), replacing the invented `stkPush` object (`seed.ts:1251-1259`):

- **REQUIRES_CONFIRMATION:** `null`.
- **Every other status:**

  ```
  { merchant_request_id: "29115-34620561-<i>", checkout_request_id: "ws_CO_<2_600_000 + i*811>" }
  ```

- **SUCCEEDED** also carries `MerchantRequestID`, `CheckoutRequestID`, `ResultCode: 0`, `ResultDesc: "The service request is processed successfully."` and `provider_receipt_number: receiptFor(i)`.
- **FAILED** also carries `ResultCode: 1` and `ResultDesc: "The balance is insufficient for the transaction."`.
- `provider_transaction_id` equals `checkout_request_id` for every intent that has one.
- `receiptFor(i)` is shared with the transaction seed, so a succeeded intent's receipt equals its transaction's `providerMetadata.receiptNumber`.

## 3. Per-table column specs

Shared conventions:

- **Kind and alignment:** Kind sets alignment (§1.4); a column of kind `money` or `count` aligns right.
- **Priority:** "P" is the priority; P1 columns always show.
- **Links:** "Primary link" is the `.domain-rows__link` `<Link>` to the record, with `state={{ from: "list" }}`. Secondary links use `.domain-row-link`.
- **Customer cell:** `<CustomerCell id name>` links to `/customers/$id`. It shows the name, or the `shortId` in mono when the name is null, with `title` = "name · id". A null id shows a muted "—".
- **Fallback:** if, at 1024, the P1+P2 columns overflow the container (`scrollWidth > clientWidth`), demote P2 columns to P3 in the listed fallback order until they fit. Record the demotion in the commit.

### 3.1 Payment intents (`routes/payment-intents/list.tsx`)

| #   | id            | Header         | Kind     | P   | Source                       | Cell                                                                                          |
| --- | ------------- | -------------- | -------- | --- | ---------------------------- | --------------------------------------------------------------------------------------------- |
| 1   | `id`          | Payment intent | id       | 1   | `id`                         | Primary link, `shortId`, `translate="no"`, title full id                                      |
| 2   | `status`      | Status         | status   | 1   | `status`, `failureMessage`   | `PAYMENT_INTENT_STATUS_LABELS`, `statusTone`; on FAILED the badge `title` is `failureMessage` |
| 3   | `customer`    | Customer       | text     | 2   | `customerId`, `customerName` | `CustomerCell`                                                                                |
| 4   | `phone`       | Phone          | text     | 3   | `phoneNumber`                | raw, nowrap, `translate="no"`                                                                 |
| 5   | `description` | Description    | text     | 3   | `description`                | `.domain-cell__clip`, title                                                                   |
| 6   | `receipt`     | M-Pesa receipt | id       | 3   | `receiptNumber`              | mono, `translate="no"`, "—" when null                                                         |
| 7   | `amount`      | Amount         | money    | 1   | `amount`, `currency`         | `formatMoney`                                                                                 |
| 8   | `created`     | Created        | datetime | 1   | `createdAt`                  | `TimeCell`                                                                                    |

Removed: Provider (60/60 rows read "DARAJA"; it stays on the detail as "M-Pesa (Daraja)"). Fallback: customer.

### 3.2 Transactions (`routes/transactions/list.tsx`)

| #   | id              | Header         | Kind     | P   | Source                       | Cell                                                                                             |
| --- | --------------- | -------------- | -------- | --- | ---------------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | `id`            | Transaction    | id       | 1   | `id`                         | Primary link, `shortId`                                                                          |
| 2   | `status`        | Status         | status   | 1   | `status`                     | `TRANSACTION_STATUS_LABELS`, `statusTone`                                                        |
| 3   | `type`          | Type           | text     | 2   | `type`                       | `TRANSACTION_TYPE_LABELS`, plain text                                                            |
| 4   | `customer`      | Customer       | text     | 2   | `customerId`, `customerName` | `CustomerCell`                                                                                   |
| 5   | `reference`     | Reference      | id       | 3   | `providerReference`          | mono; title "M-Pesa receipt {ref}" when provider is DARAJA, otherwise "Provider reference {ref}" |
| 6   | `paymentIntent` | Payment intent | id       | 3   | `paymentIntentId`            | `.domain-row-link`, `shortId`                                                                    |
| 7   | `amount`        | Amount         | money    | 1   | `amount`, `type`             | REFUND as `−KES 5,312.50` (U+2212)                                                               |
| 8   | `created`       | Created        | datetime | 1   | `createdAt`                  | `TimeCell`                                                                                       |

Removed: Provider. Fallback: type, then customer. The type and status filters show their labels ("Refund", "Pending"), never the raw enum.

### 3.3 Checkout sessions (`routes/checkout-sessions/list.tsx`)

| #   | id              | Header         | Kind     | P   | Source                                        | Cell                                                                                       |
| --- | --------------- | -------------- | -------- | --- | --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | `id`            | Session        | id       | 1   | `id`                                          | Primary link, `shortId`                                                                    |
| 2   | `status`        | Status         | status   | 1   | `status`, `pastExpiry`                        | `CheckoutSessionStatusBadge`, plus a warning `StatusBadge` "Past expiry" when `pastExpiry` |
| 3   | `customer`      | Customer       | text     | 2   | `customerId`, `customerName`, `customerEmail` | `CustomerCell`, title adds the email                                                       |
| 4   | `mode`          | Mode           | text     | 3   | `mode`                                        | `MODE_LABELS`                                                                              |
| 5   | `paymentIntent` | Payment intent | id       | 3   | `paymentIntentId`                             | `.domain-row-link` or "—"                                                                  |
| 6   | `amount`        | Amount         | money    | 1   | `amount`, `currency`                          | `formatSessionAmount`                                                                      |
| 7   | `created`       | Created        | datetime | 3   | `createdAt`                                   | `TimeCell`                                                                                 |
| 8   | `expires`       | Expires        | date     | 2   | `expiresAt`, `status`, `pastExpiry`           | `formatRelativeTime`; the past tense reads "Expired 2 days ago"; title `listTimeTitle`     |

Removed: Items (1 on 10 of 12 rows) and Past expiry (true on 2 of 12; it was 126px wide). Fallback: expires.

### 3.4 Customers (`routes/customers/list.tsx`)

| #   | id             | Header       | Kind     | P   | Source              | Cell                                                                                             |
| --- | -------------- | ------------ | -------- | --- | ------------------- | ------------------------------------------------------------------------------------------------ |
| 1   | `name`         | Name         | text     | 1   | `customerName(row)` | Primary link, weight 500                                                                         |
| 2   | `email`        | Email        | text     | 1   | `email`             | `.domain-cell__clip` (15rem), title                                                              |
| 3   | `subscription` | Subscription | status   | 2   | `subscription`      | `SubscriptionStatusBadge` plus the product name as a muted note (clipped to 8rem); "—" when null |
| 4   | `totalPaid`    | Total paid   | money    | 2   | `totalPaid`         | `formatMoney`; muted "—" when the amount is 0                                                    |
| 5   | `phone`        | Phone        | text     | 3   | `phoneNumber`       | raw, nowrap                                                                                      |
| 6   | `externalId`   | External ID  | id       | 3   | `externalId`        | mono, muted                                                                                      |
| 7   | `created`      | Created      | datetime | 3   | `createdAt`         | `TimeCell`                                                                                       |

Removed: ID (shown on the detail page). Fallback: totalPaid.

### 3.5 Subscriptions (`routes/subscriptions/list.tsx`)

| #   | id           | Header     | Kind     | P   | Source                                                          | Cell                                                                                                                                                 |
| --- | ------------ | ---------- | -------- | --- | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `customer`   | Customer   | text     | 1   | `customerId`, `customerName`                                    | `CustomerCell` in lead style (foreground, 500)                                                                                                       |
| 2   | `status`     | Status     | status   | 1   | `status`, `cancelAtPeriodEnd`, `currentPeriodEnd`, `trialEnd`   | `StatusCell`: the badge, plus the note "Cancels {date}" when cancelling at period end, otherwise "Trial ends {date}" when TRIALING with a `trialEnd` |
| 3   | `product`    | Product    | text     | 1   | `plan.productName`                                              | Primary link; the `shortId` when there is no plan                                                                                                    |
| 4   | `amount`     | Amount     | money    | 1   | `plan`                                                          | "KES 4,500.00 / month", "/ 3 months"; amount only without an interval; "—" without a plan                                                            |
| 5   | `collection` | Collection | text     | 3   | `collectionMethod`                                              | `COLLECTION_METHOD_LABELS`                                                                                                                           |
| 6   | `periodEnd`  | Period end | date     | 2   | `status`, `cancelAtPeriodEnd`, `canceledAt`, `currentPeriodEnd` | "Ended {date}" when CANCELED; "Ends {date}" when cancelling at period end; otherwise "Renews {date}"; "—" when the date is null                      |
| 7   | `created`    | Created    | datetime | 3   | `createdAt`                                                     | `TimeCell`                                                                                                                                           |

Removed: Plan/Price/Billing (merged into Product and Amount) and "Cancels at period end" (200px wide, "—" on 10 of 10 rows). Dates use `formatListDate`. Fallback: periodEnd.

### 3.6 Invoices (`routes/invoices/list.tsx`)

| #   | id          | Header     | Kind     | P   | Source                        | Cell                                                                                                                  |
| --- | ----------- | ---------- | -------- | --- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 1   | `number`    | Number     | id       | 1   | `number`                      | Primary link                                                                                                          |
| 2   | `customer`  | Customer   | text     | 1   | `customerId`, `customerName`  | `CustomerCell`                                                                                                        |
| 3   | `status`    | Status     | status   | 1   | `status`, `dueDate`           | `InvoiceStatusBadge` (OPEN and past due → "Past due", warning)                                                        |
| 4   | `total`     | Amount     | money    | 1   | `total`, `currency`           | `formatMoney`                                                                                                         |
| 5   | `amountDue` | Amount due | money    | 3   | `amountDue`, `status`         | muted "—" when PAID or VOID                                                                                           |
| 6   | `duePaid`   | Due / Paid | date     | 2   | `status`, `paidAt`, `dueDate` | "Paid {date}" when PAID with `paidAt`; "Due {date}" when DRAFT, OPEN or UNCOLLECTIBLE with a `dueDate`; otherwise "—" |
| 7   | `created`   | Created    | datetime | 2   | `createdAt`                   | `TimeCell`                                                                                                            |

Fixes the measured INV-1015 (VOID, "KES 29,580.00" due) and INV-1020 (PAID, still "Due Jan 31"). Fallback: created.

### 3.7 Products (`routes/products/list.tsx`)

| #   | id        | Header  | Kind     | P   | Source                | Cell                                                                                                                         |
| --- | --------- | ------- | -------- | --- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | `name`    | Name    | text     | 1   | `name`, `description` | Primary link, title = description                                                                                            |
| 2   | `status`  | Status  | status   | 1   | `active`              | Active (positive) / Archived (neutral)                                                                                       |
| 3   | `price`   | Price   | money    | 1   | `defaultPrice`        | `formatPriceMoney`: money only; TIERED → "Graduated", VOLUME → "Volume"; "—"                                                 |
| 4   | `billing` | Billing | text     | 2   | `defaultPrice`        | `productBillingLabel`: the model label (not FLAT) and `formatBilling`, joined with " · ", e.g. "Per unit · Every month"; "—" |
| 5   | `type`    | Type    | text     | 3   | `type`                | Service / Good / "—"                                                                                                         |
| 6   | `prices`  | Prices  | count    | 3   | `priceCount`          | number                                                                                                                       |
| 7   | `created` | Created | datetime | 2   | `createdAt`           | `TimeCell`                                                                                                                   |

### 3.8 Prices (`routes/prices/list.tsx`)

| #   | id        | Header  | Kind     | P   | Source                              | Cell                                                                          |
| --- | --------- | ------- | -------- | --- | ----------------------------------- | ----------------------------------------------------------------------------- |
| 1   | `amount`  | Amount  | money    | 1   | price                               | Primary link, `formatPriceMoney`                                              |
| 2   | `product` | Product | text     | 1   | `productId`, `productName`          | `.domain-row-link` to `/products/$id`                                         |
| 3   | `billing` | Billing | text     | 2   | price                               | `formatBilling`                                                               |
| 4   | `model`   | Model   | text     | 3   | `model`                             | `PRICING_MODEL_LABELS`, muted                                                 |
| 5   | `status`  | Status  | status   | 1   | `active`, `archivedAt`, `isDefault` | today's status badge, plus a neutral "Default" `StatusBadge` when `isDefault` |
| 6   | `created` | Created | datetime | 2   | `createdAt`                         | `TimeCell`                                                                    |
| 7   | `id`      | ID      | id       | 3   | `id`                                | `shortId`, muted                                                              |

Removed: Default (89px, "Yes" on 8 of 15 rows). Fixes left-aligned amounts (`prices/list.tsx:424`) and "Tiered … Graduated" on one row (one term, §8).

### 3.9 Discounts (`routes/discounts/list.tsx`)

| #   | id            | Header      | Kind   | P   | Source                           | Cell                                                                                        |
| --- | ------------- | ----------- | ------ | --- | -------------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | `code`        | Code        | id     | 1   | `code`                           | Primary link                                                                                |
| 2   | `value`       | Value       | money  | 1   | `type`, `value`                  | "20%" or `formatMoney(value, "KES")` (today's formatter)                                    |
| 3   | `status`      | Status      | status | 1   | `state`                          | `DiscountStateBadge`                                                                        |
| 4   | `redemptions` | Redemptions | count  | 2   | `timesRedeemed`, `maxUses`       | `redemptionsLabel` ("4 / 100", or "4" uncapped), exported from `discounts/detail.tsx:91-96` |
| 5   | `duration`    | Duration    | text   | 3   | `duration`, `durationInMonths`   | today's duration text, muted                                                                |
| 6   | `expires`     | Expires     | date   | 2   | `state`, `startsAt`, `expiresAt` | "Starts {date}" when `state` is `scheduled`; `formatListDate(expiresAt)`; "Never" when null |
| 7   | `name`        | Name        | text   | 3   | `name`                           | clip, title                                                                                 |

Removed: Used and Limit (merged), Created (on the detail). "State" becomes "Status".

### 3.10 Meters (`routes/meters/list.tsx`)

| #   | id            | Header      | Kind     | P   | Source                               | Cell                                                                                               |
| --- | ------------- | ----------- | -------- | --- | ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| 1   | `name`        | Name        | text     | 1   | `name`                               | Primary link                                                                                       |
| 2   | `eventName`   | Event name  | id       | 1   | `eventName`                          | mono, `translate="no"`                                                                             |
| 3   | `aggregation` | Aggregation | text     | 2   | `aggregation`, `aggregationProperty` | "Count", or "{aggregationLabel} of `{property}`" with the property in mono, e.g. "Sum of quantity" |
| 4   | `status`      | Status      | status   | 1   | `active`                             | `MeterStatusBadge`                                                                                 |
| 5   | `slug`        | Slug        | id       | 3   | `slug`                               | mono, muted                                                                                        |
| 6   | `created`     | Created     | datetime | 2   | `createdAt`                          | `TimeCell`                                                                                         |

Removed: Property (merged; "—" on every COUNT row).

### 3.11 Events (`routes/events/list.tsx`)

| #   | id         | Header          | Kind     | P   | Source                   | Cell                                                                                                                                                                  |
| --- | ---------- | --------------- | -------- | --- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `type`     | Event type      | id       | 1   | `type`                   | Primary link to `/events/$id`, foreground, 500                                                                                                                        |
| 2   | `object`   | Object          | id       | 2   | `objectType`, `objectId` | `objectRoute(type, id)`: the prefixed public id linked to its route, with the object type in the title; an unknown type shows the bare `shortId` muted; "—" when null |
| 3   | `delivery` | Delivery        | status   | 1   | `lastDeliveryStatus`     | `DeliveryStatusBadge`; "—" when null                                                                                                                                  |
| 4   | `failed`   | Failed attempts | count    | 2   | `failedDeliveries`       | a negative `StatusBadge` when above 0, otherwise a muted "0"                                                                                                          |
| 5   | `id`       | ID              | id       | 3   | `id`                     | `shortId`, muted                                                                                                                                                      |
| 6   | `created`  | Created         | datetime | 1   | `createdAt`              | `TimeCell`                                                                                                                                                            |

Removed: Object type (repeats the type's prefix) and Succeeded/Failed (merged). `objectRoute` covers `customer` (cus_), `subscription` (sub_), `invoice` (in_), `product` (prod_), `price` (price_), `discount` (di_), `payment_intent` (pi_), `transaction` (txn_), `checkout_session` (cs_), `webhook_endpoint` (we_) and `meter` (mtr_). Each id is validated with that resource's `*IdSchema` from `contract.ts`; anything else gets no link. It replaces `paymentIntentIdOfObjectRef` (`events/search.ts:65-72`) and extends that settled link fix to every resource.

### 3.12 Usage events (`routes/usage-events/list.tsx`)

| #   | id           | Header     | Kind     | P   | Source                                             | Cell                                                                                                                                                                                         |
| --- | ------------ | ---------- | -------- | --- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `customer`   | Customer   | text     | 1   | `customerId`, `customerName`, `externalCustomerId` | `.domain-rows__link` to `/customers/$id` (name or `shortId`), then `externalCustomerId` as a muted mono `.domain-cell__secondary`; with no `customerId`, the external id as text and no link |
| 2   | `eventName`  | Event name | id       | 2   | `eventName`                                        | mono                                                                                                                                                                                         |
| 3   | `quantity`   | Quantity   | count    | 1   | `properties.quantity`                              | a numeric value (or numeric string) formatted; otherwise "—"                                                                                                                                 |
| 4   | `properties` | Properties | text     | 3   | `properties` minus `quantity`                      | `key=value, …`, clip, title                                                                                                                                                                  |
| 5   | `timestamp`  | Timestamp  | datetime | 1   | `timestamp`                                        | `TimeCell`                                                                                                                                                                                   |
| 6   | `id`         | ID         | id       | 3   | `id`                                               | `shortId`, muted                                                                                                                                                                             |

Removed: the leading id column (it has no page) and External ID (merged into Customer). A usage event has no detail page, so the customer link is the row's link, which is also what J/K focus today.

### 3.13 Webhook endpoints (`routes/webhooks/list.tsx`, Endpoints tab)

| #   | id            | Header       | Kind     | P   | Source                | Cell                                                         |
| --- | ------------- | ------------ | -------- | --- | --------------------- | ------------------------------------------------------------ |
| 1   | `endpoint`    | Endpoint     | text     | 1   | `url`                 | Primary link, `hostOf(url)`, title url                       |
| 2   | `status`      | Status       | status   | 1   | `isActive`            | Active (positive) / Inactive (neutral)                       |
| 3   | `listening`   | Listening to | count    | 2   | `enabledEventCount`   | "All events" (0), "1 event", "{n} events"                    |
| 4   | `failed24h`   | Failed (24h) | count    | 2   | `failedDeliveries24h` | a negative `StatusBadge` when above 0, otherwise a muted "0" |
| 5   | `description` | Description  | text     | 3   | `description`         | clip                                                         |
| 6   | `apiVersion`  | API version  | id       | 3   | `apiVersion`          | mono                                                         |
| 7   | `created`     | Created      | datetime | 2   | `createdAt`           | `TimeCell`                                                   |

Removed: "Events" (it held the event shape; shown on the detail as "Event shape"). "Active" becomes "Status".

### 3.14 Deliveries (`/webhooks?view=deliveries`) and the related delivery tables

One column set, `deliveryColumns(scope)` in `components/delivery-columns.tsx`, used by:

- the Deliveries list (`scope: "all"`);
- the endpoint detail's deliveries card (`scope: "endpoint"`, which drops Endpoint);
- the event detail's deliveries card (`scope: "event"`, which drops Event, so Endpoint becomes the primary link).

| #   | id         | Header                 | Kind     | P                          | Source                                 | Cell                                                                                                              |
| --- | ---------- | ---------------------- | -------- | -------------------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 1   | `event`    | Event                  | id       | 1                          | `eventType`, `eventId`                 | Primary link to `/webhook-deliveries/$id`; `eventType`, or the `shortId` of `eventId`                             |
| 2   | `endpoint` | Endpoint               | text     | 2 (1 in the `event` scope) | `url`, `endpointId`                    | `hostOf(url)`: a `.domain-row-link` to `/webhooks/$id`, or the primary link to the delivery in the `event` scope  |
| 3   | `status`   | Status                 | status   | 1                          | `status`                               | `DeliveryStatusBadge` (RETRYING is warning)                                                                       |
| 4   | `code`     | Code                   | count    | 1                          | `statusCode`                           | a `StatusBadge` with `responseCodeTone`; "—" when null                                                            |
| 5   | `attempts` | Attempts               | count    | 2                          | `attempts`                             | number                                                                                                            |
| 6   | `duration` | Duration               | count    | 3                          | `responseTimeMs`                       | `formatDuration`                                                                                                  |
| 7   | `when`     | Next retry / Delivered | datetime | 1                          | `status`, `nextRetryAt`, `deliveredAt` | RETRYING with `nextRetryAt` → `TimeCell prefix="Retry"`; SUCCEEDED with `deliveredAt` → `TimeCell`; otherwise "—" |
| 8   | `created`  | Created                | datetime | 3                          | `createdAt`                            | `TimeCell`                                                                                                        |

The Deliveries list replaces the Queue tab (`webhooks/queue.tsx`, deleted) and the bespoke `webhook-queue__*` grid. That grid had no table semantics, and each row's `aria-label` hid its content.

- **URL:** `?view=deliveries`, plus `status`, `endpoint` and `window` (`"24h"` or absent). A stale `?view=queue` heals to `deliveries`.
- **Filters:**
  - a status Select: All statuses, Pending, Sending, Succeeded, Failed, Retrying;
  - an endpoint Select: All endpoints, plus one item per endpoint by host, read with `limit: 100`;
  - a time Select: Any time, Last 24 hours.
- **The window:** "Last 24 hours" sends `createdAfter = now − 24h`, rounded down to the minute so the query key stays stable.
- **Live tail:** `LiveControl` sits in the toolbar. Runtime frames refetch the list (throttled and debounced at 800ms, as `queue.tsx:32` does) only while the URL has no cursor, i.e. on the newest page.
- **Paging:** the shared pager at 50 per page.

## 4. Polish items

### 4.1 Detail pages

- **Invoice header** (`invoices/detail.tsx:549-556`):
  - h1 = the formatted total in `.domain-detail__amount` (`domain.css:476-481`);
  - meta row = number, `InvoiceStatusBadge`, then "Due {date}" or "{amount due} due".
- **Subscription header** (`subscriptions/detail.tsx:494-509`):
  - h1 = "{customerName} · {productName}" (falling back to the `shortId`s);
  - meta row = `SubscriptionStatusBadge`, "{amount} / {interval}", the `IdChip`, then Created.
  - The raw 40-character id (377.6px h1, then the chip repeating it) appears only in the `IdChip`.
- **Customer detail** (`customers/detail.tsx:519-638`):
  - subscription rows use `SubscriptionStatusBadge`, invoice rows `InvoiceStatusBadge` with `dueDate`, transaction rows the transaction labels;
  - no raw enum ("TRIALING", "COMPLETED", "VOID") remains;
  - the Invoices card drops its ID column, which made it scroll sideways at 1024 (697 > 686).
- **Product detail** prices table: `stickyLastColumn` on the Table, so the Duplicate and Archive actions stay visible at 1024 and 768.
- **Checkout session detail** (`checkout-sessions/detail.tsx:392-406`): the header matches payment intents. h1 = the amount, then the status badge, then the `IdChip`. The id appears once.
- **Payment intent detail** (`payment-intents/detail.tsx:123-159`):
  - an "M-Pesa" field group: Phone, Receipt (`provider_receipt_number`), Checkout request ID (`checkout_request_id`), Merchant request ID (`merchant_request_id`), Result (`ResultDesc`);
  - provider shown as "M-Pesa (Daraja)";
  - `providerMetadata` rendered as JSON below, as the transaction detail does.
- **Transaction detail** (`transactions/detail.tsx:109-118`): the status badge uses the transaction label. The type is plain text, not a second badge.
- **Delivery detail** (`webhook-deliveries/detail.tsx:210-214`) and every other delivery badge: delivery status and trigger labels.

### 4.2 Database explorer

- **Content-sized columns:** `initialColumnWidth({ header, dataType }, samples)`, clamped to 64–360px.
  - Fixed widths by type: uuid 120, boolean 72, timestamp/timestamptz 168, json/jsonb 240.
  - Other types: the larger of the header width (7px a character + 24px padding + 16px sort icon) and the 90th-percentile sample length × 7.2px + 24px.
  - Computed once per table and column set from the first page; a user resize wins.
- **uuid cells:** a middle ellipsis (`4001…4267`) with the full value in `title`. Ctrl+C still copies the full value (`data-grid.tsx:429-436`).
- **Headers:** the name is `flex-shrink: 0` in `--senly-color-foreground`; the type is `flex-shrink: 1; min-width: 0`, ellipsised, in `--senly-color-muted-foreground`.
- **Persisted layout:**
  - rail open state in `localStorage["senly-studio.rail-open"]`;
  - table-list collapse in `localStorage["senly-studio.db-table-list-collapsed"]`;
  - both `"true"`/`"false"`; any other value falls back to the default.
- **Auto-fold:** `COMPACT_SHELL_WIDTH` becomes 880, so at 1024 (shell 728px) the table list starts folded into its drawer.
- **JSON cells:** the popover trigger gets `tabIndex={-1}` and `data-cell-popover`. Space on the active grid cell opens it; Enter still opens the row sheet.
- **Console timestamps:** the database lane's `statementResultSchema` gains `columnTypes: (string | null)[]`, aligned with `columns`.
  - A column whose non-null values were all `Date` instances from the driver gets `"timestamp with time zone"`; any other column gets `null`.
  - Both console grids pass it as `dataType`, so timestamps format as they do in the explorer.

### 4.3 Live tail

- The Events live Card (`events/list.tsx:322-367`) is deleted. `LiveControl` moves into `.domain-list__tools`.
- When `tail.events.length > 0`, a one-line `.domain-live-banner` (`role="status"`) shows: "{n} new events", a "Show new events" button (refresh) and a "Clear" button.
- `LiveControl`'s button drops `size="sm"`, so it is the default 32px (fixes the regression of the earlier logs polish #6). The Logs h1 returns to y=73 / cy 85, like every other list.

### 4.4 Shell

- **Forget pairing:**
  - the palette action reads "Forget pairing…" and opens a confirm `AlertDialog`, as does the settings "Forget" button;
  - the dialog says "Forget this pairing?" and "Studio will need the connector's pairing link again to reconnect.";
  - buttons are Cancel (focused first) and a destructive "Forget pairing".
- **Not Found:** `createRouter({ defaultNotFoundComponent: NotFoundPage })`.
  - `NotFoundPage` has `<h1 tabIndex={-1}>Page not found</h1>`, a body naming the path ("Nothing lives at /nope-route."), and one action, "Go to customers".
  - The document title stays the shell's own (`root-layout.tsx:507` sets it from the path, e.g. "Nope route · Senly Studio").
- **Refresh hotkey:** remove `REFRESH_HOTKEY` (`root-layout.tsx:79`) and its use (`:552`). "Refresh connector status" stays in the palette and settings with no binding, so Ctrl+Shift+R is the browser's hard reload again.

### 4.5 Copy

- Every status column and filter is headed "Status" (discounts "State" and webhooks "Active" change).
- Every status filter is `aria-label="Filter by status"`, with a first option of "All statuses" (products, prices, discounts, meters, endpoints and deliveries change).
- Create buttons start with "Create":
  - "New meter" → "Create meter" (`meters/list.tsx:186-192`);
  - "New session" → "Create session" (`checkout-sessions/list.tsx:206`).
  - "Record usage event" keeps its verb: recording an event is not creating a managed resource.
- The neutral badge fix (§1.7) is measured in both themes.

## 5. Non-goals

- An icon-only rail, and chunking the nav into groups (both reopen settled rules: §2 rail docking, `nav.ts:77-80`).
- Sorting, a column-visibility menu, or TanStack tables on domain lists.
- Search by phone or receipt (needs new lane and SDK filters).
- A "View all" link on capped related cards, and "10+" count badges.
- Folding the usage events date inputs into one range control.
- Moving page titles into the shell header.
- Changing the explorer's 32px rows or its `[25, 50, 100, 200]` page sizes.

## 6. Acceptance criteria

All measured in the running dev UI (`bun run dev:ui` in `packages/studio`, port 4400) against the seeded fixture connector, in both themes.

1. **Rows visible at 1440×900 ≥ 18** on customers, invoices, payment intents, transactions, events and deliveries.
   - Formula: `floor((container.clientHeight − thead.height) / row.height)` for `.domain-rows .senly-table__container`.
   - Usage events is measured and reported: its six-control toolbar can keep two lines at 1440, which is out of scope (§5).
2. **No hidden horizontal table overflow at 1024×900 for P1/P2 columns.** On every list with data, `container.scrollWidth − container.clientWidth ≤ 0` while P3 is hidden.
3. **No page overflow.** `document.documentElement.scrollWidth ≤ innerWidth` at 320, 768, 1024 and 1440 on all 14 lists, the Not Found page and `/database/customers`.
4. **Contrast ≥ 4.5:1**, light and dark, measured on the background the text renders on, for:
   - positive, negative, warning and neutral badges;
   - muted cells and status notes.

   Neutral badge text must measure below positive badge text in contrast.

5. **Each summary aggregate under 400ms** on the fixture. Measured as the Resource Timing `duration` of the lane request at `limit=100`, median of 5 warm loads: customers, products, webhook endpoints, payment intents, transactions, and deliveries with `created_after`.
6. **Keyboard:**
   - `J`/`K` highlight the whole row on every list;
   - Enter opens the record;
   - every `[data-cell-popover]` inside `.senly-grid__body` has `tabIndex === -1` (on `/database/customers` there were 37 tab stops), and Space on an active JSON cell opens its popover;
   - the forget-pairing confirm opens with focus on Cancel.
7. **Status and copy:**
   - no list renders a raw enum (PAYMENT, COMPLETED, DARAJA, SUCCEEDED, RETRYING, TRIALING, VOID);
   - no "State", "New meter", "New session" or "Filter by active" string remains in the UI.
8. **Short lists hug:** on `/meters` (3 rows) the gap between the last row's bottom and the pager's top is ≤ 32px (today about 550px).
9. **Live control height:** `LiveControl` is 32px tall on Events, Deliveries and Logs.
10. **Explorer:**
    - at 1440, `/database/customers` shows ≥ 7 of 12 columns fully;
    - at 1024 the table list starts folded;
    - after collapsing the rail and reloading, the rail stays collapsed.

## 7. Decisions made in this spec

- **Status tones:** stay in `.domain-status[data-tone]`; no `@senly/ui` Badge variants (§1.7).
- **OPEN past due:** relabelled "Past due" as well as toned warning (§5: colour is never the only carrier).
- **Total paid:** one batched `findMany` summed in the lane. The adapter has `countBy` but no grouped sum.
- **Latest subscription:** four batched reads (subscriptions → items → prices → product names), each one query per page.
- **Deliveries window:** done in the lane by over-fetching one row and cutting at `createdAfter`, which relies on uuidv7 id order.
- **Console timestamp types:** derived from the driver returning `Date` values, not from type OIDs, because kysely connections report no field metadata (`executor.ts:256-277`).
- **Primary link:** always on a P1 column; this made Customers' Created P3 and PI Phone P3 so P1+P2 fit the 726px container at 1024.
- **`DomainColumn`:** gains an optional `className` for role classes (mono, muted, clip).
- **Copy:** "New session" becomes "Create session"; "Record usage event" is unchanged.
- **Endpoint list default:** follows the shared default of 50.
