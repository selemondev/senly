# Senly Studio — Architecture Discovery & Design

Date: 2026-09-08 (amended 2026-09-10 with the as-built state)
Status: Accepted — blocks marked **As built** describe shipped code
Scope: `@senly/studio` — the local developer dashboard/control plane for Senly

## Problem

Senly developers debug billing flows by juggling the API (REST clients), the
database (SQL clients/GUIs), Redis (BullMQ state), log tails, and webhook
retry logic. Every existing tool sees one slice — none understands Senly's
domain. Senly Studio is the local interface that understands the domain:
inspect and operate a Senly installation from one place.

Senly Studio is **not a database GUI**. It is a control plane (Stripe-like)
sitting on top of developer infrastructure tooling (Prisma/Drizzle/Supabase-
like). This document records what was learned from studying those systems at
source level, and the architecture it implies.

---

## A. Existing implementations

### Drizzle Studio (drizzle-kit)

Source: [drizzle-orm repo](https://github.com/drizzle-team/drizzle-orm),
`drizzle-kit/src/serializer/studio.ts`, `drizzle-kit/src/cli/schema.ts:652-801`,
`drizzle-kit/src/cli/commands/utils.ts:661-937`, `drizzle-kit/src/cli/connections.ts`.

- CLI (brocli) → config discovery (`drizzle.config.ts → .js → .json`, CWD
  only, loaded via tsx) → per-dialect factory → **in-process Hono server**
  (no child process) on `127.0.0.1:4983`.
- The entire backend API is **one POST route with a 4-message discriminated
  union** (`init | proxy | tproxy | defaults`); the frontend runs SQL through
  the generic proxy. Zero per-feature backend routes.
- The UI is a **remotely hosted page** (`local.drizzle.studio`, Cloudflare)
  that calls the local server cross-origin — with **wildcard CORS, a
  Private-Network-Access header, and no auth token**
  (`serializer/studio.ts:705-744`). Any website open in the browser can run
  arbitrary SQL while Studio runs. Schema source files and a
  credential-containing dbHash are handed to that remote page.
- Other facts: closure-based driver abstraction (`proxy`/`transactionProxy`),
  protocol version handshake (`'6.2'`) decoupled from npm version, raw-string
  date parsing at the driver boundary, JSON-safety replacer (BigInt/Buffer),
  mkcert localhost certs cached in a data dir, **no port-conflict handling,
  `process.exit(0)` on error, no browser auto-open**.

### Prisma Studio (classic, what `prisma studio` runs)

Source: [prisma/prisma](https://github.com/prisma/prisma)
`packages/cli/src/Studio.ts`; shipped tarballs `@prisma/studio-server@0.511.0`,
`@prisma/studio-pcw@0.511.0`, `@prisma/studio-common@0.511.0` (old monorepo
history was rewritten; read via jsdelivr).

- CLI starts the server **in-process** (Express + prebuilt Vite SPA shipped in
  the CLI package), picks a free port in **5555-5600**, opens the browser.
- The UI talks to a **single gzipped `POST /api` RPC channel**; all data
  access goes through PCW, which builds an **in-memory Prisma Client from the
  schema** and executes **Prisma query args — zero SQL in Studio**. That is
  the crucial property: Studio calls the same client the app calls.
- `schemaHash` (md5) accompanies every mutating request; drift → hard error
  "reload Studio" (`P500`).
- A `readOnly` operation whitelist exists in PCW but the CLI never passes it.
  No auth on `/api`; binds all interfaces when hostname unset.

### Prisma studio-core (new architecture)

Source: [prisma/studio](https://github.com/prisma/studio) @main =
`@prisma/studio-core` 0.33.0 — `data/adapter.ts`, `data/executor.ts`,
`data/query.ts`, `data/postgres-core/*`, `demo/ppg-dev/*`.

- **Adapter (dialect SQL) × Executor (driver) split**: adapters compile
  structured operations into `{sql, parameters}` via Kysely+DummyDriver
  (wire-safe JSON); executors run them (postgres.js, mysql2, PGlite/WASM, or
  a remote BFF HTTP client). Same adapter composes with any executor.
- Table browser craft: **count+rows in one CTE** (`count(*)::text` cross
  joined into the page query), numeric-cast ORDER BY, **PK-inferred row
  identity** (tuple `IN` filters) for edits, `RETURNING *` write-back,
  AbortSignal with **real cancellation** (`pg_cancel_backend`), guardrails
  baked into SQL (`set_config('statement_timeout', …)` CTEs), EXPLAIN-based
  SQL lint with 1s timeouts, single-query pg_catalog introspection returning
  table+columns+PKs+FKs as JSON.
- Repo discipline: normative `Architecture/*.md` docs with MUST/MUST-NOT
  rules and "forbidden patterns" per subsystem.

### Supabase Studio

Source: [supabase/supabase](https://github.com/supabase/supabase)
`apps/studio/` (moved from `studio/` in the 2025-26 restructure) —
`data/sql/execute-sql-mutation.ts`, `packages/pg-meta/src/**`,
`components/interfaces/SQLEditor/*`, `state/*`.

- **Everything is client-generated SQL through one thin `/query` endpoint**;
  `pg-meta` is now a client-side SQL-generation library with **branded
  `SafeSqlFragment`/`UntrustedSqlFragment` types** — unsafe composition is a
  compile error, and user-pasted SQL can only be executed at an explicit
  user gesture (`acceptUntrustedSql()`).
- SQL editor: selection-aware Cmd+Enter, ~1MB cap, **EXPLAIN-cost preflight
  gate** (reject ≥ 200k cost), in-browser libpg-query parse for pre-run
  analysis, error `LINE n:` highlighting, ephemeral results store (valtio
  `ref()` to skip proxying rows).
- Table editor: one mega-CTE introspection per table (cached 5min, hover
  prefetch), CTE-first row fetching with **page-only column truncation**,
  reltuples-gated estimated vs exact counts, optimistic edits via React
  Query cache patch + rollback, **FK peek popover + "open table" deep link
  with URL-encoded filter** (`column:eq:value`).
- Logs: timestamp-cursor infinite scroll (50/page), filter-string compiler
  over typed sources.

### Stripe Dashboard

Docs-level (not open source): [dashboard basics](https://docs.stripe.com/dashboard/basics),
[webhooks](https://docs.stripe.com/webhooks),
[developer dashboard](https://docs.stripe.com/development/dashboard),
[Auchenberg's platform writeup](https://kenneth.io/post/insights-from-building-stripes-developer-platform-and-api-developer-experience-part-1).

- **ID-prefix routing**: pasting `cus_…`/`pi_…` into search resolves straight
  to the object's page.
- **Events carry related objects**; detail pages show timelines of related
  activity; webhook failures show per-attempt status/timing with a
  **Resend** action whose semantics are explicit: manual resend does NOT
  cancel the automatic retry cycle (duplicates are expected and must be
  idempotent).
- The defining control-plane trait: **the dashboard calls the same public
  API the merchant's code calls**, so every dashboard action appears in
  request logs. One source of truth; the dashboard is just another client.

---

## B. Patterns worth borrowing

| Pattern                                                        | Source                       | Why useful for Senly                                                         | Borrow?                                 |
| -------------------------------------------------------------- | ---------------------------- | ---------------------------------------------------------------------------- | --------------------------------------- |
| CLI launches in-process local Studio, opens browser            | Drizzle/Prisma               | `senly studio` DX; no child-process supervision needed                       | Yes                                     |
| Config discovery `.ts→.js→.json`, loaded via tsx               | Drizzle                      | Senly host apps are TS; same ergonomics                                      | Yes                                     |
| Free-port range instead of fixed port                          | Prisma (5555-5600)           | avoids Drizzle's EADDRINUSE crash                                            | Yes                                     |
| UI calls the domain client, never raw SQL for domain ops       | Prisma classic, Stripe       | guarantees `API behavior === Studio behavior`; actions hit events/audit logs | **Yes — core decision**                 |
| Single RPC endpoint over N REST routes                         | Drizzle/Prisma               | one auth path, one validation path, easy versioning                          | Yes                                     |
| `{sql, parameters}` as data + dialect adapters                 | Prisma studio-core           | wire-safe, loggable SQL for the Layer-B explorer                             | Yes (server-side generated)             |
| Adapter×Executor seam                                          | Prisma studio-core           | PG now, MySQL later, tests without drivers                                   | Yes (2 dialects only — smaller)         |
| Count+rows single CTE, PK-inferred edits, RETURNING write-back | Prisma studio-core           | table browser correctness/perf                                               | Yes                                     |
| Guardrails in SQL (statement_timeout CTEs, EXPLAIN lint)       | Prisma studio-core, Supabase | protects local DB from UI-triggered scans                                    | Yes                                     |
| EXPLAIN-cost preflight + statement caps for the SQL console    | Supabase                     | safety without policy engines                                                | Yes                                     |
| Branded SQL fragments / promote-at-gesture                     | Supabase                     | typed injection safety if client ever builds SQL                             | Yes for the SQL console                 |
| FK peek popover + URL-encoded "open table" deep link           | Supabase                     | makes the relationship graph navigable                                       | Yes                                     |
| ID-prefix global search routing                                | Stripe                       | `cus_…` → customer instantly; Senly IDs are prefixed                         | Yes                                     |
| Event timeline w/ related objects on every resource page       | Stripe                       | `events` table already has `object_type/object_id`                           | **Yes — timeline is the spine**         |
| Dashboard actions recorded as API activity                     | Stripe                       | SDK calls already emit events/audit logs — free                              | Yes                                     |
| Explicit retry vs replay semantics                             | Stripe                       | `webhookDeliveries.replay` exists; document like Stripe's Resend             | Yes                                     |
| schemaHash drift guard on mutating requests                    | Prisma classic               | cheap "reload Studio" protection                                             | Yes                                     |
| Protocol version handshake                                     | Drizzle                      | hosted UI must adapt to installed connectors of many versions                | **Yes** (decoupled from npm version)    |
| Hosted remote frontend + local connector                       | Drizzle                      | UI ships independently at studio.senly.app; safe ONLY with pairing token +   | **Yes — with token + origin pinning**   |
|                                                                |                              | origin pinning (Drizzle shipped it with neither); localhost fallback bundled | (Drizzle's open variant stays rejected) |
| Wildcard CORS + no auth localhost SQL                          | Drizzle                      | any website could run SQL/trigger payments                                   | **No — rejected; token+origin instead** |
| Wildcard CORS + Private-Network-Access                         | Drizzle                      | n/a                                                                          | No                                      |
| In-memory Prisma Client via fake generator                     | Prisma PCW                   | deep-coupling anti-pattern; Senly embeds its own SDK instead                 | No                                      |
| Dual ESM/CJS + exports rigor at 5 packages                     | Prisma studio-core           | one package until a second consumer exists                                   | No                                      |
| Platform auth/flags/telemetry machinery                        | Supabase                     | local tool; OS user + token is enough                                        | No                                      |

---

## C. Senly Studio product architecture

### Navigation (hybrid, domain-first)

```
Overview
API            Customers · Products · Prices · Discounts ·
               Payment Intents · Transactions · Receipts · Payment Methods ·
               Subscriptions · Invoices · Checkout · Usage · Benefits ·
               Events · Webhooks
System         Logs · Jobs
Database       Tables · SQL
API Reference  (external — leaves the control plane)
```

Organized as **the money → the machine → the metal**: the API's own
resources first (Studio's primary job is operating the domain), the
**running system's behavior and state** second (System: log stream plus
job queues), and **raw database last** (the deliberate escape hatch).

There is deliberately **no "Developers" group**: Stripe needs one because
its dashboard also serves finance and support users; Senly Studio's entire
audience is developers, so the label would carry no information. The same
reasoning puts the **API Reference as a top-level item** rather than inside
a group — it's reference material consulted occasionally, not a workflow.

Alternatives considered: pure domain tree (hides debugging flows),
database-first (a GUI — rejected), workflow-first ("get paid" funnels —
good for merchants, wrong for developers), and "Activity"/"Observability"
as the system group's name ("Activity" collides with per-resource
Timeline/Activity tabs; "Observability" is jargon and mislabels job
state).

**As built** (`packages/studio/ui/src/shell/nav.ts`): the subsystem groups
(Catalog · Payments · Billing) collapsed into **one flat API group listing
every resource** in the order the reference documents them — grouping by
internal subsystem split pages a developer reaches for together, and the
group labels were the only thing the split bought. Events and Webhooks
moved out of System into API for the same reason: they are API resources.
System is now what the running process does (Logs, Jobs). Database sits
above the reference, and **API Reference is last and marked external** —
it is a documentation surface, not a control-plane page, so following it
leaves the app. The nav doubles as the roadmap: an item with no surface
yet renders disabled with its phase number instead of linking to a screen
that would lie about being implemented; `Overview`, `API → Customers` and
`Database → Tables` are the three live in-app entries today, and **API
Reference is live too** — it carries no phase badge, and `root-layout.tsx`
resolves its href at render time from the connector's own address plus this
run's pairing fragment (`${client.target}/reference/#token=…&port=…`),
opening it in a new tab. Icons are deliberately absent from the API index —
fifteen icons in a uniform list read as noise. Settings are not in
the nav list at all: they live behind a gear in its footer (section D).

**Phase 3 (2026-09-14) lit five more:** Payment Intents, Transactions,
Events and Webhooks under API, and Logs under System — all now live links
with no phase badge. Receipts and Payment Methods carry no Layer A page, so
their items deep-link into the Database explorer
(`to: "/database/payment_receipts"`, `/database/payment_methods`) and
dropped their badges too; a delivery detail (`/webhook-deliveries/<id>`)
has no nav item of its own, reached only from a Webhooks or Events row.

### Resource model and pages

Dedicated domain pages (Layer A), each with a consistent tab shape —
**Details · Timeline · [domain children]**:

| Resource        | Tabs                                                                                       | Notes                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Customer        | Details, Timeline, Payment Intents, Transactions, Subscriptions, Invoices, Payment Methods | create/edit via `senly.customers.*`; timeline from `events` by object ref                   |
| PaymentIntent   | Details, **Timeline** (centerpiece), Transactions, Refunds                                 | timeline links intent → transactions → ledger entries → provider event → webhook deliveries |
| Product         | Details, Prices, Benefits, Subscriptions                                                   |                                                                                             |
| Price           | Details, Tiers                                                                             |                                                                                             |
| Subscription    | Details, Timeline, Items, Seats, Invoices                                                  | actions: cancel/pause/resume (SDK ops)                                                      |
| Invoice         | Details, Line Items, Payments                                                              | actions: finalize/pay/void (SDK ops)                                                        |
| WebhookEndpoint | Details, Deliveries, Settings                                                              |                                                                                             |
| WebhookDelivery | **Attempt history** (status code, latency, response body per attempt), Payload, Headers    | action: Retry (existing `replay` op)                                                        |
| Event           | Payload, Deliveries                                                                        | replay paths                                                                                |
| Transaction     | Details, Ledger Entries                                                                    | ledger view (immutable entries grouped by `entry_group_id`)                                 |

Generic table explorer (Layer B) for everything else: seats, tiers,
redemptions, meter credits/balances/consumptions, license activations,
agent entities, audit logs, provider event records (raw).

**Which layer wins:** every table in Layer A is _also_ reachable in the
Database explorer — but writes there are raw SQL edits against tables,
visually fenced, while domain pages write through the SDK. The UI states
which lane you are in.

**As built (2026-09-12) — Phase 2, reads and writes.** The domain lane ships
alongside the database lane and never touches SQL: every read goes through
the booted instance's adapters (`packages/studio/src/lanes/domain/read.ts`),
preferring a typed `ctx.internalAdapter` method wherever one exists — the
same code path the public API serves, so Studio cannot disagree with the SDK
about what a customer is — and falling back to the model-typed
`adapter.count({ model, where })` only for plain counts, which have no typed
method. Writes never take that path: every domain mutation runs through an
SDK callable off the instance's own `senly.$api` tree
(`src/lanes/domain/write.ts`) so validation, events, webhook fan-out, audit
rows and ledger writes fire, and the lane holds no write that an adapter
could satisfy.

- **Wire contract first**, as in the database lane
  (`src/lanes/domain/contract.ts`): zod schemas, inferred types and
  constants only, imported by both the connector routes and the shell.
  Timestamps cross the wire as ISO 8601 strings (the SDK's own responses
  carry unix seconds; the lane converts once, at the edge) and money crosses
  as an integer in the currency's minor unit, always next to the `currency`
  it belongs to — nothing pre-formatted, nothing scaled.
- **Routes** (token-guarded): `GET /api/studio/domain/overview`; `GET` and
  `POST /api/studio/domain/customers`; `GET`, `PUT` and `DELETE
/api/studio/domain/customers/<id>`. `PUT` rather than `PATCH` because it
  mirrors the SDK route the lane invokes
  (`packages/senly/src/api/routes/customers/index.ts`), and the lane's whole
  claim is that Studio and the API agree. One path now answers three verbs,
  so the lane's own `matchDomainRoute` resolves the method as well as the
  path: a path that exists under another verb owes the caller 405 with an
  `allow` header naming the verbs it does answer, and a path that exists
  under none owes 404 — two different bugs in the caller, and conflating
  them costs a developer a doc lookup.
- **Overview** is a counter dashboard read fresh per request, not a
  snapshot: `customers`, `products`, `activeSubscriptions`, `openInvoices`,
  `paymentIntents24h` and `failedWebhooks24h` — the last two over
  `OVERVIEW_WINDOW_MS` back from the `generatedAt` the response carries, so
  the window is always measured from a time the UI can see. The shell
  renders them as six cards above the connector's own handshake facts
  (`ui/src/routes/overview.tsx`).
- **Customers** list and detail (`ui/src/routes/customers/`): the list pages
  through the SDK's own cursors (`startingAfter`/`endingBefore`, mutually
  exclusive; limit 25 by default, 100 max) and reports `hasMore` from the
  SDK's over-fetch-by-one verdict — the lane never counts a table to page
  it. The detail resolves the public `cus_…` id and carries three related
  lists (subscriptions, payment intents, invoices) capped at ten rows each,
  newest first, because the detail is a summary and the dedicated list
  surfaces are the paged explorers. Six stable codes cover the lane's
  failures, one status each: `invalid_query` 400 (a query the contract cannot
  parse, or a detail path with no id segment at all), `unknown_customer`
  404 (no such customer on this instance, it is deleted, or the id is
  malformed - a bad id is not a customer, and answering 400 would tell the
  reader to fix a query that parsed fine),
  `domain_unavailable` 501 (the instance's `$context` never booted, it
  exposes no callable surface to write through, or a read against a booted
  one failed) — this one on the lane's own routes alone, leaving the rest of
  the connector up — `read_only` 403 (a property of the connector, not of the
  payload, which is why it is not a 400), `invalid_input` 400 (the body was
  refused by the lane, by the SDK's own schema, or by the callable itself,
  and the message names the field) and `write_failed` 500 (the callable ran
  and the write did not happen for a reason the caller cannot act on). Two
  more come from the connector rather than the lane: `method_not_allowed` 405
  and `unknown_route` 404. A driver or callable message never reaches the
  wire **on this lane**: it goes to the connector's own output, where the
  developer who started it can read it, and the caller gets a fixed sentence
  (`src/lanes/domain/errors.ts`). The database lane's policy is different,
  and deliberately so — see its own section.
- **Writes** (`ui/src/routes/customers/write.tsx`, `src/lanes/domain/write.ts`):
  create, edit and delete each invoke the matching `senly.$api` callable, so
  Studio's writes are the API's writes — proven rather than asserted: a
  create through the lane and a create over HTTP emit the same event type
  with the same data keys and leave two equal `events` rows. The connector
  owns only what the lane cannot: the token guard, the read-only refusal,
  reading the body, and serializing the answer. The refusal comes **first**,
  before the body is read and before the route table is consulted — a
  read-only connector's answer does not depend on what was sent, and a
  payload it will not act on is not worth buffering. A body past **64 KiB**
  is refused as `invalid_input` (`content-length` first, so the ordinary
  oversize case costs zero bytes read, then the streaming count, because a
  chunked upload declares no length); the cap is not a security boundary —
  the connector is loopback and token-guarded — it is what stops a stuck or
  malformed client from making the connector buffer without end. `POST`
  answers 201 and the other two 200, again because that is what the SDK
  routes answer.
- **Every rpc is journaled**, reads and refusals included, not only the
  mutations (`src/server/journal.ts`): one newline-delimited json line per
  answered request — timestamp, lane, op, actor, outcome, status, method and
  `url.pathname` only, since a query string can carry the pairing token —
  appended to `.senly/studio/rpc-audit.jsonl` and rotated once past 8 MiB.
  The actor is always `studio:dev`. The line is written on the response's
  `finish`, because the status is the outcome and it is not known before
  then, and the hook sits above every lane branch: a lane that has to
  remember to journal is a hole the next route leaves open. The journal is
  evidence, not a dependency, so every failure mode inside it ends in "keep
  serving the request". A refused write leaves a trail too — `read_only`
  journals as `customers.create` / error / 403.

### Webhook semantics (explicit, Stripe-informed)

- **Retry delivery** = re-attempt this delivery row: `webhookDeliveries
.replay` (sets PENDING, `next_retry_at=now`). Does not cancel any pending
  automatic retry (Stripe parity: duplicates expected; consumer idempotency
  via event idempotency keys).
- **Replay event** = create fresh deliveries for an event to all matching
  active endpoints (`replayWebhookDelivery(eventId, endpointId)` /
  `replayFailedDeliveriesForEndpoint` already exist on the internal adapter —
  expose one as an RPC).
- **Regenerate payload** — not offered (payloads are immutable snapshots).
- **Manual invoke** — dev-only "send test event" creating a synthetic event
  through the same pipeline (`events.emit` path). Phase 9; not MVP.

**As built (2026-09-15).** The Webhooks page gained a live delivery
**Queue** tab (`/webhooks?view=queue`) — a 24h feed of recent deliveries
across every endpoint, refreshed off the runtime-events SSE. Design +
As-built: `docs/superpowers/specs/2026-09-15-studio-webhooks-queue-design.md`.

### Logs, events, jobs

- **Events** = the unified activity model. The `events` table (typed,
  idempotent, `object_type/object_id`, delivery counters) **is** the Studio
  timeline foundation — no new event system to build. Every resource page
  gets a timeline by filtering events on its object ref.
- **Logs** = in-memory stream (`getRecentLogs` 100-buffer + SSE
  `/logs/stream` with replay). Studio live-tails with level/domain/outcome
  filters. Correlation drill-down uses the `related` log fields to link
  payment intent ↔ event ↔ webhook ↔ job.
- **Jobs** = BullMQ via `senly.$queues` (state lives in Redis; retention via
  removeOnComplete/Fail). **[Workbench](https://getworkbench.dev/)
  (github.com/pontusab/workbench, MIT © 2026 Pontus Abrahamsson) is the
  standard and the primary source**: its `@getworkbench/core` QueueManager,
  route table, and UI patterns are vendored and tailored (MIT permits
  copying with attribution — file headers + a NOTICE entry). Senly passes
  its queues explicitly (`queues: senly.$queues`, prefix `senly`) rather
  than via Workbench's SCAN discovery. Full feature set:

  - **Queue overview**: live counters (completed/failed/active/waiting per
    queue), throughput sparklines, p50 wait / p95 duration, worker counts,
    paused badges — queue "health cards".
  - **Runs feed + run inspector**: virtualized all-queues table, filter by
    status, search by ID / `field:value` tags / free text; job detail tabs
    **Payload · Output · Error · Retries (attempts + stacktrace) ·
    Timeline · Logs** (logs polled only while active).
  - **Actions**: retry, promote (delayed), remove, bulk retry/remove/
    promote, queue pause/resume/clean(grace), **clone-to-enqueue as the
    replay UX** (Workbench has no separate replay API — clone the payload,
    user reviews, re-`queue.add`).
  - **Error triage**: failures grouped by error class, ranked by frequency,
    trended over 24h — spot regressions as they spike.
  - **Metrics page**: hourly buckets over 24h (throughput area chart,
    avg-duration/wait bars computed from job timestamps), slowest jobs,
    most-failing job types. Vendored from Workbench's job-sampling approach
    **with the one-line fix their code needs for us**: their zrangebyscore
    fast path hardcodes the `bull:` key prefix and silently returns empty
    under Senly's `senly:` prefix — the vendored copy must use the queue's
    configured prefix. (Alternative noted: enable BullMQ's native
    `metrics` option and read `queue.getMetrics()`.)
  - **Schedulers** (Senly's 11 repeatable schedulers): active list with
    cron pattern, next run, last run + duration, **Run now** (Workbench's
    clean-clone semantics: strip repeat/jobId/timestamps so the one-off
    can't collide with deterministic scheduler ids). Extended beyond
    Workbench with pause/resume and cron editing via BullMQ
    `upsertJobScheduler` — no redeploy needed.
  - **Enqueue from the UI**: compose a payload, pick queue + job name,
    ⌘↵ — validated against Senly's typed job payload contracts
    (`types/queues.interface.ts`), so Studio can offer schema-accurate
    forms Workbench can't.
  - **Open in editor**: stack-trace lines deep-link into Cursor/VS Code at
    file:line (the connector runs inside the project — paths resolve).
  - **Keyboard for everything**: ⌘K search, ⌥1-9 queue switch, R retry,
    ↵ drill in (shared with the data-peek keyboard bar).
  - **FlowProducer DAG** (xyflow+dagre, per-node status/duration, replay
    subtrees): vendored ready for when Senly adopts flows — dormant until
    then.

  Vendoring split (from source study): vendor near-verbatim with
  attribution — `core/queue-manager.ts` (read/action layer + LRU caches +
  known-state fetching), `core/discover.ts` (fallback for non-Senly
  queues), `core/types.ts` (DTO contract), `api/handlers.ts` route table,
  and the UI leaf components (json-viewer, stack-trace, status-badge,
  sortable headers, bulk bar, recharts chart wrapper, flow graph) ported
  onto `@senly/ui`; rebuild — the page/router layer (re-expressed with
  Senly's IA inside System → Jobs: Overview/Runs/Errors/Schedulers/Flows
  tabs) and the polling tiers/query-key factory adapted to the connector.
  Dashboard data is **polled** (2s counts / 5s pages / 30s metrics) —
  Workbench's model — not SSE. DB-backed job history stays out of scope
  (no jobs table; noted as a future schema decision, not invented now).

### Search

Global search = **ID-prefix router + email/phone lookup**: `cus_|pi_|txn_|sub_|inv_|evt_|whd_|price_|prod_` prefixes resolve via internalAdapter
finders; bare strings search customer email/phone; results grouped by
resource. Command palette (⌘K) on the same router. Stripe's lesson: search
should _route_, not just list.

### API Reference (internal, version-aware OpenAPI docs)

A docs.stripe.com-style reference, but **internal to Studio and pinned to
the connected instance's API version**. Senly is date-versioned
(`options.version`, default `2026-08-27`; the schema registry, event
`api_version`, and endpoint pinning all key off it) and runs locally — so
the docs a developer sees must match the version their app actually runs,
not whatever is newest on a public site.

**As built (2026-09-10).** Three pieces: a generator in `@senly/core`, a
connector lane, and a standalone documentation SPA.

**Senly owns its OpenAPI 3.1 generator.** The original plan was to reuse
the better-call `generator()` already behind the SDK's `/reference` route.
Reading it (`better-call/dist/openapi.mjs`) disqualified it: it keeps a
**module-level `paths` accumulator shared across calls**, emits **only GET
and POST** — silently dropping every PUT/PATCH/DELETE endpoint, exactly 29
of Senly's 139 documented operations (12 PUT, 3 PATCH, 14 DELETE) —
**overwrites `paths[path]`** so two methods on one path collide,
always emits an **empty `components.schemas`** (so every `$ref` in the
document dangles and renders as a blank schema), tags everything
**`Default`**, hardcodes `info.title`, and leaves rou3 `:id` syntax in the
paths. Those are not gaps to work around; each one corrupts the document.
`packages/senly/src/api/openapi/generate.ts` (exported as
`@senly/core/openapi`) replaces it with a **pure function of its inputs**:

- `buildOpenApiDocument({ ctx, version?, serverUrl? })` walks the live
  endpoint tree (`getRouterEndpoints`), so plugin-contributed endpoints
  appear without a registry, and skips `metadata.SERVER_ONLY`.
- rou3 → OpenAPI path templates (`:id` → `{id}`, `**:rest` → `{rest}`,
  bare `**`/`*` → `{path}`/`{wildcard}`, de-duplicated when repeated);
  every method on a path is its own operation; better-call's wildcard
  method `"*"` expands to the five concrete operations.
- tags come from the endpoint's declared `metadata.openapi.tags`, falling
  back to a display name derived from the first path segment, so the
  sidebar groups by resource instead of one `Default` bucket.
- `components.schemas` is resolved **through the version registry**: the
  transitive closure of `$ref`s is converted from Zod to JSON Schema
  (request schemas through zod's `input` view), schema-local `$defs` are
  hoisted into components, and `assertNoDanglingRefs` walks the finished
  document and **fails loudly** rather than shipping a broken schema. A
  component whose schema is not registered for the version resolves to
  `null` and is reported by that walk, instead of turning the whole
  document into a `generation_failed` 500.
- an endpoint that declares no `metadata.openapi.requestBody` but carries a
  real `options.body` schema gets one **synthesized** through the same
  registry path, so a write operation cannot render with an empty
  playground just because nobody hand-wrote its body block.
- `listApiVersions()` reports the registry's **non-deprecated** versions,
  with `current` the newest of those — never a version missing from the
  list, and never one `getSchema` would refuse to build.

**What it emits today** (probe over `buildOpenApiDocument` with the same
four-field stub context `packages/senly/tests/api/openapi/generate.test.ts`
uses, which reads the real endpoint tree and the real schema registry):
**86 paths, 139 operations, 51 component schemas and 24 tags** — 63 GET,
47 POST, 12 PUT, 3 PATCH, 14 DELETE — with every operation carrying
exactly one tag and a summary, 56 of them carrying a request body, and
`assertNoDanglingRefs` walking the finished document clean. better-call's
generator would have emitted 110 of those operations and collapsed the 86
paths into far fewer keys.

Purity is load-bearing rather than decorative, and it caught a real
leak: zod computes `usageEventCreateSchema.timestamp`'s default by calling
`() => new Date()`, so the emitted document changed between two builds of
the same context. The generator drops a default it had to call a getter to
read and keeps literal ones — `.default(10)`, `.default({})`, the 63 the
document carries today — because a document that differs run to run cannot
be cached per version, and a docs diff has to mean an API change.

**The connector generates in process.** It already holds the booted
instance, so there is no build step, no artifact to ship, and no way for
the document to drift from the code being debugged.
`packages/studio/src/lanes/reference/` serves two GET routes **behind the
existing token + origin guard**: `/api/studio/reference/versions` →
`{ versions, current }` (with `current` overridden to the version the
booted instance pins, when that version is registered) and
`/api/studio/reference/schema?version=<date>`. Documents are generated
once per version per connector run and cached; a failed generation is not
cached. Stable error codes: `invalid_version` (400 — validated by the lane,
because the generator throws an undiscriminable `SenlyError`),
`method_not_allowed` (405), `no_reference` (501 — the instance's context
never booted), `generation_failed` (500, first line only, no stack).

**The reference UI is a separate app, on purpose.**
`packages/studio/reference` (`@senly/studio-reference`) is a standalone
**Fumadocs + Tailwind v4** SPA with its own Vite build, which the
connector serves at `/reference/` from `reference/dist`
(`src/server/static.ts`: 308 redirect on the bare mount, immutable
caching for hashed assets, `no-store` for `index.html`, SPA fallback for
extensionless paths, 403 on traversal, and a 503 naming the build command
when the bundle is missing). Fumadocs is the fastest way to a
Stripe-grade operation page — sidebar, schema tables, playground, code
samples — but it brings Tailwind v4 and Radix, and Studio's shell is
`@senly/ui` with **no Tailwind**. A separate app with a separate build is
what lets both statements stay true; the reference is the **only** Studio
surface allowed those dependencies, and it is quarantined from
`@senly/ui` in return. The bundle itself is served **outside** the token
guard: a browser loading html/js/css cannot attach `x-studio-token`, the
bundle is the same public asset every install ships, and the guard stays
where the instance's data is (`/api/studio/**`). The SPA carries pairing
and deep links in one hash
(`#token=…&port=…&version=…&op=CreateCustomer`), the format pairing
already uses.

**Versioning, v1.** The reference documents **the version the instance
pins**, resolving every schema through the version registry; the picker
lists the registry's **non-deprecated** versions and marks the connected
one — a deprecated version is one `getSchema` refuses, so offering it would
be a dropdown entry that can only fail. There is exactly one today
(`2026-08-27`). Per-endpoint `sinceVersion` /
`removedInVersion` gating is **explicitly deferred until a second version
exists**: with one version every gate is a no-op that cannot be tested, and
the shape of the annotation should be decided against a real deprecation.

**Route metadata, back-filled.** Route metadata was never written for
documentation: 142 endpoints carried 127 `openapi()` blocks, **zero** tags
and **zero** summaries, so the first generated document grouped operations
by path segment and titled them from their operation id. The back-fill
across the route tree is **done**: all 142 endpoints now declare exactly
one `tags: ["<Resource>"]` and a short imperative `summary`, 3 of them are
`metadata.SERVER_ONLY` and excluded, and none of the 139 that reach the
document is untagged, multi-tagged or summary-less. 57 media-type `example`
payloads now ride on the high-traffic resources — 55 of them added by the
pass, across customers, payment intents, subscriptions, invoices, checkout
sessions and webhooks; Kenyan-context, integer minor units, ids in the
repo's real `<prefix>_<uuidv7>` form — which needed one type widening in
`packages/senly/src/api/utils/openapi.ts` (`SenlyOpenAPIMediaType` carries
an `example` sibling next to `schema`); the generator deep-clones
`requestBody`/`responses` wholesale, so they arrive verbatim. The
generator's first-path-segment derivation stays as the fallback for
plugin-contributed endpoints.

This doubles as the public docs pipeline later: the same generated
documents can publish to the docs site — one source of truth, Stripe-style.

### SQL console & database explorer

Layer B, powered server-side (never client-generated SQL on the wire).
The experience bar is set by three tools studied for this design:
[frectonz SQL Studio](https://sql-studio-docs.frectonz.et/) (zero-config
single-binary explorer: overview dashboards, table metadata cards with
creation SQL, infinite-scroll grids, ERD viewer),
[Conar](https://conar.app/) (Monaco + AI assist: natural-language→SQL,
plain-English filters, swappable models), and above all
[data-peek](https://www.datapeek.dev/) — **the standard**: keyboard-first,
sub-2s cold start, inline edits with SQL preview, query telemetry, watch
mode, column statistics, EXPLAIN trees, BYOK AI that never brokers traffic.

Core (Phases 7-8):

- **Explorer**: single-query introspection per dialect (pg_catalog /
  information_schema, Prisma's one-roundtrip JSON shape), count+rows CTE
  pagination, PK-inferred row edits with `RETURNING` write-back, FK peek
  popover + URL-encoded deep links, JSON cell viewer. Table pages show
  **metadata cards + creation DDL** (`SHOW CREATE TABLE` / pg DDL) — the
  frectonz pattern. Read-only mode default-off but one flag away;
  destructive edits confirm.
- **SQL console**: pg/mysql executor with `statement_timeout` + lock timeout
  set per query, EXPLAIN lint with cost gate (Supabase pattern), selection-
  aware ⌘↵ run, ⌘⇧F format, ⌘E export (CSV/JSON/TSV/INSERTs — no wizards),
  history/saved queries in localStorage (no backend), schema-aware Monaco
  autocomplete from introspection. DML allowed with per-statement
  confirmation; DDL/dangerous keywords get explicit warnings. A "run in
  transaction" toggle wraps statements explicitly — no implicit multi-
  statement transactions.
- **Keyboard-first, ⌘K everywhere** (the data-peek standard): every SQL
  surface reachable without the mouse; the command palette doubles as the
  shortcut reference.
- **Inline editing with SQL preview**: click a cell → edit → Studio shows
  the exact `UPDATE` it will run → commit or undo (data-peek pattern —
  preview-before-write fits Senly's lane-discipline rule).
- **Query telemetry**: wall time / plan time / execute time per run, shown
  in the results bar; **EXPLAIN ANALYZE rendered as a tree**, not a wall of
  text.
- **Column statistics**: one click profiles a column (min/max/avg/null
  rate/histogram/top values) — the fastest way to understand a billing
  table's shape.
- **Watch mode**: pin a SELECT, re-run on a cadence with cell-level diff
  highlights; refuses to poll anything but SELECT (data-peek semantics —
  local cadence, not SSE).

**As built (2026-09-10) — the read half.**

- **Wire contract first**
  (`packages/studio/src/lanes/database/contract.ts`): zod schemas and
  types imported by **both** the connector routes and the UI, free of
  node/browser APIs, so the two can never disagree about a query string or
  a cell encoding. The UI's URL state decodes through the contract's own
  `decodeRowsQuery`.
- **Routes** (token-guarded, GET only): `/api/studio/database/schema`,
  `/rows`, `/count`.
- **Reads are read-only and transactional.** `SqlExecutor.query` _is_ the
  transactional unit: `begin read only` → `set local statement_timeout`
  (5s) → statement → `commit` on one pinned connection, rolling back on
  failure. `set local` reverts with the transaction, so a pooled
  connection handed back to the app carries no leftover budget, and the
  read-only fence is enforced by Postgres itself, not by string matching.
  Since `89c7003` the unit opens with one statement more: the connection is
  probed for a transaction the lane did not open and refused if it finds
  one, before any `begin` is sent (`OWN_TRANSACTION_COLUMN`,
  `inheritedTransaction`). That guard is not the console's alone — `readOnly`
  wraps every driver shape `resolveSqlExecutor` recognises, so the explorer's
  reads carry it too; the console block below carries the reasoning.
- **Introspection** is one pass over `pg_catalog` per capture: columns
  (type, length, nullability, default, generated, enum members), primary
  keys, foreign keys (with on-delete/on-update), indexes, and `reltuples`
  as `approximateRowCount` (null before the table is analyzed — an
  estimate that lies is worse than none). `senlyOwned` comes from the
  instance's compiled `$schema`, so the sidebar can separate Senly's
  tables from the host app's.
- **Rows**: identifiers validated against the snapshot, every value bound,
  the filter operator set from the contract, and the primary key always
  appended to `ORDER BY` so offset paging cannot repeat or skip a row. The
  page size is bounded twice: the wire schema rejects a `limit` above
  `ROWS_LIMIT_MAX` (200) as `invalid_query` — a client error named rather
  than a silently shortened page — and `readRows` clamps again so an
  in-process caller cannot widen the read either. Cells cross the wire
  JSON-safe: bigint/numeric as decimal strings, `bytea` as
  `{ $bytes, length }`, timestamps as ISO strings, json/jsonb parsed
  through.
- **Stable error codes** rather than driver classes: `no_sql_access` (the app
  passed an adapter factory, so no driver survives on `options.database`
  and raw reads are impossible), `unsupported_dialect`, `unknown_table`,
  `unknown_column`, `invalid_query`, `timeout` (SQLSTATE 57014),
  `query_failed`. Each maps to an HTTP status and to a UI panel that
  explains the cause instead of showing a stack.
- **Driver text on the wire: the primary message line, and only that.**
  `query_failed` carries the driver's message with everything after the
  first newline dropped (`toDatabaseError`, `src/lanes/database/errors.ts`),
  so `DETAIL`, `HINT`, position markers and stacks never leave the
  connector; a console run prefixes what survives as `statement N of M
failed: <primary line>`. This is where the database lane parts company
  with the domain lane, which returns a fixed sentence and logs the driver
  text instead. The trade is deliberate: a console caller wrote the SQL and
  can already read the schema, so `cannot execute INSERT in a read-only
transaction` or a syntax error's own wording is the only text that makes
  the failure actionable, while the fields that could carry facts the caller
  did not supply are stripped before the message is built.
- **Postgres only today** (`KyselyDatabaseType` has a single member).
  Studio does not import `kysely` — the driver shapes are matched
  structurally, so Studio is not pinned to the app's kysely release.
- **Explorer UI** (`packages/studio/ui/src/routes/database/**`) at
  Drizzle Studio's measured density: a 208px table list (schema selector,
  search with `/`, Senly vs Application grouping, abbreviated row counts),
  one 48px toolbar (panel collapse, **DATA** / **STRUCTURE** tabs,
  Filters · Sort · Columns, query time, page size, paging, refresh), a
  virtualized grid on 32px rows with 12px/16px monospace cells, compacted
  type badges, foreign-key values as reference pills, drag-resize with
  full-width fill, a roving active cell with `Mod+C`, and a row sheet.
  STRUCTURE renders columns, indexes and foreign keys from the snapshot.
- **State lives in the URL** (table, schema, view, sort, filters, limit,
  offset), so any view is a shareable link that cold-loads identically —
  and every field self-heals through `.catch(…)`, so a hand-edited link
  degrades to the table's first page instead of an error boundary
  (`?limit=10000` becomes the default 50, which is also why nothing the UI
  sends can trip the lane's over-max rejection). Counts are estimates until
  asked: the exact count is an on-demand button, not a cost paid on every
  page.
- **No writes.** The lane was read-only in both senses at this point:
  inline cell edits are still ahead, the console's DML shipped confirmed
  on 2026-09-14 (its As-built block follows), and the console's fence is
  Postgres' own, not a keyword blocklist.

**As built (2026-09-13) — the SQL console.**

- **Two routes, one transaction, one fence.**
  `POST /api/studio/database/query` takes `{ sql, runId, timeoutMs?,
rowLimit? }` and answers a `QueryResult` of per-statement results;
  `POST /api/studio/database/cancel` takes `{ runId }` and answers
  `{ cancelled }` — `false` for a late click on a finished run, which is not
  an error. Both are token- and origin-guarded like every other route. The
  run goes through the same `begin read only` → `set local
statement_timeout` → statement → `commit` unit the explorer's reads use;
  `/cancel` opens no transaction of its own — it aborts the run's own
  controller, and the `pg_cancel_backend` that follows runs as one statement
  on a second connection. Read-only is enforced by Postgres, never by string
  matching. A run is one transaction, so a failure at statement 3 of 5 rolls
  back 1 and 2 and never sends 4 and 5: there are no partial results. The
  fence is not `begin read only` alone: because the pool belongs to the
  developer's own application, a connection can arrive already inside a
  transaction the lane did not open, and there `begin read only` would
  nest — Postgres warns and applies nothing — while the closing `commit`
  would end the app's transaction and commit work that is not the lane's. So
  every path that opens a transaction probes `transaction_timestamp() =
statement_timestamp()` _before_ `begin`, which is true exactly when nothing
  was open before that statement, and refuses an inherited connection
  without having written to it at all. An unreadable answer counts as
  inherited: a boundary that cannot be read is not one. The residual is a
  missed detection, never a false refusal, and it needs the app's `begin` and
  the probe to land on the same microsecond across two round trips.
- **Bounded four ways**: `QUERY_SQL_MAX_CHARS` (100 000) on the document and
  `QUERY_STATEMENTS_MAX` (10) on the split are refused before anything is
  sent; `QUERY_ROWS_MAX` (500) is clamped off the request before the run and
  enforced by the cursor's own `fetch forward`; `QUERY_BYTES_MAX`
  (8 MiB) is spent as the run proceeds. `truncated` says so rather than
  leaving a silently short answer. The timeout is the caller's up to
  `QUERY_TIMEOUT_MS_MAX` (30s), defaulting to 10s.
- **A result's bytes are bounded, not just its rows.** The row cap alone left
  the size of a result open: one statement returning 500 rows of multi-MB
  `jsonb` or `bytea` — an audit-log table is the ordinary case — is fast
  enough that `statement_timeout` never fires and small enough that the row
  cap never trips, yet it buffers every cell inside the connector, which runs
  in the developer's own app process. So one `QUERY_BYTES_MAX` ledger of
  8 MiB is created per run and spent across the whole document — not per
  statement and not per cell, because the connector holds every statement's
  rows at once and serializes them as one body. It covers both formats: rows
  pages, the text-format EXPLAIN that has no row cap of its own, and a
  `format json` plan, which is priced before `parseExplainJson` normalizes
  it. Rows are priced from the driver's own values before anything is
  encoded — `cellCost` sizes a `bytea` by `byteLength` arithmetic rather than
  base64-encoding it to find out — so a row that does not fit is never built:
  there is no base64 inflation at 4/3, no intermediate binary string and
  nothing for `JSON.stringify` to copy. A statement stopped this way reports
  `truncated: true` with `truncatedBy: "bytes"`, against `"rows"` for the
  cap, because the two are fixed by different edits: a smaller `rowLimit`
  versus a narrower projection. The console reads that field rather than the
  bare bit: the badge names the limit in the units the limit is set in
  (`capped at 500` against `8 MiB budget`) and the notice names the edit that
  answers it, with the text-format plan — which has no row cap to hit —
  counting plan lines and naming the trailing `Planning Time:` and
  `Execution Time:` lines it lost. An answer carrying the bit without the
  cause, from a connector of another release, gets the fact both causes share
  and no prescription, because the wrong guess costs the reader the query
- **Confirmed DML since 2026-09-14; SELECT and EXPLAIN only before that.**
  A write-classified statement the parser cannot call DML is refused as
  `write_statement` (403) naming its kind and index, before anything opens
  — and so are a locking read and `SELECT … INTO`, which Postgres would
  also refuse. The spec's "DML with per-statement confirmation" shipped as
  a per-document one: `INSERT`/`UPDATE`/`DELETE` (with `WITH`,
  `ON CONFLICT`, `RETURNING`) are never executed on the first ask — the
  reply is `409 confirmation_required` with a parsed preview and a
  single-use token bound to the document's sha256 and the served
  `schemaHash` — and the resubmission carrying the token runs each write
  statement alone in autocommit while reads keep their `begin read only`
  segments in document order. Drift, expiry and a read-only connector
  answer `schema_drift`, `confirmation_expired` (both 409) and
  `read_only_connector` (403); the codes with the read half are
  `too_many_statements` (400), `write_statement` (403) and `cancelled`
  (499). Spec and As-built:
  `docs/superpowers/specs/2026-09-14-studio-sql-console-dml-design.md`.
- **Cancel is Postgres' own.** `/cancel` runs `pg_cancel_backend` from a
  second connection; the lane's run map holds an `AbortController` rather
  than a pid, because Postgres reuses backend pids and a surviving entry
  could let a late click cancel an unrelated query in the developer's own
  database. A cancel and a timeout share SQLSTATE 57014, so the lane
  discriminates on `signal.aborted` before mapping the driver error. Losing
  the client cancels the run too: the signal is the _response_ closing with
  `writableFinished` false, not the request, which has already closed by the
  time the body is read.
- **The statement splitter is dialect-aware**, handling dollar-quoted strings,
  single- and double-quoted literals, `E'…'` escape strings and both comment
  forms rather than splitting on `;` — lifted, with attribution, from
  data-peek's `sql-parser.ts` (MIT © 2024 Rohith Gilla). It carries no depth
  machine for routine bodies: the body of a `CREATE FUNCTION` reaches the
  splitter either dollar-quoted or as a string literal, and both are already
  opaque to it. The one form that is not — a PG14 `BEGIN ATOMIC … END` body,
  whose interior `;` does split it — can only appear inside `CREATE FUNCTION`
  or `CREATE PROCEDURE`, so the fragment carrying that keyword classifies as
  `write`, and a run is refused at its first write statement before a
  transaction opens. Interior fragments of a multi-statement body can
  classify as `rows` on their own — `begin atomic select 1; select 2; end`
  splits three ways, and the middle one reads as a plain `select` — but the
  refusal is reached at the first fragment, so none of them is ever sent; a
  body that splits past ten fragments is refused as `too_many_statements`
  instead, equally before anything runs. An unterminated quote, dollar-quote
  or block comment consumes the rest of the document and Postgres reports
  the syntax error, rather than the splitter inventing a recovery point the
  user did not type.
- **EXPLAIN ANALYZE is a tree**, parsed from `FORMAT JSON` into
  `ExplainNode { label, costTotal, rowsPlanned, rowsActual, actualMs,
parentRelationship, subplanName, detail, children }`, depth-capped at 256
  levels, with unrecognised plan lines kept as display detail rather than
  dropped — so `BUFFERS` output appears without the parser knowing about it.
  Self-time excludes a materialized CTE branch by
  `subplanName?.startsWith("CTE ")` and nothing broader, so a scalar InitPlan
  and a correlated SubPlan are each counted exactly once. `subplanName` is in
  the shape precisely because that rule reads it (`isMaterializedCte`), and
  because the parser folds it into the node's own `label`;
  `parentRelationship` is normalized beside it — Postgres reports the pair
  together, and it is what an `InitPlan`/`Outer`/`Inner` position would be
  read from — but nothing reads it today, so it is carried, not relied on.
- **CodeMirror 6, not Monaco.** The spec named Monaco (~line 588); the shell
  is a browser bundle that boots in under two seconds, and Monaco is ~3MB
  plus worker plumbing. The seven editor packages measure 395 KB raw /
  128 KB gzipped and are loaded only when the console mounts, so they cost
  the shell's boot path nothing; they bring a real Lezer SQL grammar and take
  schema-aware completion straight from the introspection snapshot. This
  overrides the "no syntax-highlighting dependency" rule in
  `docs/superpowers/plans/2026-09-11-studio-code-colour.md`, which is amended
  to record it.
- **⌘⇧F formats, for 20 KB gzipped.** `sql-formatter` is imported as
  `formatDialect` + `postgresql` rather than through its barrel: 73.7 KB
  minified / 20.0 KB gzipped against 295.1 / 76.5 for every dialect. About
  3 KB of that is nearley's _runtime_ interpreter, which sits on the
  formatter's core parse path and no import style shakes out; the generator
  proper never ships.
- **⌘E exports CSV, TSV and JSON**, each as a download or a clipboard copy.
  CSV is RFC 4180 with NULL as an empty field and an empty string quoted; TSV
  is Postgres text format with NULL as `\N`; JSON is the lossless one, where
  `bytea` keeps its `{ $bytes, length }` envelope. **INSERT statements are
  not offered**: a console result has no single source table — a join has
  two, an expression none — and the wire contract carries no per-column table
  identity, so an INSERT would have to invent a table name. The menu shows
  the row disabled with that reason rather than hiding it.
- **History and saved queries are localStorage, no backend**, keyed on
  `${environment}:${appName}` from the handshake — _not_ on the pairing: the
  connector rotates its token every run and binds across 4983-4993, so a
  pairing-derived key would empty the trail on every restart. History caps at
  100 entries and 256 KiB of SQL, collapses consecutive identical runs, and
  gives up the disk copy before it gives up the run just made. Saved queries
  keep a name (80 chars), the SQL and two timestamps — folders, tags, pins,
  usage counts and descriptions were all cut — and a full store (200) refuses
  a new name rather than evicting authored work. An origin that refuses a
  write also refuses enumeration, so every `storage.length` reachable from a
  failed write is guarded.
- **Three palette entries, no new palette.** The console contributes
  `Query history` (⌘⇧H), `Saved queries` (⌘⇧O) and `Save this query…` (⌘S) to
  the existing action registry, so the ⌘K palette lists them with their
  shortcuts and drops them when the console unmounts. The pickers themselves
  are dialogs that reuse the palette's markup, because a run trail is data,
  not commands.
- **The journal records that a run happened, never its SQL.** A console
  request writes one NDJSON line carrying `lane`, `actor`, `op`, `method`,
  `url.pathname`, `outcome` and `status` — and nothing else. The SQL travels
  in a POST body the journal never reads.
- **Out of this phase, by name**: column statistics, watch mode, inline cell
  editing (the write path it needed landed 2026-09-14; the surface is
  still ahead), the EXPLAIN cost gate the table in section E names, the
  "run in transaction" toggle (per-statement autocommit is the only write
  mode, by the DML phase's own ruling), and `lock_timeout`. The console
  bullet above promises "`statement_timeout` + lock timeout set per
  query"; a read sets only `set local statement_timeout`, and a write's
  budget rides a session-scoped `set statement_timeout` a `finally`
  resets. Deferred rather than dropped, because `statement_timeout`
  already bounds a lock wait by the clock — a statement blocked on a lock
  is cancelled at the same deadline as one blocked on work, so the
  separate knob changes the error the developer reads, not how long they
  wait for it. Now the write path has landed, it is worth adding when a
  blocked `UPDATE` needs to say _why_ it gave up.
- **Driver-side row buffering stays unbounded, by name and by choice.** The
  byte budget above bounds what the connector allocates _on top of_ the
  driver; it does not bound what the driver itself buffers. `fetch forward
rowLimit + 1` still lands up to 501 `pg` row objects — the cap plus the one
  row whose existence is how truncation is known — in the developer's app
  process before the console prices the first one. Bounding that too would
  mean fetching in small pages with byte accounting between round trips,
  turning one round trip per statement into N — a deliberate non-choice, not
  an oversight. What the budget does remove is the multiplication that made
  the peak several times the payload: base64 at 4/3, plus the full
  `JSON.stringify` copy, plus the encoded tree held alongside the driver's own
  rows.
- **The budget prices the encoded tree, not the escaped body.** `cellCost`
  charges a string its own length, which is exactly what the encoded rows
  hold — the encoder carries strings by reference rather than copying them.
  `JSON.stringify` then escapes `"`, `\` and the C0 controls on the way to
  `respond`, so the body written to the socket can be a multiple of the size
  the ledger approved: over 8 MiB of priced text, ordinary prose serializes at
  1.0x, quote- or backslash-heavy text at 1.9x, and a text column of `chr(1)`
  at 5.7x — `\u0001` is six characters, and Postgres stores it where it
  refuses `chr(0)`. That copy is the same class of on-top-of-the-driver
  allocation the budget exists to bound, and it is left unbounded for the same
  reason the buffering above is — both levers cost more than the gap. Charging
  the worst case blindly means 6 bytes per character, truncating ordinary text
  at 1.3 MiB of the 8; charging the real escape cost means reading every
  character of every cell, which turns an O(1)-per-cell price into one that
  scans the whole payload (~6x the pricing pass, +0.2s on an 8 MiB document)
  and still cannot be short-circuited, because the expansion is wherever the
  characters are. The lever worth pulling, if a payload ever lands at 45 MiB,
  is to stop serializing the document as one string: streaming rows out would
  price and pay in the same pass, and the escape would be counted as it is
  written.

Later (Phase 9 polish):

- **ERD viewer**: interactive entity-relationship diagram from the
  introspected FK graph (frectonz/data-peek pattern — trivially valuable
  for Senly's 49-table schema; relations already known to the schema
  registry).
- **AI assist, BYOK**: natural-language→SQL and plain-English filters
  (Conar's core, data-peek's BYOK discipline): keys configured locally in
  the connector, never brokered through our servers; generated SQL lands in
  the editor as untrusted text the developer reviews and runs — never
  auto-executed.
- **Missing index hints** and **health monitor** (active queries, locks,
  table sizes, kill-query) — Postgres-first, MySQL best-effort.
- **Data masking**: blur sensitive columns for demos/screenshots, seeded
  from Senly's existing redaction config (`@senly/logger` redact rules) so
  phone numbers stay masked consistently across logs and Studio.

---

## D. Technical architecture

```
Browser → https://studio.senly.app        (hosted UI — our domain)
  │  session-bound: pairing token issued by the local connector
  │  cross-origin fetch to http://127.0.0.1:<port> (see security)
  ▼
senly studio [instance-path]  (bin from @senly/studio — the LOCAL CONNECTOR)
  │  imports the APPLICATION'S OWN MODULE (default ./src/senly.ts, or a
  │  positional path / --instance <file>) and finds the constructed senly
  │  instance by shape: an export with both `options.database` and `handler`
  │  — the same resolution the Senly schema CLI's --instance uses. There is
  │  NO senly.config.* file, ever: the developer's code where they call
  │  createSenly is the single source of truth, imported under SENLY_STUDIO=1.
  │  flags: --port --host(127.0.0.1) --no-open --read-only --dev-ui [port]
  ▼
Connector — in-process node:http server, free port range 4983-4993
  │  serves: /api/studio/* JSON RPC + SSE, /api/studio/database/* (read),
  │           /api/studio/domain/{overview,customers,customers/<id>} (read),
  │           /api/studio/reference/{versions,schema} (OpenAPI 3.1 for the
  │           instance's pinned API version, generated in process);
  │           serves the shell bundle at / and the reference SPA at
  │           /reference/ — both unguarded static assets, the offline half
  │           of "one build, two deployments" (studio.senly.app stays the
  │           primary experience)
  │  auth: per-session random token (pairing), Origin pinned to
  │        studio.senly.app (+ localhost fallback UI origin), 127.0.0.1 bind
  │  handshake: { connectorVersion, protocolVersion, apiVersion } — the
  │        hosted UI adapts to the connector AND renders version-correct
  │        API docs (Drizzle's decoupled protocol-version pattern)
  ▼
┌──────────────────────────────────────────────────────────────┐
│ Domain lane (Layer A)                                        │
│   senly = await createSenly(config) with SENLY_STUDIO=1      │
│   writes → senly.<ns>.<op>()  (same endpoint tree the API    │
│            serves — one business-logic implementation)       │
│   reads  → ctx.internalAdapter.* (cursor paginated, typed)   │
│ Infra lane (Layer B)                                         │
│   SQL/introspection → the app's own driver, read-only txns   │
│   reference → buildOpenApiDocument(ctx) from @senly/core     │
│   jobs  → senly.$queues (BullMQ getJobs/counts)              │
│   live  → SSE proxy to /events/stream + /logs/stream         │
└──────────────────────────────────────────────────────────────┘
  ▼
Database (pg/mysql) · Redis (BullMQ) · Providers (Daraja) · Email/Storage
```

**Why hosted UI + local connector (the Drizzle topology, minus its holes):**
the UI updates independently of the installed package (no lockstep
releases), one URL to bookmark, and the pairing token + origin pinning fix
what Drizzle shipped open. All data still flows browser ↔ localhost —
query results, payloads, and logs never transit our servers; the hosted
page only ships code.

**As built**, that offline path is the connector's root mount:
`src/server/shell-bundle.ts` serves `packages/studio/ui/dist` at `/`,
resolved from `import.meta.url` rather than the cwd (the connector runs in
the user's project directory). The bundle is built with vite's `base: "./"`
so one build can also be served from a hosted subpath, so the connector
injects `<base href="/">` — otherwise `/customers/123` would look for its
scripts under `/customers/assets/…` and a deep client route would not
survive a reload. Hashed assets are immutable, `index.html` is `no-store`,
and an install with no bundle yet gets the environment-banner page with the
one line that fixes it (`bun run --cwd packages/studio build:ui`) instead
of a blank 404 — a document request falls back to that page, an asset
request 404s, because html under a `.js` url is a mime error the browser
reports instead of the real problem. `/api/**` bottoms out with a JSON 404
**before** the root mount, so a client fetching a route that does not exist
never receives a page it cannot parse. Like `/reference/**`, the mount sits
outside the pairing guard: a browser loading a document cannot attach
`x-studio-token`.

Boundary rules:

2. **UI → connector**: the hosted UI at `studio.senly.app` (or the bundled
   localhost fallback) talks to one JSON RPC surface (`/api/studio/*`),
   token-authed, versioned envelope; SSE for events/logs. Cross-origin
   calls carry the pairing token and are accepted only from the pinned
   origins. The UI never sees DB credentials, Redis, or provider secrets.
3. **Studio server → Senly**: `createSenly()` in the Studio process with
   `SENLY_STUDIO=1` (already implemented in `init/base.ts:196-204` — skips
   env validation for local developer sessions). One gap: `init()` also
   starts BullMQ workers and repeatable schedulers
   (`context/init.ts:149-161`), which Studio must NOT duplicate alongside
   the host app — Phase 1 extends the `SENLY_STUDIO` flag to boot the
   context (adapter, queues, endpoints) without workers/schedulers, so
   Studio observes while the host app's own process operates.
4. **Shutdown**: SIGINT/SIGTERM → server.close + SDK `$context` teardown;
   exit code 1 on boot errors (Drizzle's `exit(0)` anti-pattern avoided).

### UI stack policy (owner directive, 2026-09-08)

- **Design system**: all Studio UI is built on `@senly/ui` (the existing
  shadcn-style component library) — no parallel component set, no other UI
  kit.
- **TanStack-first packages**: wherever a frontend library need exists, use
  the TanStack option before any alternative — Query (data), Router
  (routing), Table (grids), Virtual (large lists), Form (forms), Store
  (state), and **`@tanstack/hotkeys`** for the keyboard layer.
- **Hotkeys-first UX**: every surfaced action has a binding (⌘K palette,
  G-then-letter navigation, per-view shortcuts); TanStack Hotkeys' devtools
  and cheatsheet utilities ship in dev builds.
  - **As built:** ⌥1-9 was replaced by `G` then a letter (`G` `I` →
    Invoices), one unique letter per routable nav item in `shell/nav.ts`
    (`goKey`), listed in ⌘K as "G then I". While a `G` is pending the next
    key only finishes the sequence, so a page's single-key action (`E` edit)
    never fires with it; bare keys also stand down inside an open dialog or
    menu. Dev builds `console.error` any two actions sharing a binding.
- Any UX/DX improvement with clear value (command palette, keyboard
  shortcuts, optimistic updates, skeleton states, shareable URLs) defaults
  to in-scope when its phase touches that surface.
- **UI dev flow** (as built): `bun run dev:ui` in `packages/studio` serves
  the app from Vite on port 4400 and proxies `/connector/*` to the running
  connector, so dev traffic is same-origin — no CORS preflight, no Chrome
  Local Network Access prompt, and no dev-only entry in the connector's
  origin allowlist. The proxy answers `599` when the upstream connection is
  refused, so the UI renders the same "no connector" state it shows in
  production, where the direct fetch simply throws. The connector's
  `--dev-ui [port]` flag prints a third pairing line with the run's token
  already spliced in (`Dev UI pairing: http://localhost:4400/#token=…&port=…`),
  so pairing the dev UI is one click instead of a copy-paste.
- **Pairing is captured on `hashchange` as well as page load**: following a
  fresh pairing link from an already-open Studio is a hash-only navigation
  that never reloads the document, and the handshake query is keyed by
  pairing so a new connector run cannot read the previous run's cached
  error. The reference SPA does the same (`reference/src/app.tsx`), for the
  same reason: without it a fresh link into an already-open reference keeps
  showing "not paired" or a stale 401 while the address bar carries
  perfectly good credentials.
- **Settings live behind a gear at the bottom of the nav** (as built), the
  way Drizzle Studio does it — appearance, environment, connector /
  protocol / API versions, the connector target, and the session actions
  that used to be palette-only. The header carries the work, not the
  chrome; the environment banner still renders above everything for a
  non-development connector.

### Package architecture

```
packages/studio          → @senly/studio   (single package, drizzle-kit style)
  src/cli.ts             bin: senly-studio (+ future `senly studio` delegation)
  src/server/            instance resolution, HTTP server, token auth, RPC
                         routes, static hosting for the shell bundle (/) and
                         the reference bundle (/reference/)
  src/lanes/domain/      overview counters + customer reads through
                         internalAdapter (writes stay on SDK callables)
  src/lanes/database/    introspection + read-only SQL executor (postgres)
  src/lanes/reference/   OpenAPI generation, per-version cache, versions route
  src/lanes/jobs.ts      BullMQ inspection
  ui/                    React app (reuses @senly/ui components) — one build,
                         two deployments: bundled into the package as the
                         offline/local fallback, and published to
                         studio.senly.app (the primary experience) from CI
  reference/             @senly/studio-reference: the standalone Fumadocs +
                         Tailwind v4 documentation SPA, built separately and
                         served by the connector at /reference/
apps/studio-fixture      → @senly/studio-fixture (private): the host app
                         Studio is developed and verified against
```

One package, not five. `@senly/studio` depends on `@senly/core` (embedded
SDK) and `@senly/ui` (existing shadcn-style component library). Splitting
out `studio-ui`/`studio-server` happens only when a second consumer exists
(YAGNI — the brief's own rule). Installed standalone like drizzle-kit:
`bunx @senly/studio` or as a devDependency with a script. The one
deliberate exception is `reference/`: it is a sibling app with its own
dependency set precisely so Fumadocs' Tailwind/Radix stack cannot leak
into the `@senly/ui` shell (section C, API Reference).

**Development harness (as built).** `apps/studio-fixture` exists so Studio
is always built against real SQL — real Postgres enums, real foreign keys,
real `information_schema` — instead of a mock. It runs
`postgres:16-alpine` and `redis:7-alpine` on deliberately non-default host
ports (55432 / 56379), applies the generated Senly DDL (49 tables) and
seeds deterministic rows across ten tables (fixed clock, one PRNG seed,
index-derived UUIDs), so screenshots and tests stay stable:

```bash
cd apps/studio-fixture && bun run up && bun run seed   # containers + data
bunx senly-studio ./apps/studio-fixture/src/senly.ts   # from the repo root
```

Redis is required even though Studio enqueues nothing: `createSenly`
builds its BullMQ queues on every boot, and studio mode only skips workers
and repeatable schedulers. `bun run down` removes the containers and keeps
the named volume, so the seeded data survives a restart.

**Build and deployment (as built).** The shell UI reaches turbo's graph
through `packages/studio`'s own `"build": "bun run build:ui"`, overridden
in `turbo.json` as `@senly/studio#build` because its output is
`ui/dist/**` rather than the base task's `dist/**`. That override also
`dependsOn` `@senly/studio-reference#build`: `src/server/static.ts`
resolves the reference bundle relative to its own module, so a built
`@senly/studio` shipped without `reference/dist` is incomplete. The
reference app is only reachable from the root `build` because it is listed
in `workspaces.packages` and filtered in by path
(`--filter=./packages/studio/reference`) — `--filter=./packages/*` does not
match a nested path. `bun run build:studio` builds the pair.

Two conditions the shell build has to get right, both silent when wrong:
`ui/vite.config.ts` resolves `@senly/ui/*` through `dev-source` **only for
the dev server** — in a build that condition pulls in the package's source
barrels, whose bare `import "./components/<name>.css"` statements are
tree-shaken away, and the bundle ships without a single component style; a
build resolves the published entrypoints instead. And `@senly/ui`'s own
asset build refuses to run unless `NODE_ENV=production`, because Bun picks
React's JSX runtime at startup and anything else emits `jsxDEV`, which does
not exist in a consumer's production React.

**`@senly/core` must be built before the studio suite or the connector
runs.** `@senly/core/openapi` resolves through the `dev-source` condition
for tsc but through `packages/senly/dist/api/openapi/generate.js` at
runtime, so a fresh checkout that skips the build fails with a
module-not-found on the reference route alone — exactly the failure nobody
attributes correctly. Two things encode the ordering: `turbo.json`'s
`test` task carries `dependsOn: ["^build"]`, and `.github/workflows/ci.yml`
runs `bun run build` before `bun run test`. The root `test` script stays a
single `vitest run` across every package rather than a turbo fan-out —
splitting it would fragment the suite — so the dependency only applies to
`turbo run test`, which is what a local cold run uses.

The hosted half is a Cloudflare assets-only Worker:
`packages/studio/wrangler.jsonc` publishes `ui/dist` at `studio.senly.app`
with `not_found_handling: "single-page-application"` and **no `main`** —
there is no server-side code, because the dashboard talks to the user's
local connector straight from the browser — and
`.github/workflows/deploy-studio-ui.yml` deploys it on pushes to `main`
plus `workflow_dispatch` (gated on the ref, so a dispatch aimed elsewhere
cannot ship), with every action pinned by SHA.

---

## E. Domain vs database operations (the critical decision)

| Operation                                                                                                        | Path                                                      | Rationale                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create/update/delete customer, product, price, discount, subscription, invoice, checkout, payment intent, refund | **SDK callables** `senly.<ns>.<op>()`                     | identical code to the mounted API: validation, events, webhook fan-out, ledger writes all fire; `API behavior === Studio behavior`; actions appear in events/audit logs (Stripe property) |
| List/detail reads                                                                                                | `ctx.internalAdapter.*`                                   | the typed read surface the API itself uses; cursor pagination built in                                                                                                                    |
| Retry/replay webhook delivery                                                                                    | SDK `webhookDeliveries.replay` (+ expose event replay op) | business semantics, not row updates                                                                                                                                                       |
| Job retry                                                                                                        | BullMQ `queue.retryJob` via `$queues`                     | job state is Redis-owned                                                                                                                                                                  |
| Table browsing, row filtering                                                                                    | direct SQL (read)                                         | Layer B exists precisely for raw inspection                                                                                                                                               |
| Table row editing, record create/delete/duplicate                                                                | direct SQL (write) via explorer                           | fenced lane, confirmations, read-only switch — a developer tool privilege, never a domain shortcut                                                                                        |
| SQL console                                                                                                      | direct SQL with timeouts + cost gate                      | as above                                                                                                                                                                                  |

Rule: **if a domain concept exists for the entity, Studio writes through it;
raw SQL writes are confined to the Database lane and marked as such.**

As built (2026-09-12): the domain write surfaces carried a "domain operation"
badge explaining that the write runs the API's own callable. It was removed -
the note restated what the screen already is, and the lane it contrasted with
ships no write affordance at all, since the database executor runs every
statement in a read-only transaction. The distinction now lives where it is
load-bearing: the route table, the RPC journal's `lane` field, and the
read-only refusal.

### Security model (first-class, minimal)

- Bind `127.0.0.1` by default; `--host` exists but prints a warning.
- **Pairing token (hosted-UI model)**: the connector generates a random
  session token at boot and prints a pairing URL
  (`https://studio.senly.app/#token=<token>&port=<port>`). The hosted UI
  stores it for the session and sends it as `x-studio-token` on every call;
  the connector rejects any request without it. A token alone is not enough:
  the connector checks `Origin` against the pinned allowlist
  (`https://studio.senly.app` + the bundled localhost fallback origin) and
  answers the Chrome Private-Network-Access preflight only for those
  origins — closing the Drizzle hole where ANY website could run SQL. Token
  rotates per connector run; `senly studio --revoke` invalidates.
  Cross-origin data policy: all query results/payloads/logs flow browser ↔
  localhost only; our servers serve static UI code, never data.
- `--read-only`: SDK lane restricted to reads (Prisma's unused whitelist
  idea, actually enforced), SQL executor pinned to a read-only session
  (`default_transaction_read_only` / mysql equivalent).
- Environment awareness: `NODE_ENV`-driven banner (persistent colored bar +
  page badge) — Development/Test/Staging/Production; production requires
  typing the app name to confirm, once per session.
- Destructive confirmations: DELETE-class SDK ops, SQL DELETE/UPDATE/DROP/
  TRUNCATE, row deletes in explorer.
- No remote access story, no tunnel exposure (the cloudflare tunnel plugin
  is for provider callbacks, not Studio).
- **What the allowlist buys, restated after the SQL console (2026-09-12).**
  On the database lane, allowlisting `https://studio.senly.app` used to buy
  a compromised version of that origin three GET routes: the schema
  snapshot, a rows page capped at 200, and a count. It now buys arbitrary
  read-only SQL against the developer's own application database, at the
  app's own DB role, on every machine with a paired console open. The token
  never reaches that origin's server: it is delivered in the URL fragment
  (`src/server/launch.ts`), so it is absent from the hosted server's logs
  and from any `Referer`. The residual risk is the page's own JavaScript —
  whoever controls the bytes the browser runs controls the token the browser
  holds. Subresource integrity, a strict CSP on the hosted page, and
  deploy-signing are proportionate to that asset and are what the Phase 2
  hosted-UI hardening below has to deliver.

### Triage amendments (independent review, 2026-09-09 — all owner-approved)

- **Streaming auth = fetch-streaming.** All SSE surfaces (events/logs) are
  consumed via `fetch()` with the `x-studio-token` header — never
  `EventSource`, which cannot set headers. The UI implements retry +
  `Last-Event-ID` resumption itself. No ticket endpoints, no credentials in
  query strings.
- **Token-in-hash hygiene**: hosted UI stores the pairing token in
  `sessionStorage` (never localStorage), strips the hash via
  `history.replaceState` after capture, and ships a strict CSP with zero
  third-party scripts.
- **Hosted-UI hardening, staged**: hardened CI-only publish account + CSP +
  deployment transparency when the hosted UI first deploys (Phase 2);
  `--read-only` is the default outside Development from Phase 2 — in
  Development it is reached only through the explicit `--read-only` flag
  (`resolveReadOnly` in `src/server/launch.ts`, mirrored into the handshake
  and so into the shell badge and the connector's mutation gate). The
  connector-side append-only audit log of every RPC (lane, op, actor) landed
  with **Phase 2's writes**, not Phase 3 (`src/server/journal.ts`, section
  C). The SQL-write lane flag has no owner yet, because the database lane is
  read-only and nothing writes raw SQL to flag. The hosted origin is
  RCE-by-design into paired connectors — it is treated as a production
  trust boundary, not a static site.
- **LNA-denied recovery**: if Chrome's one-time Local Network Access prompt
  is denied, the documented recovery is the bundled localhost UI (same
  build), which is never LNA-gated. Safari's https→loopback mixed-content
  treatment is less settled than Chrome/Firefox — the localhost fallback
  sidesteps it.
- **Instance resolution contract** (Phase 2): explicit named export `senly`
  wins → unique shape match → hard error listing every candidate export
  found. The chosen export is logged. Contract: the instance module must
  not side-effect at import (documented); the connector imports it in a
  **child process** (crash isolation + restart-on-edit).
- **Environment derivation**: `--env development|test|staging|production`
  flag overrides; NODE_ENV is the fallback; production still requires
  typing the app name once per session. The banner never trusts an
  unvalidated NODE_ENV alone.
- **Actor attribution**: domain-lane writes execute with a `studio:dev`
  actor so events/audit logs attribute Studio actions correctly (the
  Stripe property). **As built: half of this is unimplemented.** `studio:dev`
  reaches the RPC journal and nothing else — `audit_logs.actor_type` is the
  closed Postgres enum `audit_actor('PROVIDER','SYSTEM','API')`, so a Studio
  write is audited as `API` (honest as far as it goes: it runs the API's own
  endpoint) and a measured live write left `actor_id` empty. Closing it needs
  either a migration adding an enum member or caller-actor plumbing through
  `packages/senly`'s callables; see the gaps under section F.
- **Version compatibility is owned**: the handshake's `apiVersion` is read
  from the imported instance's own resolved core (never studio's
  dependency copy); a compat CI matrix (published connector range × hosted
  UI) plus `minConnectorVersion` in the handshake + upgrade banner is a
  Phase 2 deliverable.
- **`--revoke` is cut** — per-run token rotation makes it moot.
- **Origin allowlist evolution**: allowlist is versioned with
  `protocolVersion`; `--extra-origin` exists for preview deployments.

### Extensibility (design-for, don't build yet)

The Studio server derives its resource tree from the **same sources the SDK
already exposes**: `senly.$context.pluginEndpoints` (plugin RPC namespaces),
`pluginSchemas` (plugin tables → explorer entries), `pluginEvents` (plugin
event types → timeline/filters). A plugin contributing endpoints/tables/
events therefore appears in Studio without a Studio-specific registry — the
navigation is generated from the running instance, not hardcoded. Dedicated
plugin-contributed _pages_ are explicitly out of scope until a real plugin
needs one.

---

## F. MVP and phases

**MVP = Phases 1-3** — the smallest Studio that is already valuable: launch,
see money moving, debug webhooks, tail logs.

| Phase | Deliverable                                                                                                    | Independently testable via                                                                    |
| ----- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 1     | Launcher + server + shell: config discovery, token auth, port range, browser open, UI scaffold with env banner | `senly-studio` boots against a fixture config; token/origin checks verified by test           |
| 2     | Domain lane: overview counters, Customers list/detail/create/edit, events timeline component                   | vitest against embedded SDK + test DB                                                         |
| 3     | Payment Intents + Transactions + webhook deliveries (attempt view, retry) + SSE log/event tails                | same                                                                                          |
| 4     | Catalog: products/prices/discounts CRUD via SDK                                                                | same                                                                                          |
| 5     | Billing: subscriptions, invoices (+actions), checkout, usage, benefits                                         | same — invoices, subscriptions, checkout and usage shipped (see each Phase 5 spec's As built) |
| 6     | Jobs inspector (BullMQ)                                                                                        | ioredis-mock / test redis                                                                     |
| 7     | Database explorer (introspection, browse, filter, read-only edits)                                             | pg/mysql test containers                                                                      |
| 8     | SQL console (timeouts, statement cap, EXPLAIN tree, history) — DML shipped 2026-09-14; cost gate deferred      | same                                                                                          |
| 9     | Search/command palette (ID router), settings, extensibility polish                                             | e2e                                                                                           |
| 10    | Repair agent: UI-only defects fixed on a scratch branch, everything else escalates                             | stub agent binary + temp git repo (no model calls)                                            |

Ordering rationale: the domain lane is the differentiator and needs no new
infrastructure (SDK + internalAdapter already exist); the database explorer
and SQL console come later because they need per-dialect SQL work and carry
the safety surface. Every phase lands as atomic `feat(studio): …` commits.

Phase 10 is last because it needs the rest to exist: a repair agent is only
safe once the boundary between Studio's presentation and everything that
touches money is a set of directories rather than a judgement call. It is
designed in `docs/superpowers/specs/2026-09-11-studio-repair-agent-design.md`
and planned in `docs/superpowers/plans/2026-09-11-studio-repair-agent.md`.

**As built (2026-09-12).** Phase 1 shipped (connector, token + origin
guard, port range, handshake, shell). The order after it changed: the
**database explorer (Phase 7) shipped next**, read-only, because it needs
no domain-lane decisions and it is what makes the fixture app worth
booting; the **API Reference** shipped alongside it rather than at Phase 9,
because the generator it needs turned out to be a Senly-owned component
(section C) that the rest of the docs story depends on. **Phase 2 then
shipped in two halves**: the read half (2026-09-10) — the domain lane's
overview counters and the Customers list/detail, reading through
`internalAdapter` — and the write half (2026-09-12), which published the
instance's params-aware callable tree as `senly.$api`, ran the three
customer writes through it, made `--read-only` the default outside
Development, journaled every rpc, and gave the shell its mutating client
with create/edit/delete screens. **Phase 8 then shipped read-only**
(2026-09-13): two `POST …/database/{query,cancel}` routes behind the same
read-only transaction the explorer uses, a dialect-aware statement splitter,
EXPLAIN ANALYZE as a tree, CodeMirror 6 in place of the spec's Monaco, and
localStorage history and saved queries keyed on the app rather than the
pairing. **Phase 8's write half shipped 2026-09-14**: DML runs after a
per-document confirmation — preview, single-use token bound to the document
and the served schema hash, per-statement autocommit — spec'd and recorded
as built in
`docs/superpowers/specs/2026-09-14-studio-sql-console-dml-design.md`. The
EXPLAIN cost gate, column statistics, watch mode and inline cell editing
are not built and are named in the console's own As-built block above.
**Phase 3 shipped 2026-09-14** — the money surfaces and the live tails.
Payment Intents and Transactions (list + detail, the transaction detail
carrying its ledger entries grouped by `entry_group_id`); Events (list,
detail, and a Live strip fed by an SSE runtime-event tail); Webhook
endpoints and the delivery attempt view with Retry through
`webhookDeliveries.replay`; and a Logs page streaming the instance's
redacted log records over SSE with replay, filters and `Last-Event-ID`
resumption. Reads go through `internalAdapter` as Phase 2's do; the two
tails run a new `lanes/system` SSE lane, fetch-streamed with
`x-studio-token` and journaled one line per stream at close (`streamMs` and
`events` counts only). Receipts and Payment Methods gained no Layer A page
— their nav items deep-link into the Database explorer instead. Recorded as
built in `docs/superpowers/specs/2026-09-14-studio-domain-phase3-design.md`.
**Phase 4's Products shipped (PR B)** — the Products list with status
filter and name search, the product detail with its prices card and
timeline, and create, edit, archive, unarchive and delete through
`senly.$api.products`. Recorded as built in
`docs/superpowers/specs/2026-09-23-studio-catalog-phase4-design.md`.
**Phase 4's Prices shipped (PR C)** — the Prices list with product,
status, billing and model filters, the price detail with its tiers,
product and timeline cards, the price form for every model and billing
type with the meter picker, create through the inactive → tiers → active
→ default sequence, edit, duplicate and archive through
`senly.$api.prices`, and the product detail's Add price, Duplicate and
Archive with a first price on product create. Recorded as built in the
same spec.
**Phase 4's Discounts shipped (PR D)** — the Discounts list with code and
active filters and a state badge, the discount detail with its terms,
applies-to, redemptions and timeline cards, and create with the product,
price and customer pickers, edit and delete through
`senly.$api.discounts`. Recorded as built in the same spec. **Phase 4
shipped in full** across PRs #29-#35: the fixture seed (#29), Products
(#31), Prices (#34) and Discounts (#35), with two SDK fixes found on the
way — generated ids for the link tables and bigints read as numbers (#30),
and every list paging on the key it sorts by (#33) — and CI's job timeout
raised for the new integration suites (#32).
**Phase 5** has started: Invoices shipped — list, detail, draft authoring
and the status actions that move no money — as designed in
`docs/superpowers/specs/2026-09-26-studio-invoices-phase5-design.md`,
across PRs #44-#47: the fixture's line items (#44), draft totals
recalculated on every line write (#45), the domain lane's invoice routes
(#46) and the pages (#47). Subscriptions shipped next — list, detail and
the status actions Cancel, Keep subscription, Pause and Resume — as designed
in `docs/superpowers/specs/2026-09-27-studio-subscriptions-phase5-design.md`,
with seven SDK fixes to those actions, the fixture's items and seats, the
domain lane's subscription routes and the pages. Checkout shipped after
them — the sessions list and detail, Expire, and a sheet that creates
payment-mode sessions with an optional shareable link — as designed in
`docs/superpowers/specs/2026-09-28-studio-checkout-phase5-design.md`, with
two SDK fixes to checkout create, the fixture's sessions, the domain lane's
checkout routes and the pages. Usage shipped after it — meters list and
detail with Rename, Retire and Reactivate, a New meter sheet, the usage
events list, per-customer usage for a chosen period, and a sheet that records
a test usage event — as designed in
`docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, with two
SDK fixes to meter events and the meter list filter, the fixture's usage
data, the domain lane's meter routes and the pages. Benefits gets its own
spec and stays a disabled nav entry carrying its phase number, as does
**Phase 6**, the jobs page. The
reference's remaining work (per-endpoint version gating, search over
operations, the hosted publish path) is planned in
`docs/superpowers/plans/2026-09-10-senly-studio-reference.md`.

**Two gaps Phase 3 must not assume closed — the first since closed.** The
`schemaHash` drift guard (section B) was not built by the phases above; the
DML phase shipped it on 2026-09-14 for the console's writes, the mutating
request Studio actually has: the schema wire carries `schemaHash`, and
every write confirmation is issued and re-checked against it, so a console
holding a stale schema cannot confirm a write against one that moved. And
**`studio:dev` does not reach `audit_logs`**: `actor_type` is a closed
Postgres enum (`PROVIDER | SYSTEM | API`), and a verified live write left
`actor_id` empty with `actor_type` = `API`, so Studio's identity exists only
in the RPC journal. Closing that one needs either an enum migration or
caller-actor plumbing in `packages/senly` — a Senly-side change, not a
Studio-side one, which is why Phase 2 did not make it.

**Four real defects surfaced along the way**, all fixed:

- **The `like()` emitter described a predicate nobody wrote**
  (`packages/schema/src/engine/generators/sql.ts`). It escaped the author's
  LIKE pattern and wrapped it in `%…%`, so `table.url.like("https://%")`
  compiled to `"url" like '%https://!%%' escape '!'` — "contains the
  literal substring `https://%`", which no URL satisfies. The pattern is
  emitted verbatim now, with no `ESCAPE` clause; `matches` still escapes,
  because it lowers a regex literal. The committed Postgres DDL
  (`packages/senly/tests/support/schema.pg.sql`) moved exactly one line and
  now agrees with the drizzle artifact, which had always carried the
  intended form.
- **The two checkout retrieve operations had their response `$ref`s
  swapped** (`packages/senly/src/api/routes/checkout-sessions/index.ts`):
  `GET /checkout/sessions/:id` documented the public projection while its
  handler returns the full session, and `GET
/checkout/sessions/public/:token` the reverse. Each now names the schema
  its handler returns, with the examples swapped to match.
- **The invoice example shipped a line-item id the API always rejects**
  (`routes/invoices/index.ts`): `il_01923f3a-…` for the codebase's one
  numeric-id resource, whose params schema is `/^il_[1-9]\d*$/`. It reads
  `il_41` now, so a developer copying it into
  `GET /invoice_line_items/{id}` gets a row instead of a 400.
- **Switching tables painted the previous table's rows under the new
  table's header** (`packages/studio/ui/src/routes/database/table.tsx`):
  `keepPreviousData` handed back the previous `RowsPage` while the new one
  loaded, so columns, rows and the row-gutter offset came from one table
  while types, PK and FK flags came from another. The page now has to
  identify itself (`rows.data.table === table && rows.data.schema ===
search.schema`) before it renders, and the skeleton covers the stale
  window instead of a false "no rows" state.

---

## Research sources

- Drizzle: [drizzle-team/drizzle-orm](https://github.com/drizzle-team/drizzle-orm) (`drizzle-kit/src/serializer/studio.ts`, `src/cli/schema.ts`, `src/cli/connections.ts`, `src/cli/commands/utils.ts`, `src/utils/certs.ts`, `src/api.ts`)
- Prisma classic: [prisma/prisma](https://github.com/prisma/prisma) `packages/cli/src/Studio.ts`; `@prisma/studio-server@0.511.0`, `@prisma/studio-pcw@0.511.0`, `@prisma/studio-common@0.511.0` tarballs
- Prisma studio-core: [prisma/studio](https://github.com/prisma/studio) (`data/adapter.ts`, `data/executor.ts`, `data/query.ts`, `data/postgres-core/`, `Architecture/*.md`)
- Supabase: [supabase/supabase](https://github.com/supabase/supabase) `apps/studio/` + `packages/pg-meta/`
- Stripe: [dashboard basics](https://docs.stripe.com/dashboard/basics), [webhooks & retries](https://docs.stripe.com/webhooks), [developer dashboard](https://docs.stripe.com/development/dashboard), [Auchenberg: Stripe developer platform](https://kenneth.io/post/insights-from-building-stripes-developer-platform-and-api-developer-experience-part-1)
- SQL tooling: [frectonz SQL Studio](https://sql-studio-docs.frectonz.et/), [Conar](https://conar.app/), [data-peek](https://www.datapeek.dev/) (the UX standard)
- Jobs: [Workbench](https://getworkbench.dev/) / [pontusab/workbench](https://github.com/pontusab/workbench) (MIT © 2026 Pontus Abrahamsson) — vendored with attribution
- Senly internals: `packages/senly/src/{init/base.ts,types/context/index.ts,db/adapters/internal-adapter.ts,api/routes/,queue/,runtime/events.ts}`, `packages/logger/src/stream.ts`
