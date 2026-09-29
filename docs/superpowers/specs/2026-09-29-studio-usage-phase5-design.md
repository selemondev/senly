# Studio Usage (Phase 5, part 4) — Design

**Status:** Approved (2026-09-29)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, § E Domain vs database operations, roadmap row 5)
**Pattern:** `docs/superpowers/specs/2026-09-28-studio-checkout-phase5-design.md`

## Goal

Usage-based billing, read and exercised from Studio: a meters list and
detail, a usage-events list, per-customer usage for a chosen period, and
three writes — create a meter, rename or retire/reactivate it, and record a
test usage event so the numbers can be checked live.

Reads go through the booted instance's typed `internalAdapter`; writes and
the usage computation go through `senly.$api.meters.*` and
`senly.$api.meterEvents.*`, so validation and idempotency behave as they do
for an API request.

## Non-goals

- **No meter credits, balances or consumptions.** The SDK has no API to read
  them; they stay in the database explorer.
- **No editing a meter's billing terms.** Event name, aggregation,
  aggregation property and filter are locked after creation (ruling 1).
- **No filter editing.** Meters are created without a filter from Studio;
  an existing filter is shown read-only.
- **No `usage_records`.** The invoice build never reads that older table, so
  showing it beside usage events would mislead.
- **No renewal invoice with a metered line in the fixture.**
- **No meter timeline.** The SDK emits no `meter.*` events.
- **audit_logs actor gap stays out of scope** (parent spec § two gaps).

## Rulings

1. **Only name and active are editable.** Changing a meter's event name,
   aggregation, property or filter silently changes how every price on it
   bills. To change billing, create a new meter and retire the old one — the
   same archive-and-replace rule prices follow.
2. **Retire and Reactivate are palette-only on the keyboard.** A button and a
   ⌘K entry open a confirmation; no single key. Rename is `E`.
3. **The UI owns the usage event's idempotency key.** It mints one when the
   sheet opens and a new one on every form change, so a double submit records
   one event.
4. **Usage events target customers with an external id.** The SDK resolves an
   event's customer by `external_id`; the record sheet only offers customers
   that have one, and the lane refuses others before calling the SDK.
5. **Per-customer usage is one customer and one period at a time.** The SDK
   computes it in memory per call; Studio never fans out over every customer.

## SDK change (`packages/senly`) — PR A

Two fixes. Each gets a Docker-gated integration test that fails before the
fix and passes after.

1. **Usage event refusals are coded.** `createUsageEvent`
   (`internal-adapter.ts` ~L7767) throws a plain `Error` for an unknown
   `external_customer_id` and when no active meter accepts the event, so
   `POST /meter_events` answers 500. They become `ApiError`s:
   404 `CUSTOMER_NOT_FOUND` and 400 `NO_ACTIVE_METER`.
2. **The meter list's `active` filter accepts only true or false.**
   `meterListSchema` uses `z.coerce.boolean()`, so any non-empty value
   passes: `active=yes` lists active meters and `active=abc` reaches the
   database and answers 500. It accepts `"true"`/`"false"` (and booleans)
   only; anything else is a 400. (`active=false` already filters correctly,
   because the handler sees the raw string — see the gap below.) The same
   coercion in `benefit.schema.ts` is left for the benefits phase.

**Known gap, fixed in its own PR after Usage.** The versioned validation
middleware (`packages/senly/src/api/index.ts` ~L421-471) validates body and
query but hands handlers the raw input, so no route receives its defaults
or coercions: `POST /meter_events` without a `timestamp` fails the NOT NULL
insert with a 500, and list `limit` defaults never apply. Until that PR
lands, the Studio lane sends `timestamp` (a `Date`), `properties` and
`limit` explicitly. An in-process `$api` call also skips query coercion, so
`$api.meters.usage` receives `period_start`/`period_end` as `Date`s.

## Fixture data (`apps/studio-fixture`) — PR B

- A `METERED` price on the existing "API calls" meter (SUM of `quantity`),
  on an active product, within the price and meter check constraints.
- Three subscriptions carrying a `subscription_items` row on that price, for
  customers that have an `external_id`.
- About 90 `usage_events` for those customers across the current and the
  previous billing period, with fixed timestamps, `properties.quantity`, and
  index-derived idempotency keys.
- A second, inactive meter (COUNT) with no events, so the Inactive state
  shows.
- New tables join `SEEDED_TABLES`; the README counts update. A seed test
  checks the counts, that every event's customer has an `external_id`, and
  that every event's name matches an active meter.

## Wire contract — PR C

`packages/studio/src/lanes/domain/contract.ts` extends as checkout did.

Ops: `meters.list`, `meters.get`, `meters.create`, `meters.update`,
`meters.usage`, `usage_events.list`, `usage_events.create`.

Routes under `/api/studio/domain`:

- `GET /meters` — paged, filters `active` and `eventName`
- `GET /meters/:id`
- `POST /meters` (201)
- `POST /meters/:id` — body `{ name?, active? }`, at least one field
- `GET /meters/:id/usage?customer=&start=&end=`
- `GET /usage-events` — paged, filters `customer`, `eventName`, `from`, `to`
- `POST /usage-events` (201)

SDK mapping:

- list/get → `internalAdapter.listMeters` / `findMeterById`; the detail also
  reads the prices whose `meter_id` is this meter and the last
  `DETAIL_RELATED_LIMIT` usage events with this meter's event name.
- create → `$api.meters.create` with `{ name, slug, event_name, aggregation,
aggregation_property? }`.
- update → `$api.meters.update` with `{ name?, active? }` only.
- usage → `$api.meters.usage` with `{ customer_id, period_start,
period_end }`.
- events list → the adapter's usage-event list with the filters above.
- event create → `$api.meterEvents.create` with `{ external_customer_id,
event_name, properties, idempotency_key, timestamp }`, the external id read
  from the chosen customer.

The existing unpaged `meters.list` (the price form's meter picker) is
replaced: the picker calls `GET /meters?active=true&limit=100` and reads the
paged answer. No second list route survives.

Shapes:

- **`MeterSummary`**: `id`, `name`, `slug`, `eventName`, `aggregation`,
  `aggregationProperty`, `active`, `createdAt`.
- **`MeterDetail`**: `{ meter, filter, updatedAt, prices, recentEvents }`;
  `prices` are `PriceSummary` rows, `recentEvents` are `UsageEventSummary`.
- **`UsageEventSummary`**: `id`, `customerId`, `customerName`,
  `externalCustomerId`, `eventName`, `properties`, `timestamp`, `createdAt`.
- **`MeterUsage`**: `meterId`, `customerId`, `periodStart`, `periodEnd`,
  `measured`, `credited`, `billable` (from `measured_usage`,
  `available_credits`, `billable_usage`).
- **Create meter body**: `{ name, slug, eventName, aggregation,
aggregationProperty? }` — slug matches `^[a-z0-9]+(?:[_-][a-z0-9]+)*$`;
  property required unless `COUNT`, absent for `COUNT`.
- **Record event body**: `{ customerId, eventName, properties, timestamp?,
idempotencyKey }`.
- **Lists:** `{ data, hasMore }`, limit default 25, max 100, mutually
  exclusive cursors, newest first. Units: timestamps become ISO strings.
- **Writes:** journaled one line per rpc and refused in read-only mode.

## Error handling

New lane codes:

| Code                          | HTTP | From                                                                                   |
| ----------------------------- | ---- | -------------------------------------------------------------------------------------- |
| `unknown_meter`               | 404  | `METER_NOT_FOUND`, malformed `mtr_` ids                                                |
| `customer_has_no_external_id` | 400  | the lane, before calling the SDK, when the chosen customer has no `external_id`        |
| `invalid_input` (existing)    | 400  | `CUSTOMER_NOT_FOUND`, `NO_ACTIVE_METER`, aggregation/property mismatch, duplicate slug |

`lib/domain-errors.ts` gains an entry per new code; `DomainErrorPanel`'s
back-link switch gains `/meters`.

## Surfaces (`packages/studio/ui`) — PR D

### Shell

`shell/nav.ts`: Usage drops `phase: 5` for `to: "/meters"` and
`goKey: "U"`. Both usage pages show a tab strip **Meters | Events**.

### Meters list (`/meters`)

Columns: Name, Slug, Event name, Aggregation, Property, Status, Created —
one value per column. Filters: status (All / Active / Inactive) and event
name, kept in self-healing search params. Keys: J, K, Enter; `N` opens New
meter.

### Meter detail (`/meters/:id`)

- **Heading:** the meter name, `tabIndex={-1}`; focus lands on it after
  Retire/Reactivate.
- **Meter card:** Slug, Event name, Aggregation, Property, Filter (JSON or
  "—"), Status, Created, Updated.
- **Actions:** Rename (`E`, a sheet with the name), Retire / Reactivate (button
  plus ⌘K "Retire meter…" / "Reactivate meter…", confirmation; no key).
  Retire copy: "Retire this meter? It stops accepting new usage events.
  You can reactivate it later." (Only what the SDK guarantees: inactive
  meters refuse events.)
- **Prices on this meter:** Price, Product, Model, Status.
- **Usage for a customer:** customer select and a period (from/to dates,
  default the current calendar month in UTC); shows Measured, Credited and
  Billable. Empty until a customer is picked.
- **Recent events:** the last 10; "View all" opens the Events tab filtered
  to this meter's event name.

### Events list (`/usage-events`)

Columns: Event, Customer, External ID, Event name, Properties, Timestamp.
Filters: customer, event name, from/to dates. Keys: J, K, Enter; `N` opens
Record usage event.

### Record usage event sheet

Customer (only customers with an external ID are selectable; others read
"Needs an external ID"), Event name (the active meters' event names),
Properties (key/value rows, prefilled with the chosen meter's aggregation
property, e.g. `quantity = 1`), Timestamp (default now). Submit "Record
event"; toast "Usage event recorded"; the events list and any open usage
figures refetch.

### New meter sheet

Name, Slug (derived from the name, editable), Event name, Aggregation
(Count / Sum / Max / Last during period / Last ever), Property (required
unless Count; hidden for Count). Submit "Create meter"; navigates to the new
meter.

## Testing strategy

- **SDK (A):** one Docker-gated test per fix, failing before, passing after.
- **Fixture (B):** the seed test above.
- **Lane (C):** contract, mapping and route tests as checkout did; a live
  smoke against the fixture creates a meter, records an event, reads usage,
  retires the meter and checks each row with psql.
- **Pages (D):** pure tests for the search schemas, slug derivation and the
  aggregation/property rule. The UI is checked by driving the running Studio
  (no new browser suite): bounding boxes at 360 and 1440, verbatim copy, both
  themes, and the server-side row after every write.

## Delivery

One PR per unit to `dev`, merged in order:

- **A. SDK fixes.**
- **B. Fixture usage data.**
- **C. Server lane.** Merges A and B before its write tests and smoke.
- **D. Pages, nav.** Follows C's contract commit.

Each PR fills its own As-built block; D updates the parent spec's roadmap
note once.

## As built

### A. SDK

- `createUsageEvent` (`internal-adapter.ts`) throws `ApiError` 404
  `CUSTOMER_NOT_FOUND` and 400 `NO_ACTIVE_METER`. The checks run after the
  idempotency replay, so a replay still answers after its meter retires.
- `createUsageEvent` also answers 400 `INVALID_METER_PROPERTY`, naming the
  property, when an active non-COUNT meter whose filter matches the event
  would read an aggregation property that is absent or not a non-negative
  safe integer. Events cannot be deleted, so such an event would otherwise
  break that meter's usage and renewal invoices for good. The rule is the
  shared `readMeterProperty` that aggregation also uses. It still runs after
  the replay. Meters edited or reactivated later are not re-checked against
  stored events.
- `meterListSchema.active` accepts `true`/`false` as booleans or query
  strings and answers 400 `VALIDATION_ERROR` for anything else, through a
  file-local `QueryBooleanSchema`. `benefit.schema.ts` still coerces.
- Known gap: the versioned validation middleware (`src/api/index.ts:421-448`)
  never hands its parsed values to the handler, so schema defaults and
  coercions do not apply. `active=false` already filtered correctly, and a
  meter event without `timestamp` fails on the NOT NULL column. Callers pass
  `timestamp`, `properties` and `limit` explicitly.
- Tests: `tests/api/routes/meters/meter-events.integration.test.ts`
  (Docker-gated, 12 cases).

### B. Fixture

- **Rows:** 2 meters, 16 prices, 13 subscription items, 90 usage events.
  API calls (`api-calls`, SUM of `quantity`) is active; SMS sent
  (`sms-sent`, COUNT) is retired and has no events or prices.
- **Metered price:** Usage Credits, PER_UNIT at KES 0.50 per call, monthly,
  on the API calls meter.
- **Add-on:** the metered price is a second item on subscriptions 0, 3 and 6
  (customers `crm_004000`, `crm_004003`, `crm_004006`), added 35 days before
  the current period opens. Each subscription's plan item stays first.
- **Usage:** 30 events per customer from the start of the previous period
  to the seed clock. `$api.meters.usage` on API calls returns:

  | Customer     | Previous period (UTC)   | Measured | Current period (UTC)    | Measured |
  | ------------ | ----------------------- | -------- | ----------------------- | -------- |
  | `crm_004000` | 2025-11-16 → 2025-12-16 | 1701     | 2025-12-16 → 2026-01-15 | 1494     |
  | `crm_004003` | 2025-11-19 → 2025-12-19 | 2314     | 2025-12-19 → 2026-01-18 | 1031     |
  | `crm_004006` | 2025-11-22 → 2025-12-22 | 1990     | 2025-12-22 → 2026-01-21 | 1145     |

  Periods open and close at 09:00 UTC. Measured equals billable: no credits
  are seeded.

- **`Date` bounds:** `$api.meters.usage` needs `period_start` and
  `period_end` as `Date` objects. ISO strings reach drizzle unparsed and
  fail with `value.toISOString is not a function`.

### C. Server lane

- **Routes** (under `/api/studio/domain`):

  | Method and path         | Op                    | Answers |
  | ----------------------- | --------------------- | ------- |
  | `GET /meters`           | `meters.list`         | 200     |
  | `GET /meters/:id`       | `meters.get`          | 200     |
  | `POST /meters`          | `meters.create`       | 201     |
  | `POST /meters/:id`      | `meters.update`       | 200     |
  | `GET /meters/:id/usage` | `meters.usage`        | 200     |
  | `GET /usage-events`     | `usage_events.list`   | 200     |
  | `POST /usage-events`    | `usage_events.create` | 201     |

  Rename, retire and reactivate all go through `meters.update`, whose body
  accepts only `name` and `active` and refuses any other key. The usage read
  checks its period before it looks up the meter id.

- **Codes:** `unknown_meter` (404; a malformed id gets the same answer) and
  `customer_has_no_external_id` (400), which the lane raises before any SDK
  call. The SDK's `METER_NOT_FOUND` maps to `unknown_meter`;
  `CUSTOMER_NOT_FOUND` and `NO_ACTIVE_METER` map to `invalid_input`.
- **Detail:** `MeterDetail.prices` is `PriceListRow[]` (a price summary plus
  `productName`). The prices are read from the `prices` rows by `meter_id`,
  archived ones included, because no adapter finder reads prices by meter.
  `recentEvents` holds the newest 10 events with the meter's event name.
- **`Date` bounds:** an in-process `$api` call skips the query and body
  schemas' coercion. The lane therefore sends the usage period and the event
  `timestamp` as `Date` objects. It always sends a timestamp (the form's, or
  the lane clock's) because the schema default never applies.
- **Meter picker:** `GET /meters` is paged and filtered by `active` and
  `event_name`. The price form's picker asks for
  `{ active: true, limit: 100 }`, one page at the lane's limit.
- **C6** (`tests/domain-writes-usage.test.ts`, Docker): 6 cases against a
  real instance, all passing, none skipped. A new meter comes back
  `active: true` and its row is active without the lane sending `active`.
  The in-process call skips body parsing, so the adapter writes
  `active: undefined` and the column's `default(true)` fills it. A duplicate
  slug answers `invalid_input`. A replayed key answers the same event.
  Measured usage for September is 5 and for August 0. Grace, who has no
  external id, gets no row. A retired meter refuses events with
  `invalid_input`.
- **C7** (live smoke on the fixture, connector on port 4990):
  - `?active=false` gives `[false]`, and `?event_name=api.call` gives 1 meter.
  - The API calls detail has 1 price and 10 events, every one with its
    customer's name (`[.recentEvents[].customerName] | all` is `true`).
  - Create answers 201. The duplicate slug answers 400 "Meter with this slug
    already exists", and the row is `smoke.call|SUM|quantity|t`.
  - The `smoke-1` event answers 201 under `crm_004000`, the replay answers
    the same id, and the database holds `1|5`.
  - Usage is `[5,0,5]`, and without `customer` the read answers 400
    `invalid_query`.
  - A customer without an external id gets 400 `customer_has_no_external_id`
    and no row.
  - Retiring answers `active:false` and the row reads `f`; an `eventName`
    patch answers 400 and the stored event name does not change.
  - A retired meter's event answers 400 `invalid_input` "No active meter
    accepts event 'smoke.call'", with no row.
  - Listing by customer and event name gives 1 event.

  `bun run seed` reset the fixture afterwards.

### D. Pages

Branch `feat/studio-usage-pages`, with the lane merged in. Shipped in
`packages/studio/ui`:

- the meters list and detail, with Rename, Retire and Reactivate;
- the "New meter" sheet;
- the usage events list and the "Record usage event" sheet;
- per-customer usage for a chosen period on the meter detail.

The nav's Usage entry is live on G then U. These are the deviations, the
code winning over the design:

- **Two routes under one nav row.** The Meters and Events tabs are the
  separate routes `/meters` and `/usage-events`, so a filtered link to either
  survives a reload. A tab switch replaces the history entry rather than
  pushing one.
  - `NavItem` gains `alsoOwns`, so the Usage row stays lit on
    `/usage-events`.
  - The tab title still names the page actually open: "Usage events · Senly
    Studio" on the Events tab, "Usage" on the Meters tab.
- **The Customer cell is the events list's row link.** A usage event has no
  page, so the row takes no click. J, K and Enter step through the customer
  links. A row whose customer is gone shows "—" and is skipped.
- **An empty timestamp records at submit.** The sheet's Timestamp starts
  empty ("Leave empty to record it now."), and the lane stamps the event when
  it is sent, not when the sheet opened.
- **Property values become numbers when they look like one,** so a SUM meter
  adds them. Picking an event name prefills its meter's property as `1`; a
  row the reader edited is kept when the event name changes. The sheet mints
  its idempotency key on open and again on every edit, as checkout's does.
- **Only customers with an external ID are offered.** `CustomerSelect` takes
  `requireExternalId`. The other customers stay in the list, disabled, with
  the hint "Needs an external ID".
- **The price detail's Meter field opens the meter page** instead of the
  explorer row.
- **The price form's meter picker copy** is "No active meters yet. Create one
  under Usage, then come back." The picker and the record sheet read the same
  `{ active: true, limit: 100 }` page.
- **Usage figures sit only beside the dates they were read for.** With no
  customer picked, the card asks for one. With a From or To that is not a day,
  or a To before From, it shows the field error and "Fix the dates above to
  see this customer's usage." and sends no request. The To day is included:
  the query's `end` is the day after To, because the SDK reads `[start, end)`.
- **Rename and Retire/Reactivate return focus to the heading** when the
  element that opened them is gone or is the page body, as after E or the
  palette. Retire and Reactivate have a button and a palette entry but no
  key.

Browser-pass fixes (the fixture, driving the running Studio):

- **The events list's date filters could not be typed.** A date box reports a
  half-typed year as `0002`, `0020`, `0202`, and each of those is a valid day.
  So each keystroke wrote the URL, and the URL's later echo reset the year.
  The box now holds what is typed and sends only a four-digit year or an
  empty box. It still follows the URL when the URL changes from outside:
  Clear filters, Back and Forward.
- **An invalid period showed the previous figures,** including another
  customer's once the customer changed. It now shows the fix-the-dates
  message instead.
- **Rename opened with E left focus on the page body.** It now lands on the
  heading.

Tests: `meters-search`, `usage-events-search`, `meter-write-form`,
`usage-event-write-form`, `usage-page` (the client's usage and events
paths), `usageCustomerOption` in `catalog-pickers`, the usage block in
`router-phase3` and the Usage titles in `nav-title`.

Deferred, all shared-component behaviour that predates these pages:

- Escape on a closed customer or event-name combobox clears its value
  instead of closing the sheet.
- The customer search cannot match a full name.
- Sheets whose fields are all single-line do not submit on Enter.
- Two customers with the same name look the same once one is picked.
