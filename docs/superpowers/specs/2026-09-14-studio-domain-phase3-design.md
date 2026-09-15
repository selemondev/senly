# Studio Domain Phase 3 — Design

**Status:** Implemented (2026-09-14)
**Parent spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (§ Resource model and pages, § Webhook semantics, § Logs/events/jobs, roadmap row 3)
**Plan:** `docs/superpowers/plans/2026-09-14-studio-domain-phase3.md`

## Goal

The money surfaces and the live tails. Phase 3 gives the API group its
Payments half — Payment Intents (list, detail with the event timeline),
Transactions (list, detail with ledger entries), Webhooks (endpoint list and
detail with a paged deliveries list, delivery detail with the attempt facts,
Retry through the SDK's own callable) and Events (list, detail with payload
and deliveries) — and gives System its Logs page: an SSE tail of the
instance's redacted log records with replay, filters and resumption, plus an
SSE runtime-event tail that surfaces live on the Events page. Every read
goes through the booted instance's typed `internalAdapter` methods; the one
write (delivery retry) goes through `senly.$api.webhookDeliveries.replay`,
so validation, events and audit fire exactly as they do for an API request.

## Non-goals

- **No payment-intent mutations.** Confirm/cancel stay API-side; Phase 3
  reads intents and retries webhook deliveries, nothing else writes.
- **No fresh-delivery event replay.** The parent spec's "replay event =
  create fresh deliveries to all matching endpoints" primitive
  (`internalAdapter.replayWebhookDelivery(eventId, endpointId)` /
  `replayFailedDeliveriesForEndpoint`) exists only on the adapter — no SDK
  route exposes it, so `$api` cannot reach it, and the lane holds no write
  an adapter could satisfy. Shipping it needs a new packages/senly route
  (design + OpenAPI + versioning), which is a Senly-side change recorded in
  Out of phase, not a Studio-side shortcut.
- **No per-attempt delivery history.** The `webhook_deliveries` table keeps
  an `attempts` counter and the LAST attempt's `status_code`,
  `response_body`, `response_time_ms` and `error`; there is no attempts
  table. The attempt view renders what the schema keeps — counter, last
  attempt, retry schedule — and says so, rather than fabricating history.
- **No Customer Timeline tab, no subscription/invoice/payment-method
  pages** — Phase 5. The customer detail gains only its Transactions list
  and live links to the new Payment Intents pages.
- **No Jobs, no search/palette.** Phase 6 and Phase 9.
- **audit_logs actor gap is out of scope** (parent spec § two gaps): the
  `audit_actor` enum is a packages/senly change; Phase 3 neither designs
  around closing it nor works around it.

## Rulings

1. **Receipts and Payment Methods (nav badges phase: 3) resolve to Layer B.**
   Neither is named by the roadmap row, neither has a resource-table row,
   and both tables (`payment_receipts`, `payment_methods`) are inspectable
   in the live Database explorer today. The nav items link there
   (`/database/payment_receipts`, `/database/payment_methods`) and drop the
   phase badge — a live destination beats a disabled promise, and the
   explorer states its lane. Cost: both land in raw-table context, one
   click deep; a Layer A receipts page stays unplanned and is recorded in
   the parent spec's roadmap note.
2. **Events ship as list + detail + live tail.** Payload + deliveries tabs
   per the resource table, each delivery row carrying the existing Retry;
   the fresh-delivery replay is out (above). The SSE event tail surfaces as
   a Live strip on the Events list rather than its own page — the durable
   list and the live bus belong on one screen, and a second System page for
   events would duplicate it.
3. **Customer detail wires Payment Intents and Transactions.** The Payment
   intents related rows link to `/payment-intents/<id>` (they now exist),
   and a Transactions related list joins them (`listTransactions` with the
   customer filter, capped at ten like its siblings). Invoices and
   Subscriptions keep their explorer deep-links until Phase 5.
4. **SSE transport is fetch-streaming with `x-studio-token`** — the parent
   spec's triage amendment, verbatim: never `EventSource` (cannot set
   headers), no ticket endpoints, no token in any query string. The UI
   implements retry and `Last-Event-ID` resumption itself. Stream routes
   pass the connector's existing guard (token header + origin pinning) and
   echo the allowlisted CORS origin on the stream response, so the hosted
   UI can read them exactly like any JSON route.
5. **Ledger entries read through the model-typed adapter** —
   `adapter.findMany({ model: "ledger_entries", where: [{ field:
"transaction_id", value: <bare uuid> }] })`. No typed
   `internalAdapter` method exists for ledger entries; the generic
   model-typed read is the same path the counters already take
   (`adapter.count`) and stays on the Senly-declared model set. Rows group
   by `entry_group_id` in the view; the double-entry balance is the
   writer's invariant, not something the page re-derives.

## Wire contract

`packages/studio/src/lanes/domain/contract.ts` extends first, as Phase 2
did: zod schemas, inferred types, per-list encode/decode helpers, imported
by both connector and shell. Timestamps ISO 8601 at the edge (unix seconds
converted once, in the lane); money a minor-unit integer beside its
`currency`. Public ids keep the SDK's prefixes (`pi_`, `txn_`, `evt_`,
`we_`, `whd_`, `ref_`); cursors are the SDK's and are forwarded verbatim —
the adapter layer strips prefixes on `id`/`*_id` where values
(`db/utils/index.ts` `stripWhereIds`), a fact Phase 2's suite exercises.

New list routes share one shape: `{ data, hasMore }` with limit default 25,
max 100, mutually exclusive cursors — the SDK's own over-fetch-by-one
verdict, never a table count. Filters are the SDK list filters, verbatim:
intents `{ customer, status }`, transactions `{ customer, status, type }`,
events `{ type, objectType, objectId }`, endpoints `{ active }`, deliveries
`{ endpointId, status }`. Status enums are the Postgres enum labels
(`payment_intent_status`, `transaction_status`/`_type`,
`webhook_event_status`, `webhook_trigger`), kept as literals because studio
does not depend on `@senly/shared`.

Details: `PaymentIntentDetail` = full intent + timeline events (capped 10,
`object_type: "payment_intent"`) + transactions (`findTransactionsByPaymentIntent`,
capped 10) + refunds (`findRefundsByPaymentIntent`, capped 10, honestly
empty when unseeded). `TransactionDetail` = full transaction + ledger
entries (all rows for its `transaction_id`). `EventDetail` = full event
(payload as passthrough JSON) + its deliveries
(`findWebhookDeliveriesByEvent`). `WebhookEndpointDetail` = full endpoint;
its deliveries page through `listWebhookDeliveries` with the endpoint
filter, paged inside the detail's Deliveries table (cursor params on the
detail route's search). `WebhookDeliveryDetail` = full delivery (attempt
facts, response body, payload, headers) + event and endpoint summaries.

New error codes, one per resource that a detail path can miss:
`unknown_payment_intent`, `unknown_transaction`, `unknown_event`,
`unknown_webhook_endpoint`, `unknown_webhook_delivery` — all 404, all with
the two-sentence shapes Phase 2 established (malformed id and not-found are
the same verdict: a bad id is not that resource). Ops grow to match:
`payment_intents.list|get`, `transactions.list|get`, `events.list|get`,
`webhook_endpoints.list|get`, `webhook_deliveries.get`,
`webhook_deliveries.retry`.

## Surfaces

### Payment Intents

List: id, status badge, customer (links to `/customers/<id>`), amount,
provider, created; status filter; cursor paging. Detail: header (amount,
status, customer, id chip), Details card (provider, phone, description,
idempotency key, provider transaction id, `completedAt`/`canceledAt`,
metadata JSON), Timeline card (event rows: type, created, API version —
each links to `/events/<id>`; this is the spec's "timeline is the spine"
made real for the one resource the roadmap names), Transactions and
Refunds related lists, "Open in database" deep-link. Failed intents show
`last_error` (code + provider message) — the debug path the fixture seeds.

### Transactions

List: id, type (PAYMENT/REFUND), status, customer, intent link, amount,
provider, created; status and type filters. Detail: Details card (provider
reference, provider metadata, description, metadata) and the Ledger
Entries card — rows grouped under their `entry_group_id` (group header:
short group id, entry count), each leg showing account, DEBIT/CREDIT
direction, amount + currency, source; the immutable-table fact stated in
the card's copy.

### Webhooks, deliveries, retry

Endpoints list: url (host + path), description, enabled-event chips,
active badge, created. Endpoint detail: Details card (url, description,
enabled events, event shape, API version, metadata) + the paged
Deliveries table (id, status badge, attempts, status code, last attempt
time, trigger; rows link to the delivery detail). Delivery detail
(`/webhook-deliveries/<id>`): attempt facts card — status, `attempts`,
`next_retry_at` (the schedule the sweeper honors), last attempt's status
code, latency, error; response body (monospace), the exact payload sent
(JSON viewer) and headers; links to its event and endpoint. Retry button
with the Stripe-parity copy: a manual resend re-queues THIS delivery row
(`PENDING`, `next_retry_at = now`) and does not cancel any pending
automatic retry — duplicates are expected; consumers dedupe on the event
idempotency key. Disabled under read-only with the reason in the
accessible name; refused writes journal like every refusal.

### Events

List: id, type, object (type + id), delivery counters (successful/failed),
created; free-text type filter; the Live strip (below). Detail: Payload
card (the stored `data` JSON verbatim), delivery facts (delivery count,
last status, successful/failed), Deliveries list (endpoint link, status,
attempts, status code, delivered time; rows link to delivery detail). The
lane does not validate `type` against a known-event registry — plugin
events are unknowable to studio, so an unknown type answers an empty list,
not an error.

### System streams (the SSE half)

New lane `packages/studio/src/lanes/system/`, mounted at
`/api/studio/system`: `GET …/logs/stream` and `GET …/events/stream`, both
GET-only (405 otherwise), both token-guarded and origin-pinned by the
connector's existing guard before the lane sees them.

- **Logs**: the source is `@senly/logger/stream`'s default stream — the
  same module-level stream the SDK's own `GET /logs/stream` route reads —
  via `getRecentLogs(filter)` (the 100-record buffer, replayed first) and
  `subscribeToLogs(listener, { filter })` (live). Filters `level`,
  `domain`, `outcome` apply server-side to BOTH replay and live, so the
  history a reader sees matches the filter they set. Resumption: the
  `Last-Event-ID` header takes precedence, `last_event_id` query second —
  identical to the SDK route's contract. Studio imports the stream through
  an injectable `logStream` source (tests fake it; the default is the real
  module) and takes a new `@senly/logger` workspace dependency. Caveat
  recorded: the default stream is module-level state, so the connector
  sees the instance's records exactly when both resolve the same
  `@senly/logger` module — true for the monorepo fixture (in-process
  import, one module graph) and every workspace install; an external app
  with a divergent copy would stream an empty-but-working tail. The
  instance boots in the connector's process (`resolveInstance` imports it
  in-process), which is what makes this the same bus at all.
- **Events**: the source is the booted context's own
  `ctx.runtimeEvents.subscribe` — the identical bus the SDK's
  `/events/stream` serves, reached structurally off `$context` so an
  app's newer/older core still fits. No replay (the bus keeps no buffer);
  a `connected` sentinel frame opens the stream, live `event` frames
  follow. Filters `type`, `object_type`, `object_id`, matched against the
  frame's own fields, server-side.
- **Frames**: `id:` / `event:` (`connected` | `log` | `event`) / `data:`
  JSON, blank-line terminated; `: keepalive` comment every 15 s (SDK
  parity) so a dead connection is detected by write failure, not by
  silence. The connector writes headers once (`text/event-stream`,
  `cache-control: no-store`, CORS echo), flushes, and never buffers a
  whole stream.
- **Lifecycle**: client disconnect is the stream's normal end —
  `response.on("close")` with `writableFinished` false triggers cleanup
  (unsubscribe, clear heartbeat, settle counts). The lane reports
  settlement through a `settle({ opened, events, streamMs })` callback the
  connector supplies, exactly once.
- **UI**: `openSystemStream` (fetch + `x-studio-token` + `accept:
text/event-stream`, `response.body.getReader()`, a pure SSE parser,
  `Last-Event-ID` on reconnect) plus pure append/cap reducers and a capped
  backoff schedule. The Logs page: filter bar, tail list (500-row ring,
  follow-bottom pinned, pause on scroll-up), connection state
  (connecting / live / reconnecting), manual reconnect. The Events page's
  Live strip: 50-event ring of runtime frames (type, object ref, time;
  object refs link only where a Phase 3 page exists), a pulsing refresh
  affordance when new frames arrive — runtime ids are not durable `evt_`
  ids, so the strip never deep-links into event detail; refresh re-reads
  the durable list.
- **Journal**: one line per stream, at close, counts only —
  `RpcJournalEntry` gains `streamMs?: number` and `events?: number`
  (absent unless a stream, like `writeCount`). A stream that opened
  records 200 with its counts even when the client hung up (that is the
  stream's normal end); one that died before headers keeps the existing
  499 abandonment path. `RpcLane` gains `"system"`; `classifyRpc` names
  `logs.stream` / `events.stream`, with `unknown` for unmatched system
  paths — a 404 storm against the lane stays visible, as the domain lane
  already guarantees.

## Error handling

Domain lane: the six Phase 2 codes carry the new resources; the five new
`unknown_*` codes are 404 with one status each; driver and callable
messages still never reach the wire on this lane. System lane answers its
failures as JSON before any stream opens: `invalid_query` 400 (filter the
contract cannot parse), `method_not_allowed` 405 with `allow: GET`,
`no_context` 501 (the events stream needs a booted context; the logs
stream needs none and serves regardless). Once a stream has opened, the
only failure mode is the connection itself — cleanup and one journal line.

## Testing strategy

Contract round-trips and cursor mutual-exclusion as pure zod tests. Reads
pinned against real Postgres (the domain-lane harness): each list's
filters and cursor walk, each detail's related lists, the ledger grouping
read, malformed-vs-missing ids per resource. Routes: matcher verdicts
(404 vs 405 incl. the two-segment retry path), journal op names, retry
through the real callable proving the row flips to `PENDING` with
`next_retry_at` set (Docker-gated). System lane with fake sources: frame
shape, replay-then-live ordering, `Last-Event-ID` slicing, filter applied
to both halves, heartbeat, disconnect cleanup, settle called once; system
routes over real HTTP: guard, 405, `no_context`, a real streamed exchange
read back frame by frame. UI: SSE parser and backoff/reducer pure
functions, search encode/decode per list, retry-state and ledger-grouping
view models. Rendering is the browser gate's, per the house rule: both
themes, DOM-measured, verbatim strings, journal + database probed
server-side for the retry round-trip, fixture restored.

## As built (2026-09-14)

Shipped as designed — the money surfaces, the delivery attempt view with
Retry through `webhookDeliveries.replay`, the events list/detail with its
Live strip, and the two SSE tails — with these deviations, the code
winning over the plan:

- **Route registration is serial, not per-directory.** The plan's
  route-definition module per page directory (`routes/<dir>/route.ts` with
  route-object hooks) existed only to let five page tasks compile
  file-disjoint in parallel. Execution turned serial — a template page
  landed first and its siblings copied it — so that mechanism was dropped:
  the pages use `getRouteApi("/<path>")` like Customers and Database
  already do, and `router.tsx` registers every route centrally in one flat
  sibling tree (`ui/src/router.tsx`). No `route.ts` modules ship.
- **Delivery detail back-links carry the list's initial search.** Once the
  list routes gained `validateSearch`, a bare `<Link to="/<list>">` failed
  its required search; every detail page's back-link passes
  `search={initial<Resource>Search}` (`initialPaymentIntentsSearch`,
  `initialTransactionsSearch`, `initialEventsSearch`, `initialWebhooksSearch`).
- **A deliveries LIST surface was added.** The plan's route enumeration
  named only `webhook_deliveries.get`/`.retry`, but the endpoint detail's
  paged Deliveries table, `readWebhookDeliveries`, the `listWebhookDeliveries`
  client and `useDeliveryList` all depend on a list read. `GET
/api/studio/domain/webhook-deliveries` and the `webhook_deliveries.list` op
  ship (`contract.ts`, `lanes/domain/index.ts`); without them the table
  would 404.
- **Receipts and Payment Methods resolve to Layer B** (Ruling 1), phase
  badges dropped: `nav.ts` points them at `/database/payment_receipts` and
  `/database/payment_methods`. The phase-3 API items (Payment Intents,
  Transactions, Events, Webhooks, Logs) are live links with no badge.
- **The SSE transport is fetch-streaming with `x-studio-token`** (Ruling
  4), never `EventSource`, no token in any query string;
  `Last-Event-ID` rides a header on reconnect (`ui/src/lib/system-client.ts`).
  Each stream journals exactly one line at close — 200 with `streamMs` and
  `events` counts only, even on client hang-up (`server/journal.ts`,
  `server/connector.ts`).
- **The fixture seeds 54 ledger entries in 27 balanced groups**, not the
  plan's stale 116: 21 SUCCEEDED charges + 6 completed refund transactions
  = 27 COMPLETED transactions, one balanced two-leg group each
  (DEBIT == CREDIT, verified). Plus 6 refunds. The plan's Task 3 figure is
  corrected to match.

## Out of phase (recorded, deliberately)

- Fresh-delivery event replay (`replayWebhookDelivery(eventId, endpointId)`
  as an SDK route) — packages/senly change, unplanned.
- Per-attempt delivery history — needs an attempts table or a log-derived
  view; a schema decision, not a Studio one.
- Layer A Receipts and Payment Methods pages (nav links to Layer B now).
- Customer Timeline tab; subscription/invoice/checkout/usage/benefits
  pages (Phase 5); Jobs (Phase 6); search palette (Phase 9).
- The audit_logs actor gap (packages/senly enum), restated as a boundary.
