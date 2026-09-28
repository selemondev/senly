# Studio Subscriptions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Subscription list and detail pages in Studio with Cancel, Keep, Pause and Resume, backed by SDK fixes and fixture items/seats.

**Architecture:** Four PRs on the invoice pattern: SDK fixes in `packages/senly` + `packages/machines` (A), fixture rows in `apps/studio-fixture` (B), lane in `packages/studio/src/lanes/domain` (C), pages in `packages/studio/ui` (D).

**Tech Stack:** Bun, TypeScript, zod, vitest, xstate, TanStack Router/Query, Postgres via Docker harness.

**Spec:** `docs/superpowers/specs/2026-09-27-studio-subscriptions-phase5-design.md`

## Global Constraints

- Every Studio write goes through `senly.$api.subscriptions.*`; reads through `ctx.internalAdapter`.
- Resume never sends `ALWAYS_INVOICE`; Pause never sends `resumes_at`.
- Copy never claims money moved; "Credited to INV-…" only when the cancel answer has `credit`.
- Docker-gated suites skip without Docker; a skip is not a pass. On this machine run them through `newgrp docker` (`printf '<cmd>\n' | newgrp docker`).
- Lint/format before each commit: `bunx oxlint <paths>`, `bunx oxfmt <files>`.
- Commit messages: conventional, imperative, body says why; no mention of plans, specs, tasks or reviews.
- Code comments: only the why of non-obvious choices.

## Branches and worktrees

| PR  | Branch                             | Worktree              | Base                                              |
| --- | ---------------------------------- | --------------------- | ------------------------------------------------- |
| A   | `fix/sdk-subscription-actions`     | `../senly-wt/sdk`     | docs commit on `dev`                              |
| B   | `chore/fixture-subscription-items` | `../senly-wt/fixture` | same                                              |
| C   | `feat/studio-subscriptions-lane`   | `../senly-wt/lane`    | same; merges A and B before write tests and smoke |
| D   | `feat/studio-subscriptions-pages`  | `../senly-wt/pages`   | C once its contract commit lands                  |

Waves: A, B, C in parallel → D after C's contract → reviews run beside the next wave.

---

## PR A — SDK fixes

**Files:**

- Modify: `packages/senly/src/db/adapters/internal-adapter.ts` (`cancelSubscription` ~4538, `updateSubscription` ~4136)
- Modify: `packages/senly/src/api/routes/subscriptions/index.ts` (cancel ~1596/1716, update ~1092/1262, `ensureCancellationProrationCreditSupported` ~476, `calculateSubscriptionProrationCredit` ~450, `mapSubscriptionRouteError` ~150)
- Modify: `packages/senly/src/queue/workers/worker.ts` (`handleSubscriptionTrialEnd` ~2770)
- Modify: `packages/senly/src/schemas/versions/2026-08-27/api/subscription.schema.ts` (cancel response)
- Modify: `packages/senly/src/types/context/index.ts:1286` (`cancelSubscription` return type)
- Modify: `packages/machines/src/subscription/subscription.machine.ts` (INCOMPLETE → CANCEL)
- Test: `packages/senly/tests/api/routes/subscriptions/subscription-actions.integration.test.ts` (new; template `tests/api/routes/invoices/draft-invoice.integration.test.ts`)
- Test: `packages/senly/tests/queue/subscription-trial-end.integration.test.ts` (new; redis harness as `tests/queue/ledger-conservation-job.integration.test.ts`)
- Test: machine unit test next to existing machine tests in `packages/machines`

**Interfaces produced (consumed by C):**

- Cancel response: `SubscriptionResponse & { proration_credit: { invoice_id: string; invoice_number: string | null; amount: number; currency: string } | null }` (`invoice_id` prefixed `in_`, `amount` positive minor units).
- Update on a canceled row → 400 `SUBSCRIPTION_ALREADY_CANCELED`.
- Period-end cancel on a status other than ACTIVE/TRIALING → 400 `INVALID_STATUS_TRANSITION`; lost race → 409 `INVALID_STATUS_TRANSITION`.

Tasks (TDD, one commit each; each test must fail before its fix):

- [ ] **A1 Period-end cancel checks status** (spec fix 1). Tests: period-end cancel on PAST_DUE → 400 and row unchanged; row flipped to CANCELED between route read and adapter write (call the adapter directly on a CANCELED row) → `null`, no second `subscription.canceled` event, `canceled_at` unchanged.
- [ ] **A2 Trial end honours cancel_at_period_end** (fix 2). Test: TRIALING sub with `cancel_at_period_end` true and `trial_end` past; run `handleSubscriptionTrialEnd`; row is CANCELED with `ended_at`, no new invoice for the sub, a `subscription.canceled` event. Also a control: same without the flag becomes ACTIVE.
- [ ] **A3 Cancel answers with its credit** (fix 3). Tests: immediate cancel with prorate on an ACTIVE sub mid-period with an OPEN invoice that absorbs the credit → answer's `proration_credit` names that invoice's id/number and the credited amount equals the line's `-amount`; period-end cancel → `proration_credit: null`.
- [ ] **A4 Keep works** (fix 4). Tests: CHARGE_AUTOMATICALLY sub with no payment method and no customer default, scheduled to cancel → update `{cancel_at_period_end:false}` answers 200, `canceled_at` and `cancel_at` null, `payment_method_id` unchanged; a sub with no method but a customer default → update does not copy the default onto the row.
- [ ] **A5 Update on a canceled subscription is coded** (fix 5). Test: adapter `updateSubscription` on a CANCELED row rejects with `CodedError` code `SUBSCRIPTION_ALREADY_CANCELED`; the route maps it to 400 (exercise by forcing the race: row read ACTIVE, flipped before write — or call the route with a stubbed `findSubscriptionById` answering ACTIVE).
- [ ] **A6 A trial cancelled now credits nothing** (fix 6). Test: TRIALING sub, no invoices, `{cancel_at_period_end:false, prorate:true}` → 200, status CANCELED, `proration_credit: null`.
- [ ] **A7 Incomplete can be cancelled** (fix 7). Tests: machine `transitionSubscription("INCOMPLETE", {type:"CANCEL"})` → CANCELED; route cancel now on an INCOMPLETE sub → CANCELED.
- [ ] **A8 Docs.** Fill spec "As built → A" (what shipped, known gaps kept); commit `docs(senly): …`.

Verify: `cd packages/senly && printf 'bunx vitest run --config ../../vitest.config.ts tests/api/routes/subscriptions tests/queue/subscription-trial-end.integration.test.ts\n' | newgrp docker`, full `bun run test` in `packages/senly` and `packages/machines`, `bun run check-types` in both.

---

## PR B — Fixture items and seats

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts` (families after `INVOICE_LINE = 18`: `SUBSCRIPTION_ITEM = 19`, `SUBSCRIPTION_SEAT = 20`; `SEEDED_TABLES` after `"subscriptions"`; build rows in `seedSubscriptions` ~863-934)
- Modify: `apps/studio-fixture/README.md` (row counts table)
- Test: `packages/studio/tests/fixture-subscription-items.test.ts` (template `fixture-invoice-lines.test.ts`)

**Data:**

- Item per sub `i`: `id = uuidFor(SUBSCRIPTION_ITEM, i)`, `subscription_id = uuidFor(SUBSCRIPTION, i)`, `quantity = metadata.seats` (`1 + (i % 4)`), `updated_at` written, `meter_id` = the price's `meter_id` (null in this fixture).
- Price per sub (all RECURRING, MONTH, interval 1): 0 Starter monthly (0), 1 Growth monthly (2), 2 Scale monthly (4), 3 Support monthly (6), 4 Support monthly (6), 5 Usage credits (7), 6 Scale monthly (4), 7 Enterprise monthly (11), 8 Starter monthly (0), 9 Growth monthly (2).
- Where a sub's invoice line bills the same price, set that `invoice_line_items.subscription_item_id` to the item.
- Seats: subs 0, 1, 2 get `quantity` ASSIGNED seats (1, 2, 3), `external_seat_id` `user_<i>_<n>`, deterministic `assigned_at`.

Tasks:

- [ ] **B1** Failing seed test: counts (10 items, 6 seats), every item's price `type = 'RECURRING'`, assigned seats ≤ quantity per item, one item per subscription.
- [ ] **B2** Seed rows; README counts; test passes (`printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-subscription-items.test.ts tests/fixture-invoice-lines.test.ts\n' | newgrp docker`); `cd apps/studio-fixture && bun run check-types && bunx oxlint src/seed.ts`.
- [ ] **B3** Fill spec "As built → B"; commit.

---

## PR C — Server lane

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts` (schemas, ops in `domainOpSchema`, codes in `domainErrorCodeSchema`)
- Modify: `packages/studio/src/lanes/domain/errors.ts` (`DOMAIN_ERROR_STATUS`, `SUBSCRIPTION_ERROR_CODES`, `toSubscriptionDomainError`)
- Modify: `packages/studio/src/lanes/domain/read.ts` (widen `SdkSubscription`, `readSubscriptions`, `readSubscriptionDetail`, items/seats/price reads on `DomainContext`)
- Modify: `packages/studio/src/lanes/domain/write.ts` (`DomainWriteCallables.subscriptions: { update, cancel, pause, resume }`, write functions)
- Modify: `packages/studio/src/lanes/domain/index.ts` (`DomainLane` methods, wiring, paths, `domainRoutes`)
- Modify fake callable literals: `tests/domain-lane.test.ts`, `tests/domain-phase3-contract.test.ts`, `tests/domain-routes-catalog.test.ts`, `tests/domain-routes-invoices.test.ts`, `tests/domain-writes-catalog.test.ts`, `tests/domain-writes-invoices.test.ts`
- Test (new): `tests/domain-subscriptions-contract.test.ts`, `tests/domain-subscriptions-mapping.test.ts`, `tests/domain-reads-subscriptions.test.ts` (Docker), `tests/domain-writes-subscriptions.test.ts` (pure + Docker), `tests/domain-routes-subscriptions.test.ts`

**Contract produced (consumed by D) — exact exports from `contract.ts`:**

```ts
export const subscriptionStatusSchema = z.enum([
	"INCOMPLETE",
	"INCOMPLETE_EXPIRED",
	"TRIALING",
	"ACTIVE",
	"PAST_DUE",
	"CANCELED",
	"UNPAID",
	"PAUSED",
]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;
export const subscriptionPlanSchema = z.object({
	productName: z.string(),
	unitAmount: z.number().int().nullable(),
	currency: z.string(),
	interval: z.string().nullable(),
	intervalCount: z.number().int().nullable(),
});
export const subscriptionSummarySchema = z.object({
	id: subscriptionIdSchema,
	customerId: customerIdSchema,
	customerName: z.string().nullable(),
	status: subscriptionStatusSchema,
	plan: subscriptionPlanSchema.nullable(),
	collectionMethod: z.enum(["CHARGE_AUTOMATICALLY", "SEND_INVOICE"]),
	cancelAtPeriodEnd: z.boolean(),
	canceledAt: isoOrNull,
	currentPeriodStart: isoOrNull,
	currentPeriodEnd: isoOrNull,
	trialEnd: isoOrNull,
	createdAt: iso,
});
export const subscriptionFullSchema = subscriptionSummarySchema.extend({
	trialStart: isoOrNull,
	endedAt: isoOrNull,
	pausedAt: isoOrNull,
	resumesAt: isoOrNull,
	daysUntilDue: z.number().int().nullable(),
});
export const seatSummarySchema = z.object({
	id: z.string(),
	externalSeatId: z.string(),
	assignedAt: iso,
});
export const subscriptionItemSchema = z.object({
	id: z.string(),
	priceId: z.string(),
	productId: z.string(),
	productName: z.string(),
	unitAmount: z.number().int().nullable(),
	currency: z.string(),
	interval: z.string().nullable(),
	intervalCount: z.number().int().nullable(),
	quantity: z.number().int(),
	seats: z.object({
		assigned: z.number().int(),
		list: z.array(seatSummarySchema),
	}),
});
export const subscriptionDetailSchema = z.object({
	subscription: subscriptionFullSchema,
	items: z.array(subscriptionItemSchema),
	invoices: z.array(invoiceSummarySchema),
	paymentIntents: z.array(paymentIntentSummarySchema),
	timeline: z.array(eventSummarySchema),
});
export const subscriptionListSchema = z.object({
	data: z.array(subscriptionSummarySchema),
	hasMore: z.boolean(),
});
export const subscriptionListQuerySchema; // limit 1..100 default 25, startingAfter/endingBefore (sub_ ids, mutually exclusive), status?, customer?
export const encodeSubscriptionListQuery: (
	q: SubscriptionListQueryInput,
) => string;
export const decodeSubscriptionListQuery: (
	p: URLSearchParams,
) => z.ZodSafeParseResult<SubscriptionListQuery>;
export const subscriptionCancelInputSchema = z.object({
	atPeriodEnd: z.boolean(),
	prorate: z.boolean(),
});
export const subscriptionPauseInputSchema = z.object({
	invoices: z.enum(["draft", "void", "uncollectible"]),
});
export const subscriptionResumeInputSchema = z.object({
	billRestOfPeriod: z.boolean(),
});
export const subscriptionCreditSchema = z.object({
	invoiceId: invoiceIdSchema,
	invoiceNumber: z.string().nullable(),
	amount: z.number().int(),
	currency: z.string(),
});
export const subscriptionCancelResultSchema = z.object({
	subscription: subscriptionSummarySchema,
	credit: subscriptionCreditSchema.nullable(),
});
```

(`iso`/`isoOrNull`, `customerIdSchema`, `invoiceSummarySchema`, `paymentIntentSummarySchema`, `eventSummarySchema` are the existing helpers/schemas in `contract.ts`; reuse, don't redeclare.) Error codes: `unknown_subscription` 404, `subscription_status_changed` 409, `subscription_already_canceled` 409, `proration_credit_not_supported` 400 with SDK mapping per spec § Error handling.

`DomainLane` methods: `listSubscriptions(query)`, `getSubscription(id)`, `cancelSubscription(id, input)`, `keepSubscription(id)`, `pauseSubscription(id, input)`, `resumeSubscription(id, input)`.

Tasks:

- [ ] **C1 Contract** + contract test (ids, query round-trip, cursor exclusivity, body schemas reject unknown values). Commit alone, then tell the orchestrator the commit sha (D branches from it).
- [ ] **C2 Errors** + mapping test (every SDK code in the spec table → lane code and status; malformed id → `unknown_subscription`).
- [ ] **C3 Reads**: list (filters, cursor, newest first, customer name, plan from first item) and detail (items with product/price, seats per item, invoices by `subscription_id`, payment intents sorted newest first, timeline). Docker read test.
- [ ] **C4 Writes**: body translation per spec § SDK mapping (pure test with fake callables asserting exact SDK bodies, incl. never `ALWAYS_INVOICE`, never `resumes_at`, `prorate:false` when `atPeriodEnd`), credit mapping from `proration_credit`, error translation.
- [ ] **C5 Routes**: paths, ops, journaling, read-only 403 on each POST, `invalid_input` on bad bodies. Route test with `recordingLane`/`refusingLane`.
- [ ] **C6 Integration** (after A and B merged into the branch): Docker write test per action against real `createSenly`; live smoke against the fixture (`bunx senly-studio ./apps/studio-fixture/src/senly.ts --no-open --port 4990` + curl with `x-studio-token`) driving: cancel at period end on sub 0 (ACTIVE), keep on sub 0, pause void on sub 1, resume on sub 7 (PAUSED), cancel now on sub 3 (PAST_DUE), cancel now on sub 8 (INCOMPLETE), cancel on sub 2 (TRIALING); stale: cancel sub 5 (CANCELED) → 409 `subscription_already_canceled`; psql row after each; `bun run seed` after.
- [ ] **C7** Fill spec "As built → C"; commit.

Verify: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests` (via newgrp docker), `bun run check-types`, `bunx oxlint packages/studio`.

---

## PR D — Pages, links, nav

**Files:**

- Create: `packages/studio/ui/src/routes/subscriptions/{search.ts,actions.ts,list.tsx,detail.tsx,write.tsx}`
- Modify: `ui/src/lib/domain-client.ts` (client methods), `ui/src/lib/queries.ts` (keys + hooks, `useSubscriptionWrite` invalidating on success and stale errors), `ui/src/lib/domain-errors.ts` (copy per code, `STALE_SUBSCRIPTION_CODES`, `isStaleSubscriptionWrite`), `ui/src/routes/customers/errors.tsx` (back link case), `ui/src/router.tsx`, `ui/src/shell/nav.ts:130`, `ui/src/routes/customers/detail.tsx` (`relatedTarget` + `RowLink`; drop the explorer comment at :68-70), `ui/src/routes/invoices/detail.tsx:152-158` (Subscription field link)
- Test: `ui/tests/subscription-actions.test.ts`, `ui/tests/subscriptions-search.test.ts`, rewrite `ui/tests/customer-detail-phase3.test.ts:17-25`, add a subscriptions block to `ui/tests/router-phase3.test.ts`

**Interfaces:**

```ts
export type SubscriptionAction = "cancel" | "cancel_now" | "keep" | "pause" | "resume";
export type SubscriptionActionOffer = { action: SubscriptionAction; disabledReason: string | null };
export const subscriptionActionsFor = (status: SubscriptionStatus, cancelAtPeriodEnd: boolean): SubscriptionActionOffer[];
```

Table per spec § Actions per status (exhaustive `switch`).

Tasks:

- [ ] **D1** `actions.ts` + pure test covering every status × flag.
- [ ] **D2** `search.ts` (`PAGE_SIZES`, self-healing `limit`/`status`/`customer`/cursors, `initialSubscriptionsSearch`, `subscriptionQueryFromSearch`) + test (invalid values heal to defaults).
- [ ] **D3** Client, queries, error copy (credit error copy ends "Untick the credit and try again.").
- [ ] **D4** List page.
- [ ] **D5** Detail page (heading focus after every action) + dialogs per spec § Dialogs.
- [ ] **D6** Links, nav, router, rewritten tests.
- [ ] **D7** Browser pass (driving the running app, no new suite): list filters + URL healing, pager sizes, each dialog on its status with verbatim copy, psql row after each write, stale write from a second tab reloads and focuses the heading, Void/Uncollectible warnings, credit toast absent when no credit, customer/invoice links land on the detail, 360px no overflow, both themes contrast. `bun run seed` after.
- [ ] **D8** Fill spec "As built → D" and the parent spec roadmap note; commit.

Verify: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests`, `bun run check-types`, `bunx oxlint packages/studio`.
