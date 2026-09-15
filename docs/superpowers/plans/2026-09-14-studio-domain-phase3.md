# Studio Domain Phase 3 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Payment Intents, Transactions (with ledger entries), Webhooks/Deliveries (with attempt view and Retry through the SDK callable), Events (with deliveries), and the SSE log/event tails — the API group's money half plus System → Logs.

**Architecture:** The domain lane extends exactly as Phase 2 built it: contract first, typed `internalAdapter` reads, one write (`webhookDeliveries.replay`) through `senly.$api`, ISO 8601 and minor-unit money at the edge. A new `lanes/system/` serves two GET-only SSE routes — the logger's default stream (replay + live) and the context's `runtimeEvents` bus — consumed by a fetch-based stream client (`x-studio-token` header, `Last-Event-ID` resumption, never `EventSource`, never a token in a query string). The connector journals each stream as one line at close with counts only.

**Tech Stack:** TypeScript, zod, node:http SSE, @senly/logger/stream, @senly/ui, TanStack Router (route-object hooks), nuqs, vitest.

**Spec:** `docs/superpowers/specs/2026-09-14-studio-domain-phase3-design.md`

## Global Constraints

- Tabs, 80 columns. Comments say why, never what. `bunx oxfmt` after every edit (the pre-commit hook is repo-wide).
- `Buffer` is banned at error level in `packages/**/src/**`.
- vitest does not type-check. Verify with `bunx tsc -p packages/studio/tsconfig.json --noEmit`, then `-p packages/studio/tsconfig.tests.json --noEmit`, then `-p packages/studio/ui/tsconfig.json --noEmit`. Never `bun run typecheck:test`.
- `bunx oxlint packages/studio` must exit 0 (warnings are the standing baseline).
- Docker-gated tests: `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/<file>.test.ts\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh`. Tell `Main` on hub before and after every Docker run. A skipped suite is not a pass.
- The git index is shared: message `Main` on hub for "index granted" before every commit; pathspec-scoped commits (`git add <exact files> && git commit`); never `stash`/`reset`/`checkout`/`restore`.
- Domain writes go through SDK callables only — the lane holds no write an adapter could satisfy. Reads prefer typed `internalAdapter` methods; `adapter.count` for plain counts; `adapter.findMany({ model, where })` for the one typed-method-less read (ledger entries).
- Timestamps ISO 8601 at the edge; money a minor-unit integer beside its currency. Public ids keep SDK prefixes (`pi_`, `txn_`, `evt_`, `we_`, `whd_`, `ref_`).
- The `audit_logs` actor gap (packages/senly enum) is out of scope — do not design around closing it.
- Never assert on text a driver or callable produced; driver/callable messages never reach the wire on the domain lane.
- Parallel waves: a task's Files list is exclusive. If you must touch a file outside your list, STOP and message `Main` on hub instead of editing.

---

## Wave 1 — contracts, system lane, seed (Tasks 1-3, parallel)

Wave contract: Task 1 owns the domain lane's `contract.ts`/`errors.ts`/`write.ts`; Task 2 owns the new `lanes/system/**`, `server/journal.ts` and `packages/studio/package.json`; Task 3 owns the fixture seed. No shared files.

### Task 1: Domain contract, error codes, retry write

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts`
- Modify: `packages/studio/src/lanes/domain/errors.ts`
- Modify: `packages/studio/src/lanes/domain/write.ts`
- Test: `packages/studio/tests/domain-phase3-contract.test.ts` (create)

**Interfaces:**

- Consumes: existing `customerListQuerySchema` conventions in `contract.ts`; `DomainWriteCallable`, `toDomainError` in `write.ts`/`errors.ts`.
- Produces (later tasks import exactly these names from `../src/lanes/domain/contract` or the lane barrel):
  - Constants: `DOMAIN_LIST_LIMIT_DEFAULT = 25`, `DOMAIN_LIST_LIMIT_MAX = 100`, `DETAIL_RELATED_LIMIT = 10`, `DELIVERIES_PAGE_DEFAULT = 25`.
  - Enums: `paymentIntentStatusSchema` (`REQUIRES_CONFIRMATION|PROCESSING|REQUIRES_ACTION|SUCCEEDED|FAILED|CANCELED`), `transactionTypeSchema` (`PAYMENT|REFUND`), `transactionStatusSchema` (`PENDING|COMPLETED|FAILED|REVERSED`), `deliveryStatusSchema` (`PENDING|PROCESSING|SUCCEEDED|FAILED|RETRYING`), `deliveryTriggerSchema` (`SYSTEM|MANUAL|RETRY`).
  - Id schemas (regex `^<prefix>_[0-9a-f]{8}-…-[0-9a-f]{12}$/i`, message `Expected a … id of the form <prefix>_<uuid>`, mirroring `customerIdSchema`): `paymentIntentIdSchema`, `transactionIdSchema`, `eventIdSchema`, `webhookEndpointIdSchema`, `webhookDeliveryIdSchema`.
  - Rows/lists: `paymentIntentSummarySchema` `{ id, status, provider, amount:number.int(), currency, customerId:string|null, description:string|null, createdAt }`; `paymentIntentListSchema` `{ data: z.array(paymentIntentSummarySchema), hasMore }`; `transactionSummarySchema` `{ id, type, status, customerId:string|null, paymentIntentId, amount, currency, provider, description:string|null, createdAt }`; `transactionListSchema`; `eventSummarySchema` `{ id, type, objectType, objectId, deliveryCount:number.int(), lastDeliveryStatus:string|null, successfulDeliveries:number.int(), failedDeliveries:number.int(), createdAt }`; `eventListSchema`; `webhookEndpointSummarySchema` `{ id, url, description:string|null, isActive:boolean, eventShape:string, apiVersion:string, createdAt }`; `webhookEndpointListSchema`; `deliverySummarySchema` `{ id, endpointId, eventId, url, status, attempts:number.int(), statusCode:number.int()|null, responseTimeMs:number.int()|null, deliveredAt:string|null, nextRetryAt:string|null, trigger, createdAt }`; `deliveryListSchema`; `ledgerEntrySchema` `{ id, entryGroupId, account, direction:z.enum(["DEBIT","CREDIT"]), amount:number.int(), currency, sourceType, sourceId, transactionId:string|null, description:string|null, createdAt }`.
  - Queries (each with `encodeXListQuery`/`decodeXListQuery` exactly like the customers pair, cursors mutually exclusive via `.refine`, wire params snake_case `starting_after`/`ending_before`): `paymentIntentListQuerySchema` (+`customer?: customerIdSchema`, `status?: paymentIntentStatusSchema`), `transactionListQuerySchema` (+`customer?`, `status?`, `type?`), `eventListQuerySchema` (+`type?: z.string().trim().min(1)`, `objectType?`, `objectId?`), `webhookEndpointListQuerySchema` (+`active?: z.boolean()`), `deliveryListQuerySchema` (+`endpointId?: webhookEndpointIdSchema`, `status?: deliveryStatusSchema`).
  - Details: `paymentIntentDetailSchema` `{ intent: paymentIntentFullSchema, events: z.array(eventSummarySchema), transactions: z.array(transactionSummarySchema), refunds: z.array(refundSummarySchema) }` where `paymentIntentFullSchema = paymentIntentSummarySchema.extend({ phoneNumber:string|null, subscriptionId:string|null, invoiceId:string|null, providerTransactionId:string|null, providerMetadata:z.unknown(), idempotencyKey:string|null, lastError:z.unknown(), metadata:z.unknown(), completedAt:string|null, canceledAt:string|null, updatedAt })` and `refundSummarySchema` `{ id, paymentIntentId, status, amount, currency, reason:string|null, createdAt }`; `transactionDetailSchema` `{ transaction: transactionFullSchema, ledger: z.array(ledgerEntrySchema) }` with `transactionFullSchema = transactionSummarySchema.extend({ providerReference:string|null, providerMetadata:z.unknown(), metadata:z.unknown(), updatedAt })`; `eventDetailSchema` `{ event: eventFullSchema, deliveries: z.array(deliverySummarySchema) }` with `eventFullSchema = eventSummarySchema.extend({ data:z.unknown(), apiVersion, idempotencyKey:string|null, requestId:string|null, lastDeliveredAt:string|null })`; `webhookEndpointDetailSchema` `{ endpoint: webhookEndpointFullSchema }` with `…extend({ enabledEvents:z.array(z.string()), metadata:z.unknown(), updatedAt })`; `webhookDeliveryDetailSchema` `{ delivery: deliveryFullSchema, event: eventSummarySchema, endpoint: webhookEndpointSummarySchema }` with `deliveryFullSchema = deliverySummarySchema.extend({ responseBody:string|null, error:string|null, headers:z.record(z.string(), z.string()), payload:z.record(z.string(), z.unknown()), updatedAt })`.
  - Customer detail extension: `customerTransactionSchema` `{ id, type, status, amount, currency, description:string|null, createdAt }`; `customerDetailSchema` gains `transactions: z.array(customerTransactionSchema)`.
  - `domainErrorCodeSchema` gains `"unknown_payment_intent" | "unknown_transaction" | "unknown_event" | "unknown_webhook_endpoint" | "unknown_webhook_delivery"`; `DOMAIN_ERROR_STATUS` maps each to 404.
  - `domainOpSchema` gains `"payment_intents.list" | "payment_intents.get" | "transactions.list" | "transactions.get" | "events.list" | "events.get" | "webhook_endpoints.list" | "webhook_endpoints.get" | "webhook_deliveries.get" | "webhook_deliveries.retry"`.
  - `write.ts`: `DomainWriteCallables` gains `webhookDeliveries: { replay: DomainWriteCallable }`; new export `retryWebhookDelivery(api: DomainWriteCallables, deliveryId: string): Promise<DeliverySummary>` — invokes `api.webhookDeliveries.replay({ params: { id: deliveryId } })`, maps the answer through a local `deliveryFrom(value: unknown): DeliverySummary` (same shape checks as `customerFrom`: object + string `id` + the summary fields; anything else is `write_failed` via `toDomainError`), 404 `not found` in the callable's message maps to `unknown_webhook_delivery` exactly the way `updateCustomer` maps its missing-row case (read that function and mirror it).

- [ ] **Step 1: Write the failing tests.** In `tests/domain-phase3-contract.test.ts`: (a) `paymentIntentIdSchema` accepts `pi_01234567-89ab-cdef-0123-456789abcdef` and rejects `txn_`-prefixed and bare-uuid forms (expect `.success === false`); (b) `decodePaymentIntentListQuery(new URLSearchParams("limit=50&status=FAILED&starting_after=pi_01234567-89ab-cdef-0123-456789abcdef"))` parses to `{ limit: 50, status: "FAILED", startingAfter: "pi_…" }` and rejects `starting_after` + `ending_before` together with message containing `mutually exclusive`; (c) `encodePaymentIntentListQuery({ customer: "cus_…" })` round-trips through decode; (d) a `webhookDeliveryDetailSchema` payload with `headers: {"senly-signature": "t=1,v1=ab"}`, `payload: {id: "evt_…"}`, `statusCode: null`, `responseBody: null` parses, and rejects `statusCode: "200"`; (e) `domainErrorCodeSchema.parse("unknown_webhook_delivery")` succeeds and `DOMAIN_ERROR_STATUS.unknown_webhook_delivery === 404`; (f) `domainOpSchema` rejects `"payment_intents.delete"` (no such op — reads only).
- [ ] **Step 2: Run red.** `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-phase3-contract.test.ts\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh` — note: this file has no DB dependency, so plain `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-phase3-contract.test.ts` also works without Docker. Expected: FAIL (exports do not exist).
- [ ] **Step 3: Implement** contract.ts additions, errors.ts status rows, write.ts `retryWebhookDelivery` + callables type. Doc comments in the file's established voice (why, one line per non-obvious choice; the enums' comment names the Postgres type each mirrors).
- [ ] **Step 4: Run green + types.** Same vitest command → PASS. `bunx tsc -p packages/studio/tsconfig.json --noEmit` → expect errors ONLY in `src/lanes/domain/read.ts`/`index.ts` referencing not-yet-written mappers/routes — there must be none, because this task adds no read-side imports; if tsc is clean, note it. `bunx tsc -p packages/studio/tsconfig.tests.json --noEmit` → clean (the new test file type-checks against the new exports).
- [ ] **Step 5: Lint/format/commit.** `bunx oxfmt packages/studio/src/lanes/domain packages/studio/tests/domain-phase3-contract.test.ts && bunx oxlint packages/studio` (exit 0). Hub `Main` for index granted. `git add packages/studio/src/lanes/domain/contract.ts packages/studio/src/lanes/domain/errors.ts packages/studio/src/lanes/domain/write.ts packages/studio/tests/domain-phase3-contract.test.ts && git commit -m "feat(studio): contract for the phase 3 domain surfaces"`.

### Task 2: System lane — SSE sources, frames, journal fields

**Files:**

- Create: `packages/studio/src/lanes/system/contract.ts`
- Create: `packages/studio/src/lanes/system/stream.ts`
- Create: `packages/studio/src/lanes/system/index.ts`
- Modify: `packages/studio/src/server/journal.ts`
- Modify: `packages/studio/package.json` (add `"@senly/logger": "workspace:*"` to dependencies)
- Test: `packages/studio/tests/system-lane.test.ts` (create)

**Interfaces:**

- Consumes: nothing from Task 1. May import `type { WideEvent } from "evlog"` and `@senly/logger/stream`.
- Produces (Task 5 consumes; Task 6a consumes the contract):
  - `SYSTEM_LANE_BASE = "/api/studio/system"`, `LOGS_STREAM_PATH = SYSTEM_LANE_BASE + "/logs/stream"`, `EVENTS_STREAM_PATH = SYSTEM_LANE_BASE + "/events/stream"`, `STREAM_HEARTBEAT_MS = 15_000`.
  - `logStreamQuerySchema = z.object({ level: z.enum(["debug","info","warn","error"]).optional(), domain: z.string().trim().min(1).optional(), outcome: z.string().trim().min(1).optional(), lastEventId: z.string().trim().min(1).optional() })` + `encodeLogStreamQuery`/`decodeLogStreamQuery` (wire: `level`, `domain`, `outcome`, `last_event_id`).
  - `eventStreamQuerySchema = z.object({ type: z.string().trim().min(1).optional(), objectType: z.string().trim().min(1).optional(), objectId: z.string().trim().min(1).optional() })` + encode/decode (wire: `type`, `object_type`, `object_id`).
  - `streamFrameEventSchema = z.enum(["connected","log","event"])`; `runtimeEventFrameSchema = z.object({ id: z.string(), type: z.string(), timestamp: z.number(), data: z.unknown() })`; `systemErrorCodeSchema = z.enum(["invalid_query","method_not_allowed","no_context"])`; `SYSTEM_ERROR_STATUS: Record<SystemErrorCode, number> = { invalid_query: 400, method_not_allowed: 405, no_context: 501 }`.
  - `stream.ts`: `export const serializeFrame = (frame: { id: string | null; event: "connected" | "log" | "event"; data: unknown }): string` — `"id: <id>\n"` omitted when `id` is null, then `"event: <event>\n"`, then `"data: " + JSON.stringify(data) + "\n\n"`. `export const serializeComment = (text: string): string` → `": " + text + "\n\n"`.
  - `index.ts`: `export type StreamSettler = (info: { events: number; streamMs: number }) => void;` `export type SystemRoute = { method: "GET"; op: "logs.stream" | "events.stream"; path: string; handle(request: IncomingMessage, response: ServerResponse, url: URL, corsOrigin: string | null, settle: StreamSettler): Promise<void> }`; `export type SystemMatch = { ok: true; route: SystemRoute } | { ok: false; reason: "unknown_route" } | { ok: false; reason: "method_not_allowed"; allow: string[] }`; `export const resolveSystemRoute = (routes: SystemRoute[], url: URL, method: string): SystemMatch` (exact path match only); `export const createSystemLane = (input: { ctxPromise: Promise<SystemContext>; logStream?: LogStreamSource }) => { routes: SystemRoute[] }` where `SystemContext = { runtimeEvents: { subscribe(listener: (event: RuntimeEventFrame) => void): () => void } }` and `LogStreamSource = { recent(filter?: (event: Record<string, unknown>) => boolean): Array<Record<string, unknown>>; subscribe(listener: (event: Record<string, unknown>) => void, options?: { filter?: (event: Record<string, unknown>) => boolean }): () => void }` — default `logStream` is the real `@senly/logger/stream` (`{ recent: getRecentLogs, subscribe: subscribeToLogs }`), typed through the structural alias so tests inject fakes.
  - `handle` behavior (both routes): parse the query through the contract — a parse failure answers JSON `{"code":"invalid_query","message":"…"}` at 400 with `content-type: application/json` and the CORS echo, WITHOUT opening a stream. The events route resolves `ctxPromise` first — a rejection answers `{"code":"no_context","message":"the instance's context never booted, so its runtime events cannot be streamed."}` at 501 the same way. Then: `writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no", ...(corsOrigin !== null ? { "access-control-allow-origin": corsOrigin } : {}) })`, `flushHeaders()`, send the `connected` frame (`data: { requestId: null }` may be omitted — send `{ at: new Date().toISOString() }`), then for logs: replay `recent(filter)` records (sliced after `lastEventId` when the header/query id is found among them, else the whole buffer — the SDK route's exact rule) followed by `subscribe`; for events: subscribe only. Every frame the route sends increments the `events` counter — the `connected` sentinel included, comments excluded; a `setInterval(STREAM_HEARTBEAT_MS)` writes `serializeComment("keepalive " + Date.now())`. On `response.on("close")` when `!writableFinished`, or on any `response.write` returning false/throwing: clear the interval, unsubscribe, and call `settle({ events, streamMs: Date.now() - startedAt })` exactly once (a `settled` boolean guard). A normally-ended stream (server `end()`, only used on fatal write error) settles the same way.
  - `journal.ts`: `RpcLane` gains `"system"`; `RpcJournalEntry` gains `streamMs?: number` (`/** Milliseconds a system stream stayed open. Absent unless this line is a stream. */`) and `events?: number` (`/** Frames a system stream delivered — counts only, never frame text. */`).
- [ ] **Step 1: Write failing tests** (`tests/system-lane.test.ts`, no DB): fake `logStream` with a 3-record `recent` and a recorder `subscribe`; fake `ServerResponse` (a minimal `{ writeHead, flushHeaders, write, end, on, writableFinished: false, statusCode: 200 }` harness — collect written strings); fake `settle` recorder. Cases: (a) logs route replays all three then live frames in order — joined output starts with `event: connected`, contains three `event: log` frames, then a fourth when the fake source pushes one; (b) `lastEventId` equal to the 2nd record's id slices to records 3.. only; an unknown id replays everything; (c) `level=error` filter excludes a `{level: "info"}` record from BOTH replay and the live push (the subscribe options filter); (d) a `close` event with `writableFinished === false` calls `settle` once with `events === <frame count>` and `streamMs >= 0`, and a second `close` does not call it again; (e) bad query (`level=verbose`) answers the JSON 400 body verbatim: `{"code":"invalid_query","message":"level: Invalid enum value. Expected 'debug' | 'info' | 'warn' | 'error', received 'verbose'"}` may differ in zod wording — pin `code` and that the body contains `level`; never open the stream (no `writeHead` call); (f) events route with a rejecting `ctxPromise` answers `{"code":"no_context",…}` at 501 and subscribes nothing; (g) `serializeFrame({ id: null, event: "log", data: {a:1} })` is exactly `"event: log\ndata: {\"a\":1}\n\n"`.
- [ ] **Step 2: Run red.** `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/system-lane.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** the three modules + journal/package.json edits. The `@senly/logger` import stays inside `createSystemLane`'s default parameter resolution (module-level import is fine — it is a server-only lane).
- [ ] **Step 4: Run green + types.** vitest → PASS. `bunx tsc -p packages/studio/tsconfig.json --noEmit` (the system lane is self-contained; journal.ts consumers — connector.ts — still compile because the new fields are optional and the lane union only widens) and `-p packages/studio/tsconfig.tests.json --noEmit`.
- [ ] **Step 5: Lint/format/commit.** oxfmt + oxlint exit 0. Index granted, then `git add packages/studio/src/lanes/system packages/studio/src/server/journal.ts packages/studio/package.json packages/studio/tests/system-lane.test.ts && git commit -m "feat(studio): system lane serving sse log and event tails"`.

### Task 3: Fixture seed — ledger entries and refunds

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts`

**Interfaces:**

- Consumes: existing `uuidFor(family, index)`, `iso`, `insertRows`, `SEEDED_TABLES`, the per-intent arrays `intentStatus`/`intentAmount`/`intentCustomer`/`intentCreatedAt` (built by `seedPaymentIntents`).
- Produces: seeded `ledger_entries` and `refunds` rows such that the Transaction detail's Ledger Entries card and the PaymentIntent detail's Refunds list have data in every fixture run; `SEEDED_TABLES` gains `"refunds"` and `"ledger_entries"` (insert order: refunds after `seedTransactions`, ledger last, before `analyze`).

- [ ] **Step 1: Read the two DDL blocks** in `packages/senly/tests/support/schema.pg.sql` — `create table "refunds"` (find it; note every NOT NULL column) and `ledger_entries` (lines ~1099-1113: `id, entry_group_id, account (ledger_account), direction (ledger_direction), amount int > 0, currency (currency_type default 'KES'), source_type varchar(50), source_id varchar(255), transaction_id uuid null, description text null, created_at`). Enum members: `ledger_account = MPESA_CLEARING|CUSTOMER_RECEIVABLE|REVENUE|REFUNDS_PAYABLE|CREDITS_LIABILITY|VAT_PAYABLE`; `ledger_direction = DEBIT|CREDIT`; `refund_status = PENDING|PROCESSING|SUCCEEDED|FAILED|CANCELED`.
- [ ] **Step 2: Implement `seedRefunds`** — for every `i % 10 === 9` intent (the same intents whose transaction is the half-amount REFUND): one refunds row, `uuidFor(12, i)` family constant `REFUND = 12`, `payment_intent_id = uuidFor(PAYMENT_INTENT, i)`, `customer_id = uuidFor(CUSTOMER, intentCustomer[i])`, `transaction_id = uuidFor(TRANSACTION, i)`, `amount` = the refund transaction's amount (`Math.max(100, Math.floor(intentAmount[i] / 2))`), `currency 'KES'`, `status 'SUCCEEDED'`, `reason 'REQUESTED_BY_CUSTOMER'`, provider fields mirroring the transaction's (`payment_provider 'DARAJA'`, `provider_reference` from the transaction's `DAR…` value), timestamps from `intentCreatedAt[i] + 300_000`. Columns read from the DDL — do not guess names.
- [ ] **Step 3: Implement `seedLedgerEntries`** — family `LEDGER = 11`. For each transaction `i` whose status is `COMPLETED`: one balanced group `uuidFor(LEDGER, i)` with legs — PAYMENT type: `('MPESA_CLEARING','DEBIT',amount)` + `('REVENUE','CREDIT',amount)`; REFUND type: `('REFUNDS_PAYABLE','DEBIT',amount)` + `('MPESA_CLEARING','CREDIT',amount)` — each leg `source_type 'payment_intent'` / `'refund'` matching the transaction type, `source_id = uuidFor(PAYMENT_INTENT, i)` or `uuidFor(REFUND, i)`, `transaction_id = uuidFor(TRANSACTION, i)`, `currency 'KES'`, `created_at = iso(intentCreatedAt[i] + 200_000)`. The conservation job (`checkLedgerConservation`) sums DEBIT vs CREDIT per group — every group MUST balance (same amount both legs).
- [ ] **Step 4: Wire into `main()`** after `seedTransactions()` and add both tables to `SEEDED_TABLES`. Run: `printf 'cd apps/studio-fixture && bun run up && bun run seed\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh`. Expected tail: the seeded-rows table now lists `refunds` (6) and `ledger_entries` (116) beside the existing ten — every count matches the arithmetic above (COMPLETED transactions = SUCCEEDED + settled-PROCESSING intents + completed refunds; compute and state the expected number in your report). Then verify balance: `printf 'cd apps/studio-fixture && bun src/verify.ts\n'` — NO such script exists; instead run a one-off `docker exec` psql (find the container name from `apps/studio-fixture/src/containers.ts`) with `select entry_group_id, sum(case when direction='DEBIT' then amount else -amount end) as net from ledger_entries group by 1 having sum(case when direction='DEBIT' then amount else -amount end) <> 0;` — Expected: 0 rows.
- [ ] **Step 5: Commit.** Index granted, then `git add apps/studio-fixture/src/seed.ts && git commit -m "test(studio-fixture): seed ledger entries and refunds"`.

---

## Wave 2 — reads, connector, UI foundation (Tasks 4-6, parallel)

Wave contract: Task 4 owns `read.ts` + its test; Task 5 owns `connector.ts` + `launch.ts` + its test; Task 6a owns `ui/src/lib/**` + its tests; Task 6b owns `ui/src/router.tsx`, `router-root.tsx`, `routes/domain.css` and every existing customers-file import update. Disjoint, with ONE ordering rule inside the wave: Task 6b commits after Task 6a (6b repoints customers imports at `lib/domain-format.ts`, which 6a creates — dispatch 6a first or hold 6b's commit until 6a has landed; Main sequences the two commits).

### Task 4: Domain reads — five resources

**Files:**

- Modify: `packages/studio/src/lanes/domain/read.ts`
- Test: `packages/studio/tests/domain-reads-phase3.test.ts` (create, Docker-gated)

**Interfaces:**

- Consumes: Task 1's schemas/types; the pg-harness conventions of `tests/domain-lane.test.ts` (`createTestDatabase`, `createTestRedis`, `createSenly` boot, `integrationUnavailableReason`).
- Produces (Task 14's routes consume): `readPaymentIntents(ctx, query): Promise<PaymentIntentList>`; `readPaymentIntentDetail(ctx, intentId): Promise<PaymentIntentDetail>`; `readTransactions(ctx, query): Promise<TransactionList>`; `readTransactionDetail(ctx, transactionId): Promise<TransactionDetail>`; `readEvents(ctx, query): Promise<EventList>`; `readEventDetail(ctx, eventId): Promise<EventDetail>`; `readWebhookEndpoints(ctx, query): Promise<WebhookEndpointList>`; `readWebhookEndpointDetail(ctx, endpointId): Promise<WebhookEndpointDetail>`; `readWebhookDeliveries(ctx, query): Promise<DeliveryList>`; `readWebhookDeliveryDetail(ctx, deliveryId): Promise<WebhookDeliveryDetail>`; and `readCustomerDetail` gains its `transactions` list. Mappers `toPaymentIntentSummary`/`toTransactionSummary`/`toEventSummary`/`toDeliverySummary`/`toEndpointSummary`/`toLedgerEntry`/`toCustomerTransaction` (exported like `toCustomerSummary` — Task 1's write.ts may already import nothing new; if `write.ts` needs `toDeliverySummary` for its `deliveryFrom`, note it in the report and Task 14 resolves the import at route time — do NOT edit write.ts).
- `DomainContext.internalAdapter` widening (structural, same style as today): add `findPaymentIntentById(intentId: string): Promise<SdkPaymentIntentFull | null>`; `listPaymentIntents(limit?: number, startingAfter?: string, endingBefore?: string, where?: { customer_id?: string; status?: string }): Promise<SdkList<SdkPaymentIntentFull>>` (widen the EXISTING declaration's where type — the method is already declared for the customer detail); `findTransactionById(transactionId: string): Promise<SdkTransactionFull | null>`; `listTransactions(limit?: number, startingAfter?: string, endingBefore?: string, where?: { customer_id?: string; status?: string; type?: string }): Promise<SdkList<SdkTransactionFull>>`; `findTransactionsByPaymentIntent(paymentIntentId: string): Promise<SdkTransactionFull[]>`; `findRefundsByPaymentIntent(paymentIntentId: string): Promise<SdkRefund[]>`; `findEventById(eventId: string): Promise<SdkEventFull | null>`; `listEvents(limit?: number, startingAfter?: string, endingBefore?: string, where?: { type?: string; object_type?: string; object_id?: string }): Promise<SdkList<SdkEventFull>>`; `findWebhookEndpointById(endpointId: string): Promise<SdkWebhookEndpoint | null>`; `listWebhookEndpoints(limit?: number, startingAfter?: string, endingBefore?: string, where?: { is_active?: boolean }): Promise<SdkList<SdkWebhookEndpoint>>`; `findWebhookDeliveryById(deliveryId: string): Promise<SdkWebhookDeliveryFull | null>`; `listWebhookDeliveries(limit?: number, startingAfter?: string, endingBefore?: string, where?: { endpoint_id?: string; event_id?: string; status?: string }): Promise<SdkList<SdkWebhookDeliveryFull>>`; `findWebhookDeliveriesByEvent(eventId: string): Promise<SdkWebhookDeliveryFull[]>`. All verified against `packages/senly/src/types/context/index.ts` (lines ~494-1786) and `db/adapters/internal-adapter.ts`.
- `DomainContext.adapter.findMany` becomes two overloads: the existing `model: "customers"` one, and `findMany(data: { model: "ledger_entries"; where?: DomainWhere[]; limit?: number; sortBy?: { field: string; direction: "asc" | "desc" } }): Promise<Array<Partial<LedgerEntryRow>>>` with `LedgerEntryRow = { id: string; entry_group_id: string; account: string; direction: string; amount: number; currency: string; source_type: string; source_id: string; transaction_id: string | null; description: string | null; created_at: Date }` (the drizzle row-type caveat comment on `CustomerRow` applies verbatim — copy its reasoning).
- Local SDK row types follow the `SdkCustomer` house pattern (only the fields the mappers read, timestamps unix seconds, a comment saying so).

Read rules to implement:

- Each `read<X>Detail` validates the id against Task 1's id schema FIRST — a malformed id throws `StudioDomainError("unknown_<resource>", "\"<id>\" is not a <resource> id.")` — then the finder; `null` throws `unknown_<resource>` with the "no … on this instance" sentence (mirror `readCustomerDetail`'s two branches exactly).
- Lists forward `limit`/cursors/filters to the adapter method verbatim (the adapter layer strips prefixes on `id`/`*_id` values — `db/utils/index.ts` `stripWhereIds` — do not re-strip cursors; DO strip when building raw where clauses yourself, i.e. the ledger read's `transaction_id` takes the bare uuid via the existing prefix-slice pattern from `searchCustomers`).
- Intent detail: `events` via `listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, { object_type: "payment_intent", object_id: physicalId })`; `transactions` via `findTransactionsByPaymentIntent(physicalId)` capped at `DETAIL_RELATED_LIMIT`; `refunds` via `findRefundsByPaymentIntent(physicalId)` capped the same. `physicalId` strips the `pi_` prefix (the `CUSTOMER_ID_PREFIX` slice pattern, per-resource constants).
- Transaction detail: `ledger` via `adapter.findMany({ model: "ledger_entries", where: [{ field: "transaction_id", value: physicalTxnId }] })`, sorted by `entry_group_id` then `created_at` in the mapper's consumer (sort in the lane: `sortBy: { field: "entry_group_id", direction: "asc" }`).
- Event detail: `deliveries` via `findWebhookDeliveriesByEvent(physicalId)` (unpaged, no cap — fan-out is endpoint-count-bounded).
- Delivery detail resolves the delivery first, then `findEventById(delivery.event_id)` and `findWebhookEndpointById(delivery.endpoint_id)` in parallel — both are already prefixed in the SDK response (`webhookDeliveryResponse` `addPrefix`es them); a missing event/endpoint serializes as `null`-summary fields rather than failing the page (a deleted endpoint must not 404 its own deliveries) — schema note: use `.nullable()` on `event`/`endpoint` in the DETAIL SCHEMA if you find Task 1 declared them non-null; that is a Task 1 schema bug — fix the schema in YOUR task only if tests force it and say so in the report (preferred: report it, Main arbitrates).

- [ ] **Step 1: Write failing tests** (Docker-gated; harness boots real Postgres + Redis + `createSenly` exactly like `tests/domain-lane.test.ts` — copy its `beforeAll`/`afterAll` and its explicit-SQL seeding style): seed 3 customers via `internalAdapter.createCustomer`, 4 payment intents (statuses SUCCEEDED, FAILED, PROCESSING, REQUIRES_CONFIRMATION) + 4 transactions (one REFUND) + 2 ledger groups + 1 event (`payment_intent.succeeded`, `object_id` = intent 0's uuid) + 1 endpoint + 2 deliveries (SUCCEEDED with code 200/body `"{"received":true}"`/30ms, FAILED with code 502/error) with explicit SQL. Cases: (a) `readPaymentIntents` with `status: "FAILED"` returns exactly the failed intent, `hasMore === false`; (b) cursor walk: first page limit 2, `hasMore === true`, `endingBefore: <last id>` returns the next older row; (c) `readPaymentIntentDetail` returns `events[0].type === "payment_intent.succeeded"`, `transactions` capped at 10 with the intent's transaction present, `refunds.length === 0` (none seeded for it); (d) `readTransactionDetail` returns `ledger` rows whose `entryGroupId` values form 1 group of 2 legs, `direction` values `["DEBIT","CREDIT"]`, amounts equal; (e) `readTransactionDetail("txn_not-a-uuid")` throws `unknown_transaction` (code assert); a well-formed missing id throws it too; (f) `readEventDetail` returns the event's 2 deliveries with `statusCode` 200/502 and `attempts` as seeded; (g) `readWebhookEndpoints` with `active: true` excludes a seeded inactive endpoint; (h) `readWebhookDeliveries` with `endpointId` returns only that endpoint's rows, newest first (seed `created_at` 1s apart, assert order); (i) `readWebhookDeliveryDetail` carries `event.id` prefixed `evt_` and `endpoint.id` prefixed `we_`, plus `delivery.headers` and `delivery.payload` parsed as records; (j) `readCustomerDetail` now includes `transactions` (newest-first, capped 10).
- [ ] **Step 2: Run red under Docker.** `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-phase3.test.ts\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh` — tell Main before/after. Expected: FAIL (exports missing).
- [ ] **Step 3: Implement** the reads, mappers, type widenings. One `isoFromUnix` reuse; no new helpers beyond the per-resource `physicalId` slicers.
- [ ] **Step 4: Run green + types.** Same command → all PASS, 0 skipped. `bunx tsc -p packages/studio/tsconfig.json --noEmit` — expect errors confined to `index.ts` (lane methods/routes are Task 14's); none elsewhere.
- [ ] **Step 5: Lint/format/commit.** oxfmt, oxlint exit 0. Index granted, then `git add packages/studio/src/lanes/domain/read.ts packages/studio/tests/domain-reads-phase3.test.ts && git commit -m "feat(studio): read intents, transactions, events and deliveries"`.

### Task 5: Connector — system branch, launch wiring, stream journal

**Files:**

- Modify: `packages/studio/src/server/connector.ts`
- Modify: `packages/studio/src/server/launch.ts`
- Test: `packages/studio/tests/system-routes.test.ts` (create)

**Interfaces:**

- Consumes: Task 2's `createSystemLane`, `resolveSystemRoute`, `SYSTEM_LANE_BASE`, `SystemRoute`, `StreamSettler`; existing `createStudioGuard`, `respond`, `classifyRpc`, `writeProgress`/`runSettlement` WeakMaps.
- Produces: `startStudioConnector` options gain `system?: { routes: SystemRoute[] } | undefined` (absent → 501 `no_context`-style refusal on system paths — body `{"code":"no_context","message":"this connector was started without a system lane, so nothing can be streamed."}`); `HandleContext.system`; `launchStudio` builds `const system = createSystemLane({ ctxPromise: instance.$context ?? Promise.reject(new StudioInstanceError(...)) })` (same degrade pattern as `reference`/`domainLane`) and passes it. `launch.ts` imports the new lane; `StudioSession` is unchanged.

Implementation notes:

- Branch in `handle()` BEFORE the generic `/api` 404: `url.pathname.startsWith(`${SYSTEM_LANE_BASE}/`)` (the two exact paths are inside the prefix) → `void serveSystem(request, response, url, ctx, corsOrigin)`.
- `serveSystem`: guard (`authorize` — a 401/403 answers JSON via `respond`, never a stream); `ctx.system === null` → the 501 body; `resolveSystemRoute` → 404 `{"code":"unknown_route",…}` / 405 with `allow: GET` (JSON, headers echoing CORS); then build the settle bridge and call `route.handle(request, response, url, corsOrigin, settle)` where `settle(info)` sets BOTH `streamProgress.set(response, info)` (a new `WeakMap<ServerResponse, Pick<RpcJournalEntry, "streamMs" | "events">>` beside `writeProgress`) and resolves a `Promise.withResolvers<void>()` registered as `streamSettlement.set(response, …)` — registered synchronously BEFORE `handle` is awaited, so a client that vanishes on the first frame still finds a settlement to wait on (the DML `runSettlement` precedent, verbatim reasoning).
- `classifyRpc`: inside the system-prefix branch, match via `resolveSystemRoute` to name `logs.stream`/`events.stream`, else `"unknown"` — the domain branch's discipline copied.
- Journal hook (`handle()`'s `response.on("close")`): keep the existing shape, inserting one branch — `if (!response.writableFinished) { const stream = streamSettlement.get(response); if (stream !== undefined) { void stream.then(() => record(200)); return; } }` before the existing `record(499, runSettlement.get(response))`; and the entry merge reads `writeProgress.get(response) ?? streamProgress.get(response)`. A stream's client hang-up is its normal end — 200 with counts, never 499; a death before headers (no settlement) keeps 499. The `record(200)` uses the literal 200 because an opened stream always wrote 200.
- CORS preflight needs nothing new: `CORS_HEADERS` already allows GET and `x-studio-token`.

- [ ] **Step 1: Write failing tests** (`tests/system-routes.test.ts`, no DB): boot `startStudioConnector` on a free port (`tests/support/free-port` `bootOnFreePort` — read its use in `connector.test.ts` first) with a token, a handshake, and a system lane built over a FAKE context (`ctxPromise: Promise.resolve({ runtimeEvents: fakeBus })`, `logStream: fakeLogs`) — plus a journal (`createRpcJournal({ root: <tmp dir via fs.mkdtempSync> })`). Cases: (a) no token → 401 JSON, journal line `lane: "system"`, `op: "logs.stream"`, `status: 401`, `outcome: "error"`; (b) `POST` the logs path → 405 with `allow: GET` header; (c) unknown system path → 404 `unknown_route`; (d) `GET …/logs/stream` with token + `accept: text/event-stream`: read the body via `fetch`'s `response.body` reader until the `connected` frame arrives, then push one record through the fake source, read one `event: log` frame, then abort the fetch — after a tick, the journal file's LAST line is `{"…,"lane":"system","op":"logs.stream","actor":"studio:dev","outcome":"ok","status":200,…,"streamMs":<number>,"events":2}` — assert every field and that `events === 2` (connected + one log; count ONLY `log`/`event` frames if you design it so — pick one rule in Task 2 and pin the same number here); (e) `GET …/events/stream` against a lane whose `ctxPromise` rejects → 501 JSON `no_context`; (f) a bare connector (no `system` passed) → 501 on both paths; (g) `last-event-id` request header is forwarded: fake `recent` returns 3 records whose ids are known; send `last-event-id: <id2>`; the stream's replay section contains record 3 only.
- [ ] **Step 2: Run red.** `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/system-routes.test.ts` → FAIL.
- [ ] **Step 3: Implement** the branch, settle bridge, journal hook change, launch wiring. Do not touch `serveDomain`/`serveDatabase`/`serveReference` beyond the hook's shared lines.
- [ ] **Step 4: Run green + types + neighbors.** vitest PASS; `bunx tsc -p packages/studio/tsconfig.json --noEmit`; ALSO run `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/connector.test.ts tests/journal.test.ts` (if the latter exists under another name, run the connector suite) — the existing one-line-per-rpc and abandonment tests must stay green unchanged.
- [ ] **Step 5: Lint/format/commit.** oxfmt, oxlint. Index granted, then `git add packages/studio/src/server/connector.ts packages/studio/src/server/launch.ts packages/studio/tests/system-routes.test.ts && git commit -m "feat(studio): stream sse tails through the connector"`.

### Task 6a: UI foundation — clients, hooks, SSE parser

**Files:**

- Create: `packages/studio/ui/src/lib/system-client.ts`
- Modify: `packages/studio/ui/src/lib/domain-client.ts`
- Modify: `packages/studio/ui/src/lib/queries.ts`
- Modify: `packages/studio/ui/src/lib/domain-errors.ts`
- Create: `packages/studio/ui/src/lib/domain-format.ts` (the generic formatters — see Task 6b for the customers-side split; this task creates the lib module, 6b repoints customers imports)
- Test: `packages/studio/ui/tests/system-client.test.ts` (create), `packages/studio/ui/tests/domain-client-phase3.test.ts` (create)

**Interfaces:**

- Consumes: Task 1's contract exports (via `../../../src/lanes/domain/contract`), Task 2's system contract exports (via `../../../src/lanes/system/contract`), existing `createDomainClient`/`DomainLaneError`/`ConnectorError`/`studioQueryKeys`.
- Produces (Tasks 7-11 consume):
  - `domain-format.ts`: `formatDate(iso)`, `formatDateTime(iso)`, `formatMoney(amount: number, currency: string)`, `orDash(value: string | null | undefined)`, `statusTone(status: string)` — moved verbatim from `routes/customers/format.ts` (Task 6b removes them there; both tasks keep the repo compiling because 6b lands in the same wave and customers files are 6b's — if 6b has not landed when you type-check, `routes/customers/format.ts` still holds its own copies and nothing breaks: the lib module is additive).
  - `domain-client.ts` `DomainClient` gains: `listPaymentIntents(query: PaymentIntentListQueryInput): Promise<PaymentIntentList>`; `getPaymentIntent(id: string): Promise<PaymentIntentDetail>`; `listTransactions(query)`, `getTransaction(id)`; `listEvents(query)`, `getEvent(id)`; `listWebhookEndpoints(query)`, `getWebhookEndpoint(id)`; `listWebhookDeliveries(query)`, `getWebhookDelivery(id)`; `retryWebhookDelivery(id: string): Promise<DeliverySummary>` (POST `${DOMAIN_LANE_BASE}/webhook-deliveries/${encodeURIComponent(id)}/retry`, empty body, 200). Each parses through Task 1's schema exactly like the customer methods parse theirs.
  - `queries.ts`: `studioQueryKeys.domain` grows leaves `paymentIntents`, `paymentIntent(id)`, `transactions`, `transaction(id)`, `events`, `event(id)`, `webhookEndpoints`, `webhookEndpoint(id)`, `deliveries`, `delivery(id)`; hooks `usePaymentIntentList(client, query)`, `usePaymentIntent`, `useTransactionList`, `useTransaction`, `useEventList`, `useEvent`, `useWebhookEndpointList`, `useWebhookEndpoint`, `useDeliveryList`, `useDelivery`, and `useRetryDelivery(client)` — a mutation that invalidates `studioQueryKeys.domain.all` (the established root drop) and returns `DeliverySummary`.
  - `system-client.ts`: `export type SseFrame = { id: string | null; event: string; data: unknown }`; `export const createSseParser = (): { write(chunk: string): SseFrame[] }` — stateful assembler: buffers partial lines across chunks, ignores lines starting with `:`, joins multi-line `data:` with `\n`, emits a frame on each blank line, handles `\r\n`; `export const nextBackoffMs = (attempt: number): number` — `Math.min(250 * 2 ** attempt, 5_000)`; `export const appendCapped = <T>(rows: T[], row: T, cap: number): T[]` — push-at-end, drop-from-front past cap, NEW ARRAY (reducer-safe); `export const openSystemStream = (input: { baseUrl: string; token: string; path: string; query: string; lastEventId?: string | undefined; signal: AbortSignal; onFrame: (frame: SseFrame) => void; onOpen: () => void }): { close(): void; done: Promise<"closed" | { error: ConnectorError }> }` — fetch with headers `{ "x-studio-token": token, accept: "text/event-stream", ...(lastEventId !== undefined ? { "last-event-id": lastEventId } : {}) }`; maps 401→`ConnectorError("unauthorized", …)`, 403→`forbidden`, other !ok→`protocol` (read `lib/connector.ts`'s request mapper and mirror its sentences); on ok calls `onOpen()` and pumps `response.body.getReader()` through a `TextDecoder` into the parser, tracking the last seen frame id; `close()` aborts the controller; `done` settles `"closed"` on a clean stream end, `{ error }` on transport failure.
  - `queries.ts` stream hooks: `export type StreamState = "connecting" | "open" | "reconnecting"`; `export const LOG_ROWS_MAX = 500`; `export const LIVE_EVENTS_MAX = 50`; `useLogStream(query: LogStreamQueryInput, enabled: boolean): { state: StreamState; rows: Array<Record<string, unknown>>; lastEventId: string | null; retry(): void; clear(): void }` and `useEventTail(query: EventStreamQueryInput, enabled: boolean): { state: StreamState; events: RuntimeEventFrame[]; clear(): void }` — both built on a shared internal effect: open → on frame append via `appendCapped` → on done-with-error or done-while-enabled schedule reopen after `nextBackoffMs(attempt++)` carrying `lastEventId` (reset attempt on any frame); query-object identity change closes and reopens with the new query (encode via Task 2's `encodeLogStreamQuery`/`encodeEventStreamQuery`); abort on unmount or `enabled` false. `useLogStream` uses the session's `client.baseUrl` + `pairing.token` via `useSession()` exactly as `useDomainClient` does.
  - `domain-errors.ts`: `LANE_COPY` gains the five `unknown_*` codes (title "No such payment intent" / "No such transaction" / "No such event" / "No such webhook endpoint" / "No such webhook delivery"; body shape mirroring `unknown_customer`'s: "This instance has no <resource> with that id. It may have been deleted, or the id may belong to another environment.").

- [ ] **Step 1: Write failing tests.** `system-client.test.ts`: (a) `createSseParser().write("id: a\nevent: log\ndata: {\"x\":1}\n\n")` returns one frame `{id: "a", event: "log", data: {x: 1}}`; (b) a frame split across three `write` calls (`"id: b"`, `"\nevent: event\ndata: [1,"`, `"2]\n\n"`) still yields exactly one frame with `data: [1, 2]`; (c) `": keepalive 99\n\n"` yields nothing; (d) `id` absent → `frame.id === null`; `\r\n` line endings parse; (e) `nextBackoffMs(0) === 250`, `nextBackoffMs(3) === 2000`, `nextBackoffMs(9) === 5000`; (f) `appendCapped([1,2], 3, 2)` → `[2,3]` and does not mutate the input. `domain-client-phase3.test.ts`: fake `fetch` returning canned Task 1-shaped payloads — `listPaymentIntents` parses and returns them; a 404 body `{code: "unknown_payment_intent", message: "…"}` rejects with `DomainLaneError` whose `code` is `unknown_payment_intent`; `retryWebhookDelivery` sends POST to `/api/studio/domain/webhook-deliveries/whd_%2D…/retry`-shaped path (assert the method and that the path ends `/retry`), and a 403 `read_only` body rejects with `DomainLaneError`.
- [ ] **Step 2: Run red.** `cd packages/studio/ui && bunx vitest run --config ../../vitest.config.ts tests/system-client.test.ts tests/domain-client-phase3.test.ts` (match however `ui/tests` is invoked today — read `packages/studio/package.json` and an existing ui test's runner; the repo-root vitest config covers it). Expected: FAIL.
- [ ] **Step 3: Implement.** Follow `domain-client.ts`'s existing request loop verbatim for the new methods (same error mapping, same parse discipline).
- [ ] **Step 4: Run green + types.** vitest PASS; `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`.
- [ ] **Step 5: Lint/format/commit.** oxfmt, oxlint. Index granted, then `git add packages/studio/ui/src/lib/system-client.ts packages/studio/ui/src/lib/domain-client.ts packages/studio/ui/src/lib/queries.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/ui/src/lib/domain-format.ts packages/studio/ui/tests/system-client.test.ts packages/studio/ui/tests/domain-client-phase3.test.ts && git commit -m "feat(studio): ui clients and sse stream plumbing for phase 3"`.

### Task 6b: UI foundation — router root, shared css, format split

**Files:**

- Create: `packages/studio/ui/src/router-root.tsx`
- Modify: `packages/studio/ui/src/router.tsx`
- Create: `packages/studio/ui/src/routes/domain.css` (moved from `routes/customers/domain.css` — `git mv`)
- Modify: `packages/studio/ui/src/routes/customers/format.ts`
- Modify: every file under `packages/studio/ui/src/routes/customers/` and `packages/studio/ui/tests/` that imports `./format`, `./domain.css` or `../customers/format` (find them: `grep -rn "customers/format\|/format\|domain.css" packages/studio/ui/src/routes/customers packages/studio/ui/tests` — the exact set is yours to own in this wave)

**Interfaces:**

- Consumes: nothing new.
- Produces (Tasks 7-12 consume): `export const rootRoute` from `ui/src/router-root.tsx` (the `createRootRoute({ component: () => (<NuqsAdapter><RootLayout /></NuqsAdapter>) })` value moved out of `router.tsx` unchanged, with its import block); `router.tsx` imports it and keeps everything else (`parseStudioSearch`, `stringifyStudioSearch`, `createStudioRouter`, the `declare module` registration, the customers/database routes) exactly as today; `routes/domain.css` is the customers `domain.css` content unchanged at its new path; `lib/domain-format.ts` (created by Task 6a) holds the generic formatters; `routes/customers/format.ts` keeps ONLY `customerName` (+ its name-parts helper) and re-exports nothing.
- Why: five parallel page tasks each need `rootRoute` and the shared domain styles without touching `router.tsx` or another task's directory; a route-definition module per resource directory is the pattern that makes the file sets disjoint. New pages use their own route object's hooks (`paymentIntentsListRoute.useSearch()` etc.) — `getRouteApi` stays valid where it already exists, and this split is recorded in the design doc.

- [ ] **Step 1: Extract.** Move `rootRoute` (with `NuqsAdapter`/`RootLayout` imports) to `router-root.tsx`; `router.tsx` does `import { rootRoute } from "./router-root"`. `git mv packages/studio/ui/src/routes/customers/domain.css packages/studio/ui/src/routes/domain.css`. Update every `import "./domain.css"` in customers files to `import "../domain.css"`.
- [ ] **Step 2: Split format.** Delete `formatDate`/`formatDateTime`/`formatMoney`/`orDash`/`statusTone` from `routes/customers/format.ts` (Task 6a's `lib/domain-format.ts` now owns them); update customers files and any ui test that imported them from `routes/customers/format` to import from `../../lib/domain-format` (tests: `../../../lib/domain-format` — check the relative depth per file). `customerName` stays.
- [ ] **Step 3: Verify nothing moved semantically.** `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` clean; `cd packages/studio/ui && bunx vitest run --config ../../vitest.config.ts tests` — every existing ui test PASSES unchanged (this task must not change behavior; a failing test here means a wrong import path, not a test problem).
- [ ] **Step 4: Lint/format/commit.** oxfmt, oxlint. Index granted, then `git add packages/studio/ui/src/router-root.tsx packages/studio/ui/src/router.tsx packages/studio/ui/src/routes/domain.css packages/studio/ui/src/routes/customers packages/studio/ui/tests && git commit -m "refactor(studio): share the domain stylesheet and route root across pages"`.

---

## Wave 3 — pages (Tasks 7-11, parallel)

Wave contract: each task owns exactly its route directory (`ui/src/routes/<dir>/`) plus one new ui test file. All shared imports (`lib/*`, `router-root`, `routes/domain.css`) are read-only consumers of Wave 2. Pages import styles as `import "../domain.css"`. Route-definition modules live in each directory as `route.ts`, importing `rootRoute` from `"../../router-root"`; pages use their own route objects' `.useSearch()`/`.useParams()`/`.useNavigate()` — NOT `getRouteApi` (the route ids do not exist in the registered tree until Task 12; this is the pattern that lets this wave be parallel). Every page: `DomainErrorPanel` for read failures, skeletons while loading, disabled-never-hidden affordances, `formatMoney` for minor-unit amounts with the currency code beside, badges via `statusTone`.

### Task 7: Payment Intents pages

**Files:**

- Create: `packages/studio/ui/src/routes/payment-intents/route.ts`, `list.tsx`, `detail.tsx`, `search.ts`
- Test: `packages/studio/ui/tests/payment-intents-page.test.ts`

**Interfaces:**

- Consumes: `usePaymentIntentList`, `usePaymentIntent`, `useDomainClient`, `DomainErrorPanel` (`../customers/errors`), `formatDate`/`formatDateTime`/`formatMoney`/`orDash`/`statusTone` (`../../lib/domain-format`), `paymentIntentListQuerySchema` + `encodePaymentIntentListQuery`/`decodePaymentIntentListQuery` (Task 1's exact names), `Link` from `@tanstack/react-router`, `rootRoute`.
- Produces: `paymentIntentsRoute` (path `/payment-intents`), `paymentIntentsListRoute` (path `/`, `validateSearch` → `paymentIntentsSearchSchema`), `paymentIntentDetailRoute` (path `$id`) exported from `route.ts`; page components `PaymentIntentsListPage`, `PaymentIntentDetailPage`. `search.ts` exports `paymentIntentsSearchSchema` (nuqs-typed mirror of the list query, same self-healing `parse` approach as `customers/search.ts`'s `customersSearchSchema` — read it first and copy the pattern), `initialPaymentIntentsSearch()`, `paymentIntentQueryFromSearch`.

Steps (one blend per house style; each page task follows the same rhythm — write the search-module test red, implement search.ts, write the page, type-check, browser-verify later at Task 15):

- [ ] **Step 1: Failing search tests**: `encode`/`decode` round-trip incl. `status` + cursor; hand-edited `?limit=abc&status=WEIRD` self-heals to defaults (the customers behavior) or is clamped — pin whichever `customersSearchSchema` does by reading it, and match.
- [ ] **Step 2: Implement `search.ts`**, run green.
- [ ] **Step 3: `route.ts` + `list.tsx`** — columns `Payment intent (id), Status, Customer, Amount, Provider, Created`; status `<Select>` filter (blank = all, options from `paymentIntentStatusSchema.options`); a customer filter chip rendered when `customer` is in the search (set by the customer detail's "View all" future link — render the `cus_…` id with an X to clear); cursor Prev/Next exactly like the customers list (Newer/Older with `endingBefore`/cursor-stack semantics per the contract's doc comment — copy `customers/list.tsx`'s paging block); rows link to `/payment-intents/$id`.
- [ ] **Step 4: `detail.tsx`** — header: amount (money), status badge, customer `Link to="/customers/$id"`, `IdChip`-style copy chip (copy the `useCopy` helper locally or import it if Task 13 has not landed — it is defined inline in `customers/detail.tsx`; duplicate it as a local helper `useCopy` in this file with a comment naming its origin, since importing across route dirs couples tasks); Details card fields: Provider, Phone, Description, Idempotency key, Provider transaction id, Completed at, Canceled at, `last_error` rendered when present as `code: message` from its JSON, Metadata via `JsonCode`; Timeline card: event rows (`type`, `formatDateTime(createdAt)`, `apiVersion`) linking to `/events/$id`; Transactions related table (id link to `/transactions/$id`, type, status, amount, created) and Refunds related table (id, status, amount, reason, created) both with the capped-count header and the honest empty state ("No refunds on this instance for this intent."); "Open in database" link to `/database/payment_intents` filtered `id eq <physical uuid>` (the `RowLink` pattern).
- [ ] **Step 5: Types, lint, commit.** `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`; ui tests green; oxfmt/oxlint; index granted; `git add packages/studio/ui/src/routes/payment-intents packages/studio/ui/tests/payment-intents-page.test.ts && git commit -m "feat(studio): payment intent list and detail pages"`.

### Task 8: Transactions pages

**Files:**

- Create: `packages/studio/ui/src/routes/transactions/route.ts`, `list.tsx`, `detail.tsx`, `search.ts`
- Test: `packages/studio/ui/tests/transactions-page.test.ts`

**Interfaces:**

- Consumes: as Task 7 plus `transactionListQuerySchema` family; `ledgerEntrySchema` type.
- Produces: `transactionsRoute`/`transactionsListRoute`/`transactionDetailRoute`, `TransactionsListPage`, `TransactionDetailPage`, `transactionsSearchSchema`/`initialTransactionsSearch()`.
- [ ] **Step 1: Failing search tests** (round-trip `status` + `type` + cursor; mutual exclusion surfaces as self-heal).
- [ ] **Step 2: `search.ts`** green.
- [ ] **Step 3: `list.tsx`** — columns `Transaction, Type, Status, Customer, Payment intent, Amount, Provider, Created`; Type and Status selects (`transactionTypeSchema.options`, `transactionStatusSchema.options`); intent cell links to `/payment-intents/$id`; cursor paging.
- [ ] **Step 4: `detail.tsx`** — Details card (Provider reference, Provider metadata JSON, Description, Metadata JSON, Created/Updated) + Ledger Entries card: group rows by `entryGroupId` (pure helper `groupLedgerEntries(entries): Array<{ entryGroupId: string; legs: LedgerEntry[] }>` exported from `search.ts`'s sibling `view.ts`? — NO new file beyond the four listed: put the pure helper in `search.ts` beside the schema, tested there); each group renders a header (`entry group <last-8-chars>`, `2 entries`, `balanced` chip computed as `sum(±amount) === 0` — display only, comment says the writer owns the invariant) and leg rows (account, direction badge DEBIT/CREDIT, money, source). Empty state: "No ledger entries recorded for this transaction." "Open in database" link.
- [ ] **Step 5: Types, lint, commit** — `git add packages/studio/ui/src/routes/transactions packages/studio/ui/tests/transactions-page.test.ts && git commit -m "feat(studio): transaction list and ledger detail pages"`.

### Task 9: Events pages + live tail strip

**Files:**

- Create: `packages/studio/ui/src/routes/events/route.ts`, `list.tsx`, `detail.tsx`, `search.ts`
- Test: `packages/studio/ui/tests/events-page.test.ts`

**Interfaces:**

- Consumes: Task 6a's `useEventList`, `useEvent`, `useEventTail`, `LIVE_EVENTS_MAX`; Task 1's `eventListQuerySchema` family; Task 2's `eventStreamQuerySchema`.
- Produces: `eventsRoute`/`eventsListRoute`/`eventDetailRoute`, `EventsListPage`, `EventDetailPage`, `eventsSearchSchema`/`initialEventsSearch()`, pure `objectRefHref(objectType: string, objectId: string | null): string | null` (returns `/payment-intents/<id>` for `payment_intent` ids matching `^pi_`, else null) exported from `search.ts`.
- [ ] **Step 1: Failing tests**: search round-trip (`type`, `objectType`, `objectId`, cursor); `objectRefHref("payment_intent", "pi_…")` → `/payment-intents/pi_…`; `objectRefHref("invoice", "in_…")` → null.
- [ ] **Step 2: `search.ts`** green.
- [ ] **Step 3: `list.tsx`** — columns `Event, Type, Object, Deliveries, Created` (Deliveries cell: `<span>{successfulDeliveries}</span>/<span>{failedDeliveries}</span>` with a failed-tone badge when `failedDeliveries > 0`); type filter is a debounced `Input` (the customers search pattern); Live strip card above the table: a toggle ("Live" with a pulsing dot when `state === "open"`), `useEventTail({ type: search.type }` — only the type filter crosses to the stream, comment why: object filters need the durable id shapes the runtime frames approximate), rows `type · object_type object_id · time` with `objectRefHref` links where they exist, `clear()` button, and a "New events — refresh" affordance shown when the strip is non-empty that invalidates `studioQueryKeys.domain.events`.
- [ ] **Step 4: `detail.tsx`** — Payload card (`JsonCode` over `event.data`), delivery facts row (delivery count, last delivery status, successful/failed counts, last delivered at), Deliveries table (endpoint link `/webhooks/$id`, status badge, attempts, status code, delivered at; row links to `/webhook-deliveries/$id`).
- [ ] **Step 5: Types, lint, commit** — `git add packages/studio/ui/src/routes/events packages/studio/ui/tests/events-page.test.ts && git commit -m "feat(studio): event list, detail and live tail"`.

### Task 10: Webhooks endpoint pages + delivery detail + retry

**Files:**

- Create: `packages/studio/ui/src/routes/webhooks/route.ts`, `list.tsx`, `detail.tsx`, `search.ts`
- Create: `packages/studio/ui/src/routes/webhook-deliveries/route.ts`, `detail.tsx`
- Test: `packages/studio/ui/tests/webhooks-page.test.ts`

**Interfaces:**

- Consumes: `useWebhookEndpointList`, `useWebhookEndpoint`, `useDeliveryList`, `useDelivery`, `useRetryDelivery`, `useDomainClient`, `handshake.readOnly` via `useConnection` (read `customers/detail.tsx`'s `readOnly` usage and mirror); Task 1's `webhookEndpointListQuerySchema`/`deliveryListQuerySchema` families.
- Produces: `webhooksRoute`/`webhooksListRoute`/`webhookEndpointDetailRoute` (`/webhooks`, `/webhooks/$id`), `webhookDeliveriesRoute`/`webhookDeliveryDetailRoute` (`/webhook-deliveries/$id`), `WebhooksListPage`, `WebhookEndpointDetailPage`, `WebhookDeliveryDetailPage`, `webhooksSearchSchema`/`initialWebhooksSearch()`, and `endpointDeliveriesSearchSchema` (the detail route's own search: `{ deliveriesCursor?: webhookDeliveryIdSchema, deliveriesDirection?: "newer" | "older" }` — self-healing like every list search).
- [ ] **Step 1: Failing tests**: endpoint list search round-trip (`active` toggle); the deliveries-search self-heal (`?deliveriesCursor=whd_bogus` → cursor dropped); pure `hostOf(url)` → `URL` host+pathname with a fallback to the raw string on parse failure.
- [ ] **Step 2: `search.ts`** green.
- [ ] **Step 3: `list.tsx`** — columns `Endpoint (host+path), Description, Events (count chip), Active, Created`; `active` filter Select (All/Active/Inactive); rows link to `/webhooks/$id`.
- [ ] **Step 4: endpoint `detail.tsx`** — Details card (url, description, enabled-events chips, event shape, API version, active badge, metadata JSON) + Deliveries card: paged table via `useDeliveryList(client, { endpointId: id, limit: 25, …cursor })` driven by the route search's `deliveriesCursor`/`deliveriesDirection`; columns `Delivery, Status, Attempts, Status code, Last attempt, Trigger`; rows link to `/webhook-deliveries/$id`; Newer/Older buttons rewrite the route search (the cursor-stack note from the contract applies verbatim).
- [ ] **Step 5: delivery `detail.tsx`** (in `webhook-deliveries/`) — Attempt facts card: Status badge, `attempts` counter, `nextRetryAt` ("next automatic retry <time>" when present), last attempt's Status code, Response time (`responseTimeMs` ms), Error sentence; Response body block (monospace, `—` when null); Payload card (`JsonCode` over `delivery.payload`); Headers table; links: event (`/events/$id`) and endpoint (`/webhooks/$id`); Retry button: opens a confirm dialog (the `CustomerDeleteDialog` AlertDialog pattern — read `customers/write.tsx` for the dialog construction) whose body is verbatim: `"Retry re-queues this delivery to the same endpoint. It does not cancel any pending automatic retry — the endpoint may receive this event more than once, and consumers are expected to deduplicate on the event's idempotency key."` Confirm runs `useRetryDelivery`, shows the returned summary's `status`/`nextRetryAt` in a toast or inline note, and the button is disabled with the reason in its `aria-label` when `handshake.readOnly`.
- [ ] **Step 6: Types, lint, commit** — `git add packages/studio/ui/src/routes/webhooks packages/studio/ui/src/routes/webhook-deliveries packages/studio/ui/tests/webhooks-page.test.ts && git commit -m "feat(studio): webhook endpoint, delivery attempt view and retry"`.

### Task 11: Logs page

**Files:**

- Create: `packages/studio/ui/src/routes/logs/route.ts`, `index.tsx`, `view.ts`, `logs.css`
- Test: `packages/studio/ui/tests/logs-page.test.ts`

**Interfaces:**

- Consumes: `useLogStream`, `LOG_ROWS_MAX`, `StreamState`; Task 2's `logStreamQuerySchema` + encode.
- Produces: `logsRoute` (path `/logs`), `LogsPage`; `logsSearchSchema`/`initialLogsSearch()` (in `view.ts` — this directory's search + view model module: `{ level?: "debug"|"info"|"warn"|"error", domain?: string, outcome?: string, live?: boolean }`); pure `logRowFrom(record: Record<string, unknown>): { id: string | null; level: string | null; domain: string | null; outcome: string | null; action: string | null; message: string | null; timestamp: string | null; rest: Record<string, unknown> }` (known keys read defensively, `rest` = the record minus known keys) and `levelTone(level)` mapping warn→warn/error→destructive/else secondary.
- [ ] **Step 1: Failing tests**: `logRowFrom({ id: "l1", level: "warn", domain: "payment", message: "m", x: 1 })` → `{ …, action: null, rest: { x: 1 } }`; `logsSearchSchema.parse({ level: "verbose" })` self-heals (`level` dropped — pin the customers self-heal convention); round-trip encode.
- [ ] **Step 2: `view.ts`** green.
- [ ] **Step 3: `route.ts` + `index.tsx`** — filter bar: level Select (All/debug/info/warn/error), domain Input (debounced), outcome Input (debounced); Live toggle (search-param `live`, default on — replay + follow); the tail: a `domain-panel`-styled list of rows `time · level badge · domain · action/outcome · message`, each row expandable (`<details>`) to `JsonCode` over `rest`; connection chip: "Connecting…" (muted) / "Live" (pulsing dot) / "Reconnecting…" (warn) driven by `state`; a manual "Reconnect" button when reconnecting; the list container auto-scrolls to the bottom while the reader is at the bottom (`scrollTop + clientHeight >= scrollHeight - 8` before append decides — measure, don't guess) and stops following when they scroll up, with a "Jump to latest" affordance; `clear()` empties the buffer; a paused filter edit re-opens the stream with the new query (the hook's contract).
- [ ] **Step 4: `logs.css`** — minimal additions for the row grid and the follow state (follow the `domain.css`/`console.css` conventions: class names on the panel, tokens from `--senly-*`).
- [ ] **Step 5: Types, lint, commit** — `git add packages/studio/ui/src/routes/logs packages/studio/ui/tests/logs-page.test.ts && git commit -m "feat(studio): live log tail with replay and filters"`.

---

## Wave 4 — wiring and integration (Tasks 12-14, parallel)

Wave contract: Task 12 owns `router.tsx` + `nav.ts`; Task 13 owns `customers/detail.tsx`; Task 14 owns `lanes/domain/index.ts`. Disjoint.

### Task 12: Router registration and nav

**Files:**

- Modify: `packages/studio/ui/src/router.tsx`
- Modify: `packages/studio/ui/src/shell/nav.ts`
- Test: `packages/studio/ui/tests/router-phase3.test.ts` (create)

**Interfaces:**

- Consumes: the five `route.ts` modules from Wave 3 (`routes/payment-intents/route.ts` exports `paymentIntentsRoute`; `routes/transactions/route.ts` → `transactionsRoute`; `routes/events/route.ts` → `eventsRoute`; `routes/webhooks/route.ts` → `webhooksRoute`; `routes/webhook-deliveries/route.ts` → `webhookDeliveriesRoute`; `routes/logs/route.ts` → `logsRoute`).
- Produces: the registered tree — `routeTree = rootRoute.addChildren([indexRoute, customersRoute.addChildren([...]), paymentIntentsRoute, transactionsRoute, eventsRoute, webhooksRoute, webhookDeliveriesRoute, logsRoute, databaseRoute.addChildren([...])])` (flat siblings; each resource route carries its own children internally). Nav: `payment-intents` → `to: "/payment-intents"`, `transactions` → `"/transactions"`, `events` → `"/events"`, `webhooks` → `"/webhooks"`, `logs` → `"/logs"` (phase badges removed); `receipts` → `to: "/database/payment_receipts"` + `search: initialTableSearch("public")`-shaped value (import from `routes/database/search` — read its exact export name first; if the table route requires `filter` etc., pass exactly what `RowLink` in `customers/detail.tsx` passes minus the filter) with the phase badge removed; `payment-methods` → `to: "/database/payment_methods"` the same way. `NavItem` gains `search?: Record<string, unknown>` and the nav renderer (`shell/root-layout.tsx` — CHECK: if it renders `<Link to={item.to}>` directly you must edit it too; that file is then yours in this wave — state it in the report) forwards it.

- [ ] **Step 1: Failing test**: `routableNavItems()` includes items whose `to` are the five new paths; `activeNavTo("/payment-intents/pi_x")` returns `/payment-intents`; `activeNavTo("/webhook-deliveries/whd_x")` returns `undefined` — deliveries have no nav item, so no row lights on a delivery page; that is intended (the Webhooks item owns `/webhooks` only); `activeNavTo("/database/payment_receipts")` returns `/database/payment_receipts` (longest match beats `/database`); no item carries `phase: 3` anymore (`NAV_GROUPS.flatMap(g => g.items).every(i => i.phase !== 3)`).
- [ ] **Step 2: Implement**, run green, `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`, full ui tests green.
- [ ] **Step 3: Lint/format/commit** — `git add packages/studio/ui/src/router.tsx packages/studio/ui/src/shell/nav.ts packages/studio/ui/src/shell/root-layout.tsx packages/studio/ui/tests/router-phase3.test.ts && git commit -m "feat(studio): register the phase 3 routes and light the nav"` (drop root-layout from the pathspec if unedited).

### Task 13: Customer detail — transactions list, live intent links

**Files:**

- Modify: `packages/studio/ui/src/routes/customers/detail.tsx`
- Test: `packages/studio/ui/tests/customer-detail-phase3.test.ts` (create)

**Interfaces:**

- Consumes: `customerDetailSchema`'s new `transactions` array (Task 1 + Task 4 landed); `/payment-intents/$id` and `/transactions/$id` routes (Wave 3 landed); `formatMoney`/`formatDate`/`statusTone` from `../../lib/domain-format` (Task 6b landed).
- Produces: the detail's Payment intents rows link to `/payment-intents/$id` (replacing `RowLink table="payment_intents"` for that list only — subscriptions and invoices keep `RowLink`, comment why: their pages are Phase 5); a fourth `RelatedCard` "Transactions" (headers `Transaction, Type, Status, Amount, Created`; rows link to `/transactions/$id`) inserted between Payment intents and Invoices; `RELATED_TITLES` gains `"Transactions"` in the same position (the skeleton map uses it).

- [ ] **Step 1: Failing test**: a pure helper `intentRoute(id: string): { to: "/payment-intends/…" }`… — NO: export nothing new; instead test the one extractable rule: move the row-link decision into a tiny exported pure function `relatedTarget(table: "payment_intents" | "transactions" | "subscriptions" | "invoices", id: string): { kind: "route"; to: string } | { kind: "explorer"; table: string }` in this file, and test: payment_intents → route `/payment-intents/<id>`, transactions → route, subscriptions/invoices → explorer. (If extracting it reads as over-abstraction against the file's current style, test nothing pure and rely on Task 15's browser pass — say so in the report; do not force it.)
- [ ] **Step 2: Implement**; `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit`; existing customer ui tests still green (the write-form tests do not touch the detail).
- [ ] **Step 3: Lint/format/commit** — `git add packages/studio/ui/src/routes/customers/detail.tsx packages/studio/ui/tests/customer-detail-phase3.test.ts && git commit -m "feat(studio): link customer detail into the phase 3 pages"`.

### Task 14: Domain lane routes, matcher, retry route

**Files:**

- Modify: `packages/studio/src/lanes/domain/index.ts`
- Test: `packages/studio/tests/domain-routes-phase3.test.ts` (create, Docker-gated)

**Interfaces:**

- Consumes: Task 1's schemas/ops/codes + `retryWebhookDelivery`; Task 4's ten `read*` functions and the widened `readCustomerDetail`.
- Produces: `DomainLane` methods `listPaymentIntents(query)`, `getPaymentIntent(id)`, `listTransactions(query)`, `getTransaction(id)`, `listEvents(query)`, `getEvent(id)`, `listWebhookEndpoints(query)`, `getWebhookEndpoint(id)`, `listWebhookDeliveries(query)`, `getWebhookDelivery(id)`, `retryWebhookDelivery(id): Promise<DeliverySummary>` (validated-own-query discipline like `listCustomers`); `domainRoutes` entries — paths `${DOMAIN_LANE_BASE}/payment-intents`(+`/:id`), `/transactions`(+`/:id`), `/events`(+`/:id`), `/webhooks`(+`/:id`), `/webhook-deliveries/:id`, and `POST /webhook-deliveries/:id/retry` (op `webhook_deliveries.retry`, 200) — each GET route parsing its own query through Task 1's decode helper with the `invalid_query` first-issue message pattern copied verbatim from the customers routes; the matcher generalized: `pathMatches` splits both paths on `/` and compares segment-wise, treating a `:id` route segment as matching any single non-empty segment (this is what makes `/webhook-deliveries/:id/retry` matchable); `customerIdFrom` generalizes to `idFrom(base: string, pathname: string)` + `retryIdFrom(pathname)` returning the `<id>` segment of `/webhook-deliveries/<id>/retry` (null unless exactly two trailing segments).
- POST retry route: `handle: (url) => { const id = retryIdFrom(url.pathname); if (id === null) … invalid_query; return answer(() => lane.retryWebhookDelivery(id)); }` — the connector's mutating gate (read-only refusal) and body-limit machinery already wrap every POST on this lane; verify no body parsing is needed (empty body stays `undefined`).

- [ ] **Step 1: Write failing tests** (route-table level, fake lane functions recording calls — plus the Docker-gated real boot for the retry round-trip): (a) `matchDomainRoute(routes, new URL("http://x/api/studio/domain/payment-intents"), "GET")` → ok, op `payment_intents.list`; (b) `…/payment-intents/pi_abc…` GET → ok `payment_intents.get`, and `POST` on it → `method_not_allowed` with `allow` containing exactly `GET`; (c) `…/webhook-deliveries/whd_abc…/retry` POST → ok `webhook_deliveries.retry`, GET on it → 405 `allow: POST`; `…/webhook-deliveries/whd_abc…/retry/extra` → `unknown_route`; (d) a malformed query (`status=NOPE`) through the route's `handle` answers `{ status: 400, body: { code: "invalid_query", … } }`; (e) Docker-gated: boot the real lane (harness as Task 4) with a seeded delivery, call `lane.retryWebhookDelivery(whd_id)` — the answer's `status === "PENDING"` and a direct SQL read shows `next_retry_at IS NOT NULL`; then through `domainRoutes` + a booted connector (`bootOnFreePort`) POST the retry path with the token and read the journal's last line: `op: "webhook_deliveries.retry"`, `outcome: "ok"`, `status: 200`, and a `read_only` connector answers 403 `read_only` with the journal line `status: 403` (mirror the Phase 2 write tests' structure in `domain-lane.test.ts` — read them first).
- [ ] **Step 2: Run red** (Docker for the whole file).
- [ ] **Step 3: Implement**; run green, 0 skipped; `bunx tsc -p packages/studio/tsconfig.json --noEmit` now fully clean (Task 4's forward references resolve).
- [ ] **Step 4: Lint/format/commit** — `git add packages/studio/src/lanes/domain/index.ts packages/studio/tests/domain-routes-phase3.test.ts && git commit -m "feat(studio): route the phase 3 domain surfaces and delivery retry"`.

---

## Wave 5 — gate (Task 15, serial; runs only after Tasks 1-14 are merged)

### Task 15: Full gate, browser pass, docs

**Files:**

- Modify: `docs/superpowers/specs/2026-09-14-studio-domain-phase3-design.md` (Status → Implemented; As-built corrections where the built thing differs — the code wins)
- Modify: `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (roadmap row 3's as-built paragraph; nav As-built note: the phase 3 items are live, Receipts and Payment Methods resolve to Layer B)
- Modify: `docs/superpowers/plans/2026-09-14-studio-domain-phase3.md` (check every box)
- Test: no new test files; verification only

- [ ] **Static gates**: `bun run check-types` (or the three tsc commands from Global Constraints — use the three tsc commands); `bunx oxlint packages/studio` exit 0; `bunx oxfmt --check .` clean; full suite three times under Docker (`printf 'cd . && bun run test\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh` — tell Main before/after each) — 0 skipped each run; record the three counts.
- [ ] **Browser gate** (fixture: `newgrp docker` + `cd apps/studio-fixture && bun run up && bun run seed`; connector: `bun run build:ui` in packages/studio then launch `senly-studio` against the fixture instance from `apps/studio-fixture` — use the connector's own served shell, NOT the Vite dev proxy; both themes — fresh chromium profiles default dark, set light explicitly). DOM-measured evidence with verbatim strings: (1) Payment Intents list renders 25 rows, status filter to FAILED leaves only failed intents (count the `tbody tr` before/after); (2) intent detail shows ≥1 Timeline row linking to `/events/…`, a Transactions row, and a Refunds empty state (for a non-refund intent) or refund rows (intent 9, 19, …); (3) Transaction detail for a COMPLETED transaction shows one ledger group with `balanced` and 2 legs (assert the group-header count text `2 entries`); (4) Webhooks list → endpoint detail → Deliveries table pages (Older rewrites the search); (5) delivery detail for a FAILED delivery shows `attempts`, `502`, the error sentence, the payload JSON; Retry dialog shows the verbatim duplicate-semantics sentence; confirm → journal last line `webhook_deliveries.retry … ok 200` AND a `docker exec` psql read shows that delivery `status = 'PENDING'`; under `--read-only` the Retry button carries the unavailable aria-label and the POST answers 403 (wire-probe with the token); (6) Events list → detail → deliveries; the Live strip: perform a Phase 2 customer create in another tab, return, and the strip has a `customer.created` row (assert the row text) and the refresh affordance appears; (7) Logs page: connected chip reads `Live`, at least one row arrives after the customer-create write (assert row count grows), the level filter to `error` clears non-error rows server-side (assert no `info` rows remain), scroll-up stops following and `Jump to latest` appears; (8) both themes on surfaces (1)-(3) and the retry dialog (computed token values, not eyeball); (9) nav: the six items link (click each, assert the route rendered), Receipts lands on `/database/payment_receipts` with the explorer's lane label visible. Restore the fixture (`bun run seed`) after.
- [ ] **Docs**: Status flip + As-built block in the phase design doc (deviations named, decisions kept); parent spec roadmap/nav paragraphs; this plan's boxes.
- [ ] **Commit** — index granted, then `git add docs/superpowers && git commit -m "docs(studio): record the phase 3 domain surfaces as built"`.

## Self-review notes (plan-author checks, already run)

- Spec coverage: every surface in the design doc maps to a task (intents T7/T4/T14, transactions+ledger T8/T4, webhooks/deliveries/retry T10/T14, events T9/T4, streams T2/T5/T11/T9, customer wiring T13, nav/receipts ruling T12, seed T3, gate T15).
- Interface names cross-checked task-to-task: `read*` names (T4 ↔ T14), client methods (T6a ↔ T7-T10), route module exports (T7-T11 ↔ T12), `StreamSettler`/`resolveSystemRoute` (T2 ↔ T5), journal fields (T2 ↔ T5), contract schema names (T1 ↔ T4/T6a/T14).
- Known deliberate tension: Wave 3 pages compile against route objects not yet registered — that is the parallelism mechanism, registered in Wave 4; `getRouteApi` remains the pattern for pre-existing pages only.
