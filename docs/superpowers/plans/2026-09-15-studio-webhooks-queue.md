# Studio Webhooks Queue Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** A live Webhooks **Queue** — a 24h feed of recent deliveries across all endpoints, refreshed off the existing runtime-events SSE — as a second tab on `/webhooks`. No metrics dashboard.

**Architecture:** One additive contract field (`deliverySummary.eventType`, from the delivery payload's `type`), no new route/op/adapter. The UI adds a `?view=endpoints|queue` tab to the webhooks page and a Queue view that reads one bounded recent page of `listWebhookDeliveries` (no endpoint filter), cuts it to the last 24h client-side, and debounce-refetches when the existing `useEventTail` SSE signals new activity.

**Tech Stack:** TypeScript, zod, @senly/ui, TanStack Router, nuqs, vitest.

**Spec:** `docs/superpowers/specs/2026-09-15-studio-webhooks-queue-design.md`

## Global Constraints

- Tabs, 80 columns. Comments say why. `bunx oxfmt` after every edit (pre-commit hook is repo-wide).
- `Buffer` banned at error level in `packages/**/src/**`.
- Typecheck: `bunx tsc -p packages/studio/tsconfig.json --noEmit`, `-p packages/studio/tsconfig.tests.json --noEmit`, `-p packages/studio/ui/tsconfig.json --noEmit`. Never `bun run typecheck:test`.
- `bunx oxlint packages/studio` exit 0 UNPIPED (`; echo $?`).
- Docker-gated tests via the `newgrp docker` recipe; tell Main before/after; a skipped suite is not a pass.
- Shared git index: hub Main for "index granted" before every commit; pathspec ON THE COMMIT itself; verify `git show --stat HEAD`; never stash/reset/checkout/restore.
- Reads prefer typed `internalAdapter` methods; timestamps ISO 8601 at the edge; money minor-unit integer. Public ids keep SDK prefixes.
- No `packages/senly` change. No new route/op/adapter method. Never assert on driver/callable text.

---

## Wave 1 — contract + lane, and UI, in parallel (Tasks 1 & 2)

Wave contract: Task 1 owns the domain lane (`contract.ts`, `read.ts`) + its tests; Task 2 owns the webhooks UI route dir + `domain.css` + its tests. Disjoint files. Task 2 consumes exactly one new field from Task 1 — `deliverySummarySchema.eventType: z.string().nullable()` — build against that name; route-union/field tsc errors settle when Task 1 lands (the pre-commit hook is lint+format only).

### Task 1: Delivery summary gains the event type

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts`
- Modify: `packages/studio/src/lanes/domain/read.ts`
- Test: `packages/studio/tests/domain-reads-phase3.test.ts` (extend) and `packages/studio/tests/domain-run.test.ts`/contract round-trip wherever the existing delivery-summary schema round-trip lives (find it; extend that file)

**Interfaces (produced, consumed by Task 2):**

- `deliverySummarySchema` gains `eventType: z.string().nullable()` — placed after `eventId`, with a one-line doc comment ("the event's type, carried in the delivery payload; null when the payload has none"). `DeliverySummary` type picks it up via inference.
- `toDeliverySummary(value)` in read.ts maps `eventType` from the SDK delivery row's `payload.type`: read `payload` defensively (it is `unknown`/possibly absent), return the string when `payload` is an object with a string `type`, else `null`. Do NOT add a per-row event lookup. Do NOT otherwise change the mapper.

- [x] **Step 1: Write failing tests.** (a) contract round-trip: a delivery summary object WITH `eventType: "payment_intent.succeeded"` parses; one with `eventType: null` parses; (b) in the Docker-gated domain-reads test, extend the existing delivery seed/read case to assert the read delivery's `eventType` equals the seeded payload's `type`, and that a delivery whose payload has no `type` reads `eventType: null`. Read how the existing delivery read test seeds payload first.
- [x] **Step 2: Run red.** The contract test needs no Docker; the reads test is Docker-gated (`printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-phase3.test.ts\n' > /tmp/x.sh && newgrp docker < /tmp/x.sh` — tell Main before/after). Expect FAIL (field/mapping missing).
- [x] **Step 3: Implement** the schema field + the `toDeliverySummary` mapping (defensive payload read).
- [x] **Step 4: Run green + types.** Both tests green; `bunx tsc` src + tests exit 0.
- [x] **Step 5: Lint/format/commit.** oxfmt, oxlint (unpiped, exit 0). Index granted. Commit `feat(studio): carry the event type on a delivery summary`.

### Task 2: Webhooks Queue tab and live feed

**Files:**

- Modify: `packages/studio/ui/src/routes/webhooks/search.ts` (add `view`)
- Modify: `packages/studio/ui/src/routes/webhooks/list.tsx` (tab header + switch)
- Create: `packages/studio/ui/src/routes/webhooks/queue.tsx`
- Modify: `packages/studio/ui/src/routes/domain.css` (tab header + queue row grid classes)
- Test: `packages/studio/ui/tests/webhooks-page.test.ts` (extend)

**Interfaces:**

- Consumes: `useDeliveryList` (no `endpointId`, `limit: DOMAIN_LIST_LIMIT_MAX`), `useEventTail`, `StreamState` (queries.ts); `deliverySummarySchema.eventType` (Task 1); `hostOf` (search.ts), `formatDateTime`, `statusTone` (domain-format); `DomainErrorPanel`; `useDomainClient`; the shared `domain-live` classes (already in domain.css).
- Produces: `webhooksSearchSchema` gains `view: z.enum(["endpoints","queue"]).catch("endpoints")`; `list.tsx` renders a segmented `Endpoints · Queue` header that reads/writes `?view=` (replace) and renders the existing endpoint list for `endpoints`, `<WebhookQueue />` for `queue`. `queue.tsx` exports `WebhookQueue` plus pure, TESTED helpers: `cutToWindow(rows, now, ms)` → `{ rows: DeliverySummary[]; capped: boolean }` (keeps rows with `createdAt >= now-ms`, `capped` true when every fetched row was kept AND the fetched count hit the page cap), and `responseCodeTone(code: number | null)` → `"positive" | "negative" | "neutral"` (2xx positive; 4xx/5xx negative; null neutral).

Behaviour (queue.tsx):

- Fetch `useDeliveryList(client, { limit: DOMAIN_LIST_LIMIT_MAX })` (no endpointId). Apply `cutToWindow(rows, Date.now(), 24*60*60*1000)`.
- `useEventTail({}, active)` where `active` = the queue tab is shown; on `events` changing (new frame) debounce ~800ms and `refetch()` the deliveries query. A shared `domain-live` dot shows the tail `state`. A manual refresh button always works.
- Row: response-code badge (`responseCodeTone`), status badge (`statusTone`), `eventType` (orDash), target URL via `hostOf(url)`, attempts, `formatDateTime(createdAt)`; row links to `/webhook-deliveries/$id`. Newest first (already sorted).
- Empty (no rows in 24h): "No webhook deliveries in the last 24 hours. Deliveries appear here as your app emits events." Loading: skeleton rows. Error: `DomainErrorPanel` with retry. `capped` shows a subtle "showing the most recent 100" note.

- [x] **Step 1: Failing tests.** In webhooks-page.test.ts: `webhooksSearchSchema` heals `?view=bogus` → `endpoints` and keeps `queue`; `cutToWindow` keeps in-window rows, drops old, and sets `capped` correctly (all-kept-at-cap vs some-dropped); `responseCodeTone` maps 200/404/500/null. (No React render test — the feed is browser-gated.)
- [x] **Step 2: Implement** search `view`, the tab header + switch in list.tsx, queue.tsx (+ helpers), the css.
- [x] **Step 3: Run green + types.** `cd packages/studio/ui && bunx vitest run --config ../../../vitest.config.ts tests/webhooks-page.test.ts` green; `bunx tsc -p packages/studio/ui/tsconfig.json --noEmit` clean once Task 1's field has landed (note the dependency if you type-check before it).
- [x] **Step 4: Lint/format/commit.** oxfmt, oxlint unpiped exit 0. Index granted. Commit `feat(studio): a live webhooks delivery queue`.

---

## Wave 2 — gate (Task 3, after Tasks 1 & 2 merged)

### Task 3: Gate, browser verify, docs

- [x] Static: `bun run check-types`; `bunx oxlint packages/studio` exit 0; `bunx oxfmt --check .` clean. Full suite under Docker once (0 skipped).
- [x] Browser gate (fixture harness; both themes, DOM-measured): the Queue tab lists recent deliveries with response-code + status badges + event type + host; a runtime event (emit one via a fixture write, e.g. a customer create or a retry) triggers a debounced refetch (observe the network refetch and/or a new row); a row opens `/webhook-deliveries/$id`; `?view=` round-trips and heals; empty-state when the window is empty (or note if the fixture always has recent rows); the live dot reflects tail state. Verbatim strings for the empty/capped copy.
- [x] Docs: flip the spec Status → Implemented with an As-built block; add a one-line note to the parent spec's Webhooks As-built. Tick this plan's boxes.
- [x] Commit `docs(studio): record the webhooks queue as built`.
