# Studio Checkout Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Checkout session list and detail pages in Studio, with Expire and a payment-mode "New checkout session" sheet, backed by two SDK fixes and fixture sessions.

**Architecture:** Four PRs on the subscriptions pattern: SDK fixes in `packages/senly` (A), fixture rows in `apps/studio-fixture` (B), the domain lane in `packages/studio/src/lanes/domain` (C), and the pages in `packages/studio/ui` (D).

**Tech Stack:** Bun, TypeScript, zod 4, vitest, better-call 1.3.7, TanStack Router/Query, Base UI, Postgres and Redis through the Docker harness.

**Spec:** `docs/superpowers/specs/2026-09-28-studio-checkout-phase5-design.md`

## Global Constraints

- Every Studio write goes through `senly.$api.checkout.sessions.*`. Every read goes through `ctx.internalAdapter` (or `ctx.adapter.findMany` for archived prices).
- Studio only ever creates `mode: "PAYMENT"` sessions. The price picker lists only active `ONE_TIME` prices.
- Expire has a button and a ⌘K entry, "Expire session…", but no single-key binding.
- The UI mints the idempotency key when the sheet opens and again on every form change. The lane sends it as the `idempotency-key` header.
- Copy never claims money moved. "Paid" appears only when the linked payment intent is `SUCCEEDED`.
- Docker-gated suites skip without Docker, and a skip is not a pass. On this machine, run them through `newgrp docker` (`printf '<cmd>\n' | newgrp docker`).
- `bunx senly-studio` is not published. Start Studio with `bun packages/studio/src/cli.ts <instance> [--port N] [--no-open] [--dev-ui]` from the repo root.
- Before each commit, lint and format: `bunx oxlint <paths>`, `bunx oxfmt <files>`.
- Commit messages are conventional and imperative, and the body says why. They never mention plans, specs, tasks or reviews.
- Code comments explain only the why of non-obvious choices.

## Branches and worktrees

| PR  | Branch                            | Worktree              | Base                                                          |
| --- | --------------------------------- | --------------------- | ------------------------------------------------------------- |
| A   | `fix/sdk-checkout-create`         | `../senly-wt/sdk`     | the spec commit `a40f2c21` on `feat/studio-checkout`          |
| B   | `chore/fixture-checkout-sessions` | `../senly-wt/fixture` | same                                                          |
| C   | `feat/studio-checkout-lane`       | `../senly-wt/lane`    | same; merges A and B before C6 (Docker writes) and C7 (smoke) |
| D   | `feat/studio-checkout-pages`      | `../senly-wt/pages`   | C1's contract commit                                          |

Waves:

1. A, B and C1–C5 run in parallel.
2. D starts once C1 lands. C6–C7 run once A and B merge.
3. Each review runs beside the next wave.

Every PR targets `dev`. `feat/studio-checkout` carries only the spec and this plan, and it merges first.

---

## PR A — SDK fixes

Branch `fix/sdk-checkout-create`, worktree `../senly-wt/sdk`, base: the docs commit on `feat/studio-checkout`.

**Files:**

- Modify: `packages/senly/src/api/routes/checkout-sessions/index.ts` (import L3; OpenAPI `mode` enum L137 and description L138-139; `createCheckoutSession` handler mode checks L406, L415, L486, their messages L408, L419; idempotency key L449-450)
- Test: `packages/senly/tests/api/routes/checkout-sessions/checkout-session-create.integration.test.ts` (new). Harness copied from `tests/api/routes/subscriptions/subscription-actions.integration.test.ts:32-103` (`integrationUnavailableReason`, `createTestDatabase`, passthrough `rateLimiters`, hand-built `PaymentContext`, `expectApiError`); a Request carrying headers as in `tests/api/routes/agents/index.test.ts:67-89`; benefit seeding as in `agents/index.test.ts:320-325`, with `internalAdapter.attachProductBenefit` (`src/db/adapters/internal-adapter.ts:7110`) in place of the raw insert.
- Unchanged, checked: `tests/api/openapi/generate.test.ts:310-312` compares the emitted request body with the route's own `requestBody`, so nothing pins the lowercase enum. No other file in the repo contains `"payment", "subscription"` (`git grep`).

**Interfaces produced (consumed by C):**

- `POST /checkout/sessions` with `mode: "PAYMENT"` and a `RECURRING`/`METERED` price → 400 `PRICE_TYPE_MISMATCH`; `mode: "SUBSCRIPTION"` with a `ONE_TIME` price → 400 `PRICE_TYPE_MISMATCH`.
- A `PAYMENT` session's `metadata._senly_benefit_ids` is the product benefits' public ids (`worker.ts:800` and `:1091` use them at completion).
- `$api.checkout.sessions.create({ body, headers: { "idempotency-key": key } })` answers the session; the same key and body answer the same `cs_` id.

Why the callable fails today: better-call 1.3.7 `createInternalContext` (`node_modules/.bun/better-call@1.3.7+…/dist/context.mjs:12`) resolves `getHeader` from `context.headers`, then `context.request.headers`, but `ctx.request` is only the passed `Request`. `toPaymentEndpoints` (`src/api/payment-endpoints.ts:104`) passes `headers` and no request. The HTTP router passes `headers: request.headers` (`better-call/dist/router.mjs:65`), so HTTP behaviour stays the same.

### A1 Mode checks use the enum

- [ ] **Step 1: Write the failing tests.** Create the test file:

```ts
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { BenefitType, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { toPaymentEndpoints } from "@/core/api/payment-endpoints";
import { createCheckoutSession } from "@/core/api/routes/checkout-sessions/index";
import type { CheckoutSessionResponse } from "@/core/schemas";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

const expectApiError = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)(
	"checkout session create (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "checkout-create-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		// The key rides on a Request, which both the old and new header reads see,
		// so these cases fail only on the mode checks.
		const createOverHttp = async (body: Record<string, unknown>) => {
			const response = (await (
				createCheckoutSession(rateLimiters) as unknown as DirectEndpoint
			)({
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
					headers: { "idempotency-key": randomUUID() },
				}),
				asResponse: true,
			})) as Response;
			return (await response.json()) as CheckoutSessionResponse;
		};

		let seq = 0;
		const seed = async (
			type: typeof Price.ONE_TIME | typeof Price.RECURRING,
		) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `checkout-${Date.now()}-${seq}@example.com`,
				first_name: "Wanjiku",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Course ${Date.now()}-${seq}`,
					type: Product.SERVICE,
				}),
			);
			const cadence =
				type === Price.RECURRING
					? { billing_interval: "MONTH", billing_interval_count: 1 }
					: {};
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type,
					...cadence,
				}),
			);
			return { customer, product, price };
		};

		const bodyFor = (mode: string, customerId: string, priceId: string) => ({
			mode,
			customer_id: customerId,
			success_url: "/billing/success",
			cancel_url: "/billing/cancel",
			line_items: [{ price_id: priceId, quantity: 1 }],
		});

		test("a PAYMENT session refuses a recurring price", async () => {
			const { customer, price } = await seed(Price.RECURRING);
			const error = await expectApiError(() =>
				createOverHttp(bodyFor("PAYMENT", customer.id, price.id)),
			);
			expect(error.errorCode).toBe("PRICE_TYPE_MISMATCH");
			expect(error.statusCode).toBe(400);
		});

		test("a SUBSCRIPTION session refuses a one-time price", async () => {
			const { customer, price } = await seed(Price.ONE_TIME);
			const error = await expectApiError(() =>
				createOverHttp(bodyFor("SUBSCRIPTION", customer.id, price.id)),
			);
			expect(error.errorCode).toBe("PRICE_TYPE_MISMATCH");
		});

		test("a PAYMENT session records the product's benefits for the worker", async () => {
			const { customer, product, price } = await seed(Price.ONE_TIME);
			const benefit = await kit.internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Course access ${Date.now()}`,
				slug: `course-access-${Date.now()}`,
				properties: {},
			});
			await kit.internalAdapter.attachProductBenefit(product.id, benefit.id);

			const session = await createOverHttp(
				bodyFor("PAYMENT", customer.id, price.id),
			);

			expect(session.metadata._senly_benefit_ids).toEqual([benefit.id]);
		});
	},
);
```

- [ ] **Step 2: Run, expect FAIL.** `cd packages/senly && printf 'bunx vitest run --config ../../vitest.config.ts tests/api/routes/checkout-sessions\n' | newgrp docker` → 3 failed: the two refusals fail with `Error: Expected ApiError` (the session was created), the benefits test with `expected [] to deeply equal [ Array(1) ]`. "skipped" means Docker was not reached, which is not a pass.
- [ ] **Step 3: Implement.** In `index.ts`:
  - L3: add `CheckoutSessionMode` to the `@senly/shared` value import.
  - L137: `enum: ["PAYMENT", "SUBSCRIPTION"],`. L139: `"The mode of the checkout session. 'PAYMENT' for one-time purchases, 'SUBSCRIPTION' for recurring billing."`
  - L406: `if (mode === CheckoutSessionMode.PAYMENT && price.type !== "ONE_TIME") {`; L408 message says `mode is 'PAYMENT'. Use mode 'SUBSCRIPTION'`.
  - L415: `mode === CheckoutSessionMode.SUBSCRIPTION &&`; L419 message says `Use mode 'PAYMENT'`.
  - L486: `mode === CheckoutSessionMode.PAYMENT`.
- [ ] **Step 4: Run, expect PASS.** Same command → `Tests 3 passed (3)`. Then `printf 'bunx vitest run --config ../../vitest.config.ts tests/api/openapi/generate.test.ts\n' | newgrp docker` → all pass.
- [ ] **Step 5: Lint, format, commit.** `bunx oxfmt src/api/routes/checkout-sessions/index.ts tests/api/routes/checkout-sessions/checkout-session-create.integration.test.ts && bunx oxlint src/api/routes/checkout-sessions tests/api/routes/checkout-sessions` (no errors; the `require-safety-comment-for-type-assertion` warnings match the subscription tests).

```
fix(senly): check checkout session mode against the uppercase enum

The create handler compared mode with "payment" and "subscription", but the request
schema only accepts PAYMENT and SUBSCRIPTION. No price type check ever ran and PAYMENT
sessions stored no benefit ids, so a completed session granted nothing.
```

### A2 Read the idempotency key with getHeader

- [ ] **Step 1: Write the failing test.** Append inside the `describe` block:

```ts
test("a callable create reads the key from headers and replays by it", async () => {
	const api = toPaymentEndpoints(
		{ checkout: { sessions: { create: createCheckoutSession(rateLimiters) } } },
		context,
	);
	const { customer, price } = await seed(Price.ONE_TIME);
	const call = {
		body: bodyFor("PAYMENT", customer.id, price.id),
		headers: { "idempotency-key": `studio-${randomUUID()}` },
	};

	const first = (await api.checkout.sessions.create(
		call,
	)) as CheckoutSessionResponse;
	const replay = (await api.checkout.sessions.create(
		call,
	)) as CheckoutSessionResponse;

	expect(first.id).toMatch(/^cs_/);
	expect(replay.id).toBe(first.id);
});
```

- [ ] **Step 2: Run, expect FAIL.** Same command → 1 failed, `Caused by: IdempotencyKeyRequiredError … errorCode: 'IDEMPOTENCY_KEY_REQUIRED'`; the three A1 tests still pass.
- [ ] **Step 3: Implement.** Replace L449-450 with `const idempotencyKey = ctx.getHeader("idempotency-key")?.trim() ?? "";`. Leave the same read in `payment-intents/index.ts:595,1466` and `refunds/index.ts:213` alone; Studio does not call them.
- [ ] **Step 4: Run, expect PASS.** Same command → `Tests 4 passed (4)`. Then `bun run check-types` in `packages/senly` → exit 0.
- [ ] **Step 5: Lint, format, commit.** Run the same oxfmt/oxlint pair, then:

```
fix(senly): read the checkout idempotency key from call headers

ctx.request is set only when a Request is passed, so an $api call with headers never
had a key and every callable create failed IDEMPOTENCY_KEY_REQUIRED. getHeader reads
the call's headers and still reads the request's headers over HTTP.
```

Verify: `cd packages/senly && printf 'bun run test\n' | newgrp docker` (no new failures) and `bun run check-types`.

A dry run of this exact test file in a throwaway worktree showed 4 failed before the change and 4 passed after (with `generate.test.ts`, 28 passed).

---

## PR B — Fixture sessions

Branch `chore/fixture-checkout-sessions`, worktree `../senly-wt/fixture`, base: the docs commit on `feat/studio-checkout`.

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts`: families after `SUBSCRIPTION_SEAT = 20` (L69); `SEEDED_TABLES` after `"payment_intents"` (L85); `customerEmail` helper after `EMAIL_DOMAINS` (L172-178), used by `seedCustomers` (L210); `seedCheckoutSessions` after `seedPaymentIntents` (ends L1128); call it in `main` after `seedPaymentIntents()` (L1982); add `"checkout_session_line_items"` to the `setval` list (L1995-1999); summary `padEnd(22)` becomes `padEnd(28)` (L2016), because `checkout_session_line_items` is 27 characters long.
- Modify: `apps/studio-fixture/README.md` (the `seeded rows` block, L71-93)
- Test (new): `packages/studio/tests/fixture-checkout-sessions.test.ts` (harness copied from `fixture-subscription-items.test.ts:1-54`; sequence check copied from `fixture-invoice-lines.test.ts:144-148`)

**Data** (12 sessions, 14 line items; checked against `schema.pg.sql` L693-742):

- Prices: `READER_PRICE` (5, ONE_TIME, 850_000) and `WORKSHOP_PRICE` (9, ONE_TIME, 2_500_000) are the only one-time prices. Both are active; `ARCHIVED_PRICE` is 8. The SUBSCRIPTION session uses `GROWTH_MONTHLY` (2, RECURRING).
- COMPLETE sessions link intents 57 (customer 39, 987_500) and 56 (customer 32, 950_000). Both are SUCCEEDED. Neither pays an invoice, has a refund (`i % 10 === 9`) or has a subscription (`i % 6 === 0`). The customer comes from `intentCustomer[intent]`. `created_at` is `intentCreatedAt[intent] - 10 min` and `completed_at` is `intentCreatedAt[intent] + 90_000`, the intent's own `completed_at` (L1121). Known gap: the amounts are close to the session totals but not equal. The only free-standing match would be intent 22 (850_000), and it pays INV-1009.
- Customers 11, 14, 20, 21, 27, 29, 30, 33, 35, 36. None is deleted (deleted customers are 12, 25 and 38), and each was created at least 11 days before its session (`customerCreatedAt`).
- Links: `public_token = cs_pub_<uuid hex>`, `checkout_path = /checkout/<token>`, `checkout_url = https://pay.acme.test<path>`. All three are set or all three are null, which satisfies `checkout_session_link_fields_check`. This is the shape `buildCheckoutSessionPath` / `buildCheckoutSessionUrl` in `packages/senly/src/utils/checkout-links.ts:59-68` produce.
- `agent_order_id` and `subscription_id` stay null: the fixture seeds no agent orders, and the SDK never sets a session's subscription.

Tasks:

- [ ] **B1 Failing seed test.** Create `packages/studio/tests/fixture-checkout-sessions.test.ts`. Copy the header, imports, `skip`, `FIXTURE_DIR`, `beforeAll` (spawn `bun src/seed.ts`) and `afterAll` from `fixture-subscription-items.test.ts:8-54`, with the describe name `"studio fixture checkout sessions"`. Then add these tests:

```ts
it("seeds 12 sessions across every status, expiry and link case", async () => {
	const { rows } = await kit.pool.query(
		`select mode::text as mode, status::text as status, expires_at < now() as past,
		        public_token is not null as linked, count(*)::int as total
		   from checkout_sessions group by 1, 2, 3, 4 order by 1, 2, 3, 4`,
	);
	const row = (
		mode: string,
		status: string,
		past: boolean,
		linked: boolean,
		total: number,
	) => ({ mode, status, past, linked, total });
	expect(rows).toEqual([
		row("PAYMENT", "COMPLETE", true, false, 1),
		row("PAYMENT", "COMPLETE", true, true, 1),
		row("PAYMENT", "EXPIRED", true, false, 1),
		row("PAYMENT", "EXPIRED", true, true, 1),
		row("PAYMENT", "OPEN", false, false, 2),
		row("PAYMENT", "OPEN", false, true, 3),
		row("PAYMENT", "OPEN", true, false, 1),
		row("PAYMENT", "OPEN", true, true, 1),
		row("SUBSCRIPTION", "OPEN", false, true, 1),
	]);
});

it("pays every COMPLETE session, and only those, with its own customer's succeeded intent", async () => {
	const { rows } = await kit.pool.query(
		`select cs.status::text as status, count(*)::int as sessions,
		        count(cs.payment_intent_id)::int as with_intent,
		        count(cs.completed_at)::int as completed,
		        count(*) filter (where pi.status = 'SUCCEEDED'
		                           and pi.customer_id = cs.customer_id)::int as paid
		   from checkout_sessions cs
		   left join payment_intents pi on pi.id = cs.payment_intent_id
		  group by 1 order by 1`,
	);
	expect(rows).toEqual([
		{ status: "COMPLETE", sessions: 2, with_intent: 2, completed: 2, paid: 2 },
		{ status: "EXPIRED", sessions: 2, with_intent: 0, completed: 0, paid: 0 },
		{ status: "OPEN", sessions: 8, with_intent: 0, completed: 0, paid: 0 },
	]);
});

it("bills PAYMENT sessions only on active one-time prices", async () => {
	// The left joins turn a session with no lines into a null-typed row.
	const { rows } = await kit.pool.query(
		`select cs.mode::text as mode, p.type::text as type, p.active,
		        count(l.id)::int as lines, count(distinct cs.id)::int as sessions
		   from checkout_sessions cs
		   left join checkout_session_line_items l on l.session_id = cs.id
		   left join prices p on p.id = l.price_id
		  group by 1, 2, 3 order by 1, 2, 3`,
	);
	expect(rows).toEqual([
		{
			mode: "PAYMENT",
			type: "ONE_TIME",
			active: true,
			lines: 13,
			sessions: 11,
		},
		{
			mode: "SUBSCRIPTION",
			type: "RECURRING",
			active: true,
			lines: 1,
			sessions: 1,
		},
	]);
});

it("copies each live customer's email onto the session", async () => {
	const { rows } = await kit.pool.query<{ wrong: number }>(
		`select count(*) filter (where cs.customer_email <> c.email or c.deleted)::int as wrong
		   from checkout_sessions cs join customers c on c.id = cs.customer_id`,
	);
	expect(rows).toEqual([{ wrong: 0 }]);
});

it("moves the line-item sequence past the seeded ids", async () => {
	const { rows } = await kit.pool.query<{ past: boolean | null }>(
		`select nextval(pg_get_serial_sequence('checkout_session_line_items', 'id'))
		        > (select max(id) from checkout_session_line_items) as past`,
	);
	expect(rows).toEqual([{ past: true }]);
});
```

- [ ] **B2 Run it and watch it fail.** Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-checkout-sessions.test.ts\n' | newgrp docker`. Expected: the tests run (they are not skipped) and fail, because the tables are empty (`rows` is `[]`, and `past` is null).
- [ ] **B3 Seed the rows** in `seed.ts`:
  - After L69 add `const CHECKOUT_SESSION = 21;` and `const CHECKOUT_LINE = 22;`.
  - After `"payment_intents"` in `SEEDED_TABLES` add `"checkout_sessions", "checkout_session_line_items",`.
  - Add `const customerEmail = (index: number) => \`${FIRST_NAMES[index % FIRST_NAMES.length].toLowerCase()}.${LAST_NAMES[(index * 7) % LAST_NAMES.length].toLowerCase()}${index}@${EMAIL_DOMAINS[index % EMAIL_DOMAINS.length]}\`;`. In `seedCustomers`, replace L210 with `customerEmail(i),`.
  - After `seedPaymentIntents` add:

```ts
type CheckoutSessionSpec = {
	lines: Array<{ price: number; quantity: number }>;
	link: boolean;
} & (
	| {
			status: "OPEN" | "EXPIRED";
			customer: number;
			hoursAgo: number;
			live?: true;
			mode?: "SUBSCRIPTION";
	  }
	| { status: "COMPLETE"; intent: number }
);

const CHECKOUT_BASE_URL = "https://pay.acme.test";
/** The seed clock is in the past, so an OPEN session that must still read as open expires years after it. */
const LIVE_EXPIRES_AT = Date.UTC(2031, 0, 5, 9, 0, 0);
const reader = (quantity: number) => ({ price: READER_PRICE, quantity });
const workshop = (quantity: number) => ({ price: WORKSHOP_PRICE, quantity });

const CHECKOUT_SESSION_SPECS: CheckoutSessionSpec[] = [
	{
		status: "OPEN",
		customer: 11,
		hoursAgo: 2,
		live: true,
		link: true,
		lines: [reader(1)],
	},
	{
		status: "OPEN",
		customer: 14,
		hoursAgo: 5,
		live: true,
		link: true,
		lines: [reader(2)],
	},
	{
		status: "OPEN",
		customer: 20,
		hoursAgo: 9,
		live: true,
		link: true,
		lines: [reader(4)],
	},
	{
		status: "OPEN",
		customer: 21,
		hoursAgo: 20,
		live: true,
		link: false,
		lines: [reader(2)],
	},
	{
		status: "OPEN",
		customer: 27,
		hoursAgo: 30,
		live: true,
		link: false,
		lines: [reader(3)],
	},
	// Nothing sweeps OPEN sessions, so real data keeps some past their expiry.
	{
		status: "OPEN",
		customer: 29,
		hoursAgo: 96,
		link: true,
		lines: [reader(1), workshop(1)],
	},
	{
		status: "OPEN",
		customer: 30,
		hoursAgo: 144,
		link: false,
		lines: [workshop(1)],
	},
	{
		status: "EXPIRED",
		customer: 33,
		hoursAgo: 192,
		link: true,
		lines: [reader(1)],
	},
	{
		status: "EXPIRED",
		customer: 35,
		hoursAgo: 216,
		link: false,
		lines: [reader(1), workshop(2)],
	},
	{ status: "COMPLETE", intent: 57, link: true, lines: [reader(1)] },
	{ status: "COMPLETE", intent: 56, link: false, lines: [reader(1)] },
	{
		status: "OPEN",
		mode: "SUBSCRIPTION",
		customer: 36,
		hoursAgo: 3,
		live: true,
		link: true,
		lines: [{ price: GROWTH_MONTHLY, quantity: 1 }],
	},
];

const seedCheckoutSessions = async () => {
	const rows: unknown[][] = [];
	const lineRows: unknown[][] = [];
	for (let i = 0; i < CHECKOUT_SESSION_SPECS.length; i += 1) {
		const spec = CHECKOUT_SESSION_SPECS[i];
		const id = uuidFor(CHECKOUT_SESSION, i);
		const complete = spec.status === "COMPLETE";
		const customer = complete ? intentCustomer[spec.intent] : spec.customer;
		const createdAt = complete
			? intentCreatedAt[spec.intent] - 10 * 60_000
			: EPOCH - spec.hoursAgo * HOUR_MS;
		const completedAt = complete ? intentCreatedAt[spec.intent] + 90_000 : null;
		// The SDK opens a session for 24 hours.
		const expiresAt =
			!complete && spec.live ? LIVE_EXPIRES_AT : createdAt + DAY_MS;
		const token = spec.link ? `cs_pub_${id.replaceAll("-", "")}` : null;
		const path = token === null ? null : `/checkout/${token}`;
		rows.push([
			id,
			uuidFor(CUSTOMER, customer),
			customerEmail(customer),
			!complete && spec.mode === "SUBSCRIPTION" ? "SUBSCRIPTION" : "PAYMENT",
			spec.status,
			"/checkout/success",
			"/checkout/cancel",
			token,
			path,
			path === null ? null : `${CHECKOUT_BASE_URL}${path}`,
			complete ? uuidFor(PAYMENT_INTENT, spec.intent) : null,
			iso(expiresAt),
			completedAt === null ? null : iso(completedAt),
			JSON.stringify({ orderRef: `CO-${2_001 + i}` }),
			iso(createdAt),
			iso(completedAt ?? (spec.status === "EXPIRED" ? expiresAt : createdAt)),
		]);
		for (const line of spec.lines) {
			lineRows.push([
				serialFor(CHECKOUT_LINE, lineRows.length),
				id,
				uuidFor(PRICE, line.price),
				line.quantity,
				iso(createdAt),
			]);
		}
	}
	await insertRows(
		"checkout_sessions",
		[
			"id",
			"customer_id",
			"customer_email",
			"mode",
			"status",
			"success_url",
			"cancel_url",
			"public_token",
			"checkout_path",
			"checkout_url",
			"payment_intent_id",
			"expires_at",
			"completed_at",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
	await insertRows(
		"checkout_session_line_items",
		["id", "session_id", "price_id", "quantity", "created_at"],
		lineRows,
	);
};
```

- In `main`, add `await seedCheckoutSessions();` after `seedPaymentIntents()`. It reads `intentCustomer` and `intentCreatedAt`, which `seedPaymentIntents` fills. Add `"checkout_session_line_items"` to the `setval` loop, and change `padEnd(22)` to `padEnd(28)`.
- [ ] **B4 README.** Run `printf 'cd apps/studio-fixture && bun run up && bun run seed\n' | newgrp docker`. Replace the README's `seeded rows` block (L71-93) with the printed summary. Two of its lines will be `  checkout_sessions              12` and `  checkout_session_line_items    14`, after `payment_intents`.
- [ ] **B5 Green.** Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-checkout-sessions.test.ts tests/fixture-subscription-items.test.ts tests/fixture-invoice-lines.test.ts tests/fixture-event-deliveries.test.ts\n' | newgrp docker`. Expected: all pass, 0 skipped (the `customerEmail` refactor must not move any other fixture row). Then run `cd apps/studio-fixture && bun run check-types && bunx oxlint src/seed.ts`, and `bunx oxfmt apps/studio-fixture/src/seed.ts apps/studio-fixture/README.md packages/studio/tests/fixture-checkout-sessions.test.ts`.
- [ ] **B6 Commit.**

```
chore(studio-fixture): seed checkout sessions and their line items

Studio's checkout pages need sessions in every state the SDK leaves behind: open with and
without a link, open past expiry (nothing sweeps them), expired, complete with its payment
intent, and one subscription-mode session. Line-item ids are fixed, so the sequence moves past them.
```

- [ ] **B7 Docs.** Fill "As built → B" in `docs/superpowers/specs/2026-09-28-studio-checkout-phase5-design.md` (rows shipped; the known gap that the COMPLETE amounts differ from their intents). Then update the parent spec's roadmap note. Commit `docs(studio): record the checkout fixture as built`.

---

## PR C — Server lane

Branch `feat/studio-checkout-lane`. C1–C5 need neither A nor B; merge A and B into the branch before C6 (Docker write test) and C7 (smoke).

**Files:**

- Modify: `packages/studio/src/lanes/domain/contract.ts`: add the checkout block after `subscriptionCancelResultSchema` (L2184-2190), ops after `"subscriptions.resume"` L2247, codes after `"proration_credit_not_supported"` L107, and a bullet for each code in the doc comment at L57-88
- Modify: `packages/studio/src/lanes/domain/errors.ts`: `DOMAIN_ERROR_STATUS` (404 after L31, the two 409s after L37); add `CHECKOUT_SESSION_ERROR_CODES` and `toCheckoutSessionDomainError` after L309
- Modify: `packages/studio/src/lanes/domain/read.ts`: Sdk types after `SdkSubscription` L154-171; three finders on `DomainContext.internalAdapter` after L748; the read functions after `readSubscriptionDetail` (ends L2935)
- Modify: `packages/studio/src/lanes/domain/write.ts`: `DomainWriteCallable` L85-88 (add `headers`), `DomainWriteCallables` (add `checkout` after L136), the write functions at the end of the file
- Modify: `packages/studio/src/lanes/domain/index.ts`: `DomainLane` (before L368), `checkoutSessionSummaryOf` after L498, the lane methods after L717, paths after L793, routes after L1388
- Modify: `packages/studio/ui/src/lib/domain-errors.ts`: `LANE_COPY` gets entries for the three new codes (C1; D owns `isStaleCheckoutSessionWrite`)
- Modify the fake `DomainWriteCallables` literals (C4): `tests/domain-lane.test.ts:968`, `domain-phase3-contract.test.ts:351`, `domain-routes-catalog.test.ts:455,758`, `domain-routes-invoices.test.ts:294`, `domain-routes-subscriptions.test.ts:272`, `domain-writes-catalog.test.ts:206,270,317`, `domain-writes-invoices.test.ts:183`, `domain-writes-subscriptions.test.ts:142`. Each gains `checkout: { sessions: { create: <its refuse/unexpected>, expire: <same> } }`.
- Test (new): `tests/domain-checkout-contract.test.ts`, `tests/domain-checkout-mapping.test.ts`, `tests/domain-writes-checkout.test.ts` (pure half and Docker half), `tests/domain-routes-checkout.test.ts`

**Contract produced (consumed by D), exact exports from `contract.ts`:**

```ts
export const checkoutSessionIdSchema = z.string().regex(/^cs_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Expected a checkout session id of the form cs_<uuid>");
export const checkoutSessionStatusSchema = z.enum(["OPEN", "COMPLETE", "EXPIRED"]); // CheckoutSessionStatus in @senly/shared constants.ts:270
export const checkoutSessionModeSchema = z.enum(["PAYMENT", "SUBSCRIPTION"]);    // CheckoutSessionMode, constants.ts:265
export const checkoutSessionSummarySchema = z.object({
	id: checkoutSessionIdSchema, customerId: customerIdSchema, customerName: z.string().nullable(), customerEmail: z.string(),
	mode: checkoutSessionModeSchema, status: checkoutSessionStatusSchema, pastExpiry: z.boolean(),
	amount: z.number().int(), currency: z.string().nullable(), itemCount: z.number().int(), linkUrl: z.string().nullable(),
	paymentIntentId: z.string().nullable(), subscriptionId: z.string().nullable(),
	expiresAt: z.string(), completedAt: z.string().nullable(), createdAt: z.string(),
});
export const checkoutSessionLineItemSchema = z.object({ priceId: z.string(), productId: z.string(), productName: z.string(), unitAmount: z.number().int(), currency: z.string(), quantity: z.number().int(), amount: z.number().int() });
export const checkoutSessionDetailSchema = z.object({ session: checkoutSessionSummarySchema, successPath: z.string().nullable(), cancelPath: z.string().nullable(), metadata: z.unknown(), lineItems: z.array(checkoutSessionLineItemSchema), paymentIntent: paymentIntentSummarySchema.nullable(), timeline: z.array(eventSummarySchema) });
export const checkoutSessionListSchema = z.object({ data: z.array(checkoutSessionSummarySchema), hasMore: z.boolean() });
export const checkoutSessionListQuerySchema; // subscriptionListQuerySchema L2077-2094 verbatim, with checkoutSessionIdSchema cursors and checkoutSessionStatusSchema
export const encodeCheckoutSessionListQuery / decodeCheckoutSessionListQuery; // L2104-2134 verbatim, renamed
const appPathSchema = z.string().regex(/^\/(?!\/)/, "Expected a path starting with a single /"); // the SDK's RedirectPathSchema, checkout-session.schema.ts:13-16
export const checkoutSessionCreateInputSchema = z.object({
	customerId: customerIdSchema,
	lineItems: z.array(z.object({ priceId: priceIdSchema, quantity: z.number().int().min(1) })).min(1),
	successPath: appPathSchema, cancelPath: appPathSchema,
	linkBaseUrl: z.url({ protocol: /^https?$/ }).optional(),
	idempotencyKey: z.string().min(1),
});
```

Types: `CheckoutSessionStatus`, `CheckoutSessionMode`, `CheckoutSessionSummary`, `CheckoutSessionLineItem`, `CheckoutSessionDetail`, `CheckoutSessionList`, `CheckoutSessionListQuery` (z.infer), `CheckoutSessionListQueryInput` (z.input), and `CheckoutSessionCreateInput = z.input<typeof checkoutSessionCreateInputSchema>`. `amount` sums `unitAmount × quantity`, `itemCount` counts line rows, and `currency` is the first line's (null only with no lines). `pastExpiry` is `status === "OPEN" && expiresAt < now`. The ops are `checkout_sessions.list|get|create|expire`. The codes are `unknown_checkout_session` 404, `checkout_session_not_open` 409 and `checkout_create_in_progress` 409.

`DomainLane`: `listCheckoutSessions(query: CheckoutSessionListQueryInput): Promise<CheckoutSessionList>`, `getCheckoutSession(id: string): Promise<CheckoutSessionDetail>`, `createCheckoutSession(input: unknown): Promise<CheckoutSessionSummary>`, `expireCheckoutSession(id: string): Promise<CheckoutSessionSummary>`.

Tasks. Use TDD: write the test, watch it fail, implement, watch it pass, then commit. Run tests from `packages/studio` with `bunx vitest run --config ../../vitest.config.ts <file>`.

- [ ] **C1 Contract.** Write the test below, add the schemas, ops and codes, their `DOMAIN_ERROR_STATUS` entries, and `LANE_COPY` for each code. Use the copy sent to D:
  - `unknown_checkout_session`: "No such checkout session"
  - `checkout_session_not_open`: "This session is no longer open"
  - `checkout_create_in_progress`: "This session is still being created"

  `LANE_COPY` is `Record<DomainErrorCode, LaneCopy>`, and `check-types` also runs `ui/tsconfig.json`, so the copy lands in this commit, as in a36e49b2. Expect `domain-checkout-contract.test.ts` to fail on the missing exports, then pass. Run `bun run check-types`. Commit it alone as `feat(studio): add the checkout session shapes to the domain lane contract`, with the body: "The lane and the pages are built separately against this contract, so the shapes, ops and error codes land first, each code with its status and UI copy." Send its sha to the orchestrator, since D branches from it.

```ts
import { describe, expect, it } from "vitest";
import {
	checkoutSessionCreateInputSchema,
	checkoutSessionIdSchema,
	decodeCheckoutSessionListQuery,
	encodeCheckoutSessionListQuery,
} from "../src/lanes/domain/contract";

const SESSION_ID = "cs_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_SESSION_ID = "cs_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const PRICE_ID = "price_01234567-89ab-cdef-0123-456789abcdef";
const decode = (query: string) =>
	decodeCheckoutSessionListQuery(new URLSearchParams(query));
const body = {
	customerId: CUSTOMER_ID,
	lineItems: [{ priceId: PRICE_ID, quantity: 2 }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	idempotencyKey: "studio-7f3a",
};

describe("checkout session ids", () => {
	it("accepts cs_<uuid> and refuses another prefix, a bare uuid or a public token", () => {
		expect(checkoutSessionIdSchema.safeParse(SESSION_ID).success).toBe(true);
		for (const id of [
			CUSTOMER_ID,
			"01234567-89ab-cdef-0123-456789abcdef",
			"cs_pub_9Vk2sQ7pXn4TzL8m",
		]) {
			expect(checkoutSessionIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("checkout session list query", () => {
	it("defaults the limit, holds it to 1..100 and decodes both filters", () => {
		expect(decode(`status=OPEN&customer=${CUSTOMER_ID}`).data).toEqual({
			limit: 25,
			status: "OPEN",
			customer: CUSTOMER_ID,
		});
		expect(decode("limit=100").data?.limit).toBe(100);
		for (const query of [
			"limit=0",
			"limit=101",
			"limit=ten",
			"status=open",
			"status=PAID",
			`customer=${SESSION_ID}`,
			`starting_after=${CUSTOMER_ID}`,
		]) {
			expect(decode(query).success, query).toBe(false);
		}
	});
	it("refuses both cursors at once", () => {
		const parsed = decode(
			`starting_after=${SESSION_ID}&ending_before=${OTHER_SESSION_ID}`,
		);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: SESSION_ID,
				status: "EXPIRED" as const,
				customer: CUSTOMER_ID,
			},
			{ limit: 10, endingBefore: OTHER_SESSION_ID },
		]) {
			expect(decode(encodeCheckoutSessionListQuery(query)).data).toEqual(query);
		}
	});
});

describe("checkout session create body", () => {
	it("accepts a payment session with or without a link base", () => {
		expect(checkoutSessionCreateInputSchema.safeParse(body).success).toBe(true);
		expect(
			checkoutSessionCreateInputSchema.safeParse({
				...body,
				linkBaseUrl: "http://localhost:3000",
			}).success,
		).toBe(true);
	});
	it("refuses a body the lane cannot send or the SDK would refuse", () => {
		const { idempotencyKey: _key, ...keyless } = body;
		for (const [label, bad] of [
			["no lines", { ...body, lineItems: [] }],
			[
				"zero quantity",
				{ ...body, lineItems: [{ priceId: PRICE_ID, quantity: 0 }] },
			],
			[
				"fractional quantity",
				{ ...body, lineItems: [{ priceId: PRICE_ID, quantity: 1.5 }] },
			],
			[
				"another resource's id as price",
				{ ...body, lineItems: [{ priceId: CUSTOMER_ID, quantity: 1 }] },
			],
			[
				"protocol-relative success path",
				{ ...body, successPath: "//evil.example/ok" },
			],
			[
				"absolute cancel url",
				{ ...body, cancelPath: "https://shop.example/cancel" },
			],
			[
				"non-http link base",
				{ ...body, linkBaseUrl: "ftp://pay.example.co.ke" },
			],
			["relative link base", { ...body, linkBaseUrl: "pay.example.co.ke" }],
			["empty key", { ...body, idempotencyKey: "" }],
			["no key", keyless],
		] as const) {
			expect(
				checkoutSessionCreateInputSchema.safeParse(bad).success,
				label,
			).toBe(false);
		}
	});
});
```

- [ ] **C2 Errors.** Add the map after L309, following `SUBSCRIPTION_ERROR_CODES` L295-305:

```ts
/** Create's customer and price refusals are the payload's fault, not a missing session. */
export const CHECKOUT_SESSION_ERROR_CODES: Readonly<
	Record<string, DomainErrorCode>
> = {
	CHECKOUT_SESSION_NOT_FOUND: "unknown_checkout_session",
	SESSION_NOT_OPEN: "checkout_session_not_open",
	// IdempotencyInProgressError, packages/errors/src/index.ts:88: the same key is still running.
	IDEMPOTENCY_IN_PROGRESS: "checkout_create_in_progress",
	CUSTOMER_NOT_FOUND: "invalid_input",
	PRICE_NOT_FOUND: "invalid_input",
	PRICE_NOT_ACTIVE: "invalid_input",
	PRICE_TYPE_MISMATCH: "invalid_input",
};
export const toCheckoutSessionDomainError = (
	cause: unknown,
): StudioDomainError => recodeBySdkCode(cause, CHECKOUT_SESSION_ERROR_CODES);
```

Test: put this in `domain-checkout-mapping.test.ts`. Copy `refusal` and the `afterEach` from `domain-subscriptions-mapping.test.ts:107-119`. Expect it to fail on the missing export. Commit as `feat(studio): translate checkout session refusals into lane codes`, with the body: "A replayed create whose first attempt is still running answers 409 IDEMPOTENCY_IN_PROGRESS; the page needs to tell that apart from a bad payload."

```ts
describe("toCheckoutSessionDomainError", () => {
	it("re-codes each checkout refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "CHECKOUT_SESSION_NOT_FOUND", "unknown_checkout_session", 404],
			[400, "SESSION_NOT_OPEN", "checkout_session_not_open", 409],
			[409, "IDEMPOTENCY_IN_PROGRESS", "checkout_create_in_progress", 409],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[404, "PRICE_NOT_FOUND", "invalid_input", 400],
			[400, "PRICE_NOT_ACTIVE", "invalid_input", 400],
			[400, "PRICE_TYPE_MISMATCH", "invalid_input", 400],
			[400, "IDEMPOTENCY_KEY_REUSE", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toCheckoutSessionDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});
	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(
			toCheckoutSessionDomainError(new Error("connection reset")).code,
		).toBe("write_failed");
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
```

- [ ] **C3 Reads.** Changes in `read.ts`:
  - Types:
    - `SdkCheckoutSessionLineItem = { id: number; price_id: string; quantity: number; created_at: number }`.
    - `SdkCheckoutSession`: `id`, `mode`, `customer_id`, `customer_email`, `status`, `url: string|null`, `success_url`, `cancel_url`, `payment_intent_id`, `subscription_id`, `line_items`, `expires_at`, `completed_at: number|null`, `metadata?: unknown`, `created_at`. This is `checkoutSessionResponse`, `internal-adapter.ts:1528-1565`.
    - `CheckoutPrice = { productId; productName; unitAmount: number; currency }`.
  - `DomainContext.internalAdapter` adds:
    - `listCheckoutSessions(limit?, startingAfter?, endingBefore?, where?: { customer_id?: string; status?: string }): Promise<SdkList<SdkCheckoutSession>>`
    - `findCheckoutSessionById(sessionId): Promise<SdkCheckoutSession | null>`
    - `findCheckoutSessionLineItemsBySession(sessionId, limit?, startingAfter?: number, endingBefore?: number): Promise<SdkList<SdkCheckoutSessionLineItem>>`

    `findCheckoutSessionById` answers `line_items: []` (`internal-adapter.ts:9118-9124`). So `findCheckoutSession(ctx, id)` refuses a malformed id as `unknown_checkout_session`, like `findSubscription` L2797-2817. It reads the row, reads the lines with the finder at `DOMAIN_LIST_LIMIT_MAX`, and sorts them by `id` ascending.

  - `readCheckoutPrices(ctx, sessions)` makes one `ctx.adapter.findMany({ model: "prices", where: [{ field: "id", operator: "in", value: <distinct bare ids> }], limit })`. It reads archived prices too, so it does not use `findPricesByIds`, which drops them (`internal-adapter.ts:2843-2852`). The rows are cast as at L2187-2190. Product names come from one `readProductNames` call (L2717). The product name falls back to its id as in `productNameOf` (L2640).
  - `toCheckoutSessionSummary(session, customerName, prices: ReadonlyMap<string, CheckoutPrice>, now: Date)`: a line whose price is absent counts 0, which the foreign key rules out.
  - `readCheckoutSessions(ctx, query, now)` runs one list call, then `readCustomerNames` (L2485) in parallel with `readCheckoutPrices`.
  - `readCheckoutSessionSummary(ctx, id, now)`.
  - `readCheckoutSessionDetail(ctx, id, now)`:
    - `paymentIntent`: `findPaymentIntentById(session.payment_intent_id)` mapped with `toPaymentIntentSummary`, or null.
    - `timeline`: `listEvents(DETAIL_RELATED_LIMIT, undefined, undefined, { object_type: "checkout_session", object_id: physicalId })`, as at L2906-2911.
    - `successPath`/`cancelPath` come from `success_url`/`cancel_url`.
  - Lane wiring in `index.ts`: `listCheckoutSessions` parses with `checkoutSessionListQuerySchema`, rejecting with `invalidQuery(…, "the checkout session query could not be parsed.")` as at L681-692, then calls `run((ctx) => readCheckoutSessions(ctx, parsed.data, now()))`. `getCheckoutSession` calls `readCheckoutSessionDetail(ctx, id, now())`. `now` is the lane clock (L469) that discounts already use (L645).

  Add these tests to the mapping file. Expect them to fail, then pass. Commit as `feat(studio): read checkout sessions through the domain lane`, with the body: "Prices are read from the rows, archived ones included, once per page, so a session keeps its totals after its price is archived."

```ts
const CREATED = 1_700_000_000;
const NOW = new Date((CREATED + 3_600) * 1000);
const PRICE_A = "price_0199a0a0-0000-7000-8000-00000000000a";
const PRICE_B = "price_0199a0a0-0000-7000-8000-00000000000b";
const session: SdkCheckoutSession = {
	id: "cs_0199a0a0-0000-7000-8000-000000000001",
	mode: "PAYMENT",
	customer_id: "cus_0199a0a0-0000-7000-8000-000000000002",
	customer_email: "ada@example.com",
	status: "OPEN",
	url: "https://pay.example.co.ke/checkout/cs_pub_abc",
	success_url: "/checkout/success",
	cancel_url: "/checkout/cancel",
	payment_intent_id: null,
	subscription_id: null,
	line_items: [
		{ id: 1, price_id: PRICE_A, quantity: 2, created_at: CREATED },
		{ id: 2, price_id: PRICE_B, quantity: 1, created_at: CREATED },
	],
	expires_at: CREATED + 7_200,
	completed_at: null,
	metadata: {},
	created_at: CREATED,
};
const prices = new Map<string, CheckoutPrice>([
	[
		PRICE_A,
		{
			productId: "prod_a",
			productName: "Setup",
			unitAmount: 1_500,
			currency: "KES",
		},
	],
	[
		PRICE_B,
		{
			productId: "prod_b",
			productName: "Onboarding",
			unitAmount: 4_000,
			currency: "KES",
		},
	],
]);
const at = (seconds: number) => new Date(seconds * 1000);

describe("toCheckoutSessionSummary", () => {
	it("totals unit amount times quantity and turns seconds into ISO strings", () => {
		expect(
			toCheckoutSessionSummary(session, "Ada Lovelace", prices, NOW),
		).toEqual({
			id: session.id,
			customerId: session.customer_id,
			customerName: "Ada Lovelace",
			customerEmail: "ada@example.com",
			mode: "PAYMENT",
			status: "OPEN",
			pastExpiry: false,
			amount: 7_000,
			currency: "KES",
			itemCount: 2,
			linkUrl: "https://pay.example.co.ke/checkout/cs_pub_abc",
			paymentIntentId: null,
			subscriptionId: null,
			expiresAt: "2023-11-15T00:13:20.000Z",
			completedAt: null,
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});
	it("marks an open session past its expiry by the lane's clock, and never a closed one", () => {
		expect(
			toCheckoutSessionSummary(session, null, prices, at(CREATED + 7_200))
				.pastExpiry,
		).toBe(false);
		expect(
			toCheckoutSessionSummary(session, null, prices, at(CREATED + 7_201))
				.pastExpiry,
		).toBe(true);
		for (const status of ["EXPIRED", "COMPLETE"]) {
			expect(
				toCheckoutSessionSummary(
					{ ...session, status },
					null,
					prices,
					at(CREATED + 7_201),
				).pastExpiry,
				status,
			).toBe(false);
		}
	});
});

describe("readCheckoutSessions", () => {
	it("reads each distinct price once for the page, archived or not", async () => {
		const priceReads: unknown[] = [];
		const priceRow = (id: string, amount: number) => ({
			id,
			product_id: "0199a0a0-0000-7000-8000-00000000000c",
			unit_amount: amount,
			currency: "KES",
			type: "ONE_TIME",
			model: "FLAT",
			billing_interval: null,
			billing_interval_count: null,
			active: false,
			archived_at: new Date(),
			created_at: new Date(),
		});
		// SAFETY: readCheckoutSessions reaches only these members.
		const ctx = {
			adapter: {
				findMany: async (query: {
					model: string;
					where: Array<{ value: unknown }>;
				}) => {
					if (query.model !== "prices")
						return [
							{ id: "0199a0a0-0000-7000-8000-00000000000c", name: "Setup" },
						];
					priceReads.push(query.where[0]?.value);
					return [
						priceRow(PRICE_A.slice(6), 1_500),
						priceRow(PRICE_B.slice(6), 4_000),
					];
				},
			},
			internalAdapter: {
				listCheckoutSessions: async () => ({
					data: [
						session,
						{
							...session,
							id: "cs_0199a0a0-0000-7000-8000-000000000003",
							line_items: [session.line_items[0]],
						},
					],
					has_more: true,
				}),
				findCustomersByIds: async () => [],
			},
		} as unknown as DomainContext;
		const page = await readCheckoutSessions(ctx, { limit: 2 }, NOW);
		expect(priceReads).toEqual([[PRICE_A.slice(6), PRICE_B.slice(6)]]);
		expect(page.data.map((row) => [row.amount, row.itemCount])).toEqual([
			[7_000, 2],
			[3_000, 1],
		]);
		expect(page.hasMore).toBe(true);
	});
});
```

- [ ] **C4 Writes.** Changes in `write.ts`:
  - `DomainWriteCallable`'s context gains `headers?: Record<string, string>`. better-call's `UserInputContext` takes `headers?: HeadersInit`, so the real `$api` still fits, and `launch.ts:128` is unchanged.
  - Add `checkout: { sessions: { create: DomainWriteCallable; expire: DomainWriteCallable } }` to `DomainWriteCallables`, plus `CheckoutSessionSummaryOf`.
  - `requireCheckoutSessionId` copies `requireSubscriptionId` L1113-1120. `checkoutCall` copies `subscriptionCall` L1126-1142 but uses `toCheckoutSessionDomainError`.
  - `createCheckoutSession(api, input, summaryOf)` parses with `invalidInput`, then calls `api.checkout.sessions.create({ body: { mode: "PAYMENT", customer_id, line_items: [{ price_id, quantity }], success_url, cancel_url, ...(linkBaseUrl === undefined ? {} : { checkout: { base_url: linkBaseUrl } }) }, headers: { "idempotency-key": idempotencyKey } })`. It then answers `summaryOf(answer.id)`.
  - `expireCheckoutSession(api, id, summaryOf)` calls `requireCheckoutSessionId`, then `api.checkout.sessions.expire({ params: { id } })`, then `summaryOf(answer.id)`.
  - The read after the write has no fallback. A failed read reaches the caller, and a retry is safe: create replays the same key and gets the same session (`checkout-sessions/index.ts:473-477`), and expire answers `checkout_session_not_open`.
  - `index.ts` adds `checkoutSessionSummaryOf = (id) => run((ctx) => readCheckoutSessionSummary(ctx, id, now()))` and the two lane methods.
  - Update the 11 fake literals listed under Files.

  Test: `domain-writes-checkout.test.ts`, pure half. Build `checkoutApi` from `subscriptionApi` (`domain-writes-subscriptions.test.ts:87-160`): its `Step` is `"checkout.sessions.create" | "checkout.sessions.expire" | "summary"`, `subscriptions.*` are `refuse`, `checkout.sessions.*` are `record(...)`, and `summaryOf` answers a fixed `CheckoutSessionSummary`. The cases:

```ts
it("creates a payment session with the key as a header and no link config without a base", async () => {
	const { api, summaryOf, sent, calls } = checkoutApi({
		"checkout.sessions.create": async () => ({ id: SESSION_ID }),
	});
	expect(await createCheckoutSession(api, BODY, summaryOf)).toEqual(summary);
	expect(sent()).toEqual({
		body: {
			mode: "PAYMENT",
			customer_id: CUSTOMER_ID,
			line_items: [{ price_id: PRICE_ID, quantity: 2 }],
			success_url: "/checkout/success",
			cancel_url: "/checkout/cancel",
		},
		headers: { "idempotency-key": "studio-7f3a" },
	});
	expect(calls.map((call) => [call.op, call.context?.params?.id])).toEqual([
		["checkout.sessions.create", undefined],
		["summary", SESSION_ID],
	]);
});
it("sends the link base as checkout.base_url only when one is given", async () => {
	const { api, summaryOf, sent } = checkoutApi({
		"checkout.sessions.create": async () => ({ id: SESSION_ID }),
	});
	await createCheckoutSession(
		api,
		{ ...BODY, linkBaseUrl: "https://pay.example.co.ke" },
		summaryOf,
	);
	expect(sent()?.body).toMatchObject({
		checkout: { base_url: "https://pay.example.co.ke" },
	});
});
it("expires by the path id alone", async () => {
	const { api, summaryOf, sent, ops } = checkoutApi({
		"checkout.sessions.expire": async () => ({ id: SESSION_ID }),
	});
	await expireCheckoutSession(api, SESSION_ID, summaryOf);
	expect(sent()).toEqual({ params: { id: SESSION_ID } });
	expect(ops()).toEqual(["checkout.sessions.expire", "summary"]);
});
it("refuses a bad body and a malformed id before any callable", async () => {
	const { api, summaryOf, calls } = checkoutApi({});
	expect(
		(
			await rejection(
				createCheckoutSession(api, { ...BODY, lineItems: [] }, summaryOf),
			)
		).code,
	).toBe("invalid_input");
	expect(
		(await rejection(expireCheckoutSession(api, "cs_nope", summaryOf))).code,
	).toBe("unknown_checkout_session");
	expect(calls).toEqual([]);
});
```

Commit as `feat(studio): create and expire checkout sessions through the sdk`, with the body: "Create sends the form's idempotency key as a header, so a double submit makes one session, and always asks for payment mode, the only mode whose sessions can complete."

- [ ] **C5 Routes.** Add the paths `CHECKOUT_SESSIONS_PATH = ${DOMAIN_LANE_BASE}/checkout-sessions` and `CHECKOUT_SESSION_DETAIL_PATH`. Add four routes after L1388:
  - list: `listing(decodeCheckoutSessionListQuery, …)`
  - get: `byId(…, "checkout session", …)`
  - create: `answer(() => lane.createCheckoutSession(body), 201)`, with the comment from L1237-1238
  - expire: `byId(…, (id) => lane.expireCheckoutSession(id), "expire")`, body `{}`

  Test: `domain-routes-checkout.test.ts`. Copy `domain-routes-subscriptions.test.ts` in full and change only the following. `SESSION_ID = "cs_00000000-0000-4000-8000-000000007500"`, `PRICE_ID = "price_00000000-0000-4000-8000-000000007502"`, and `CREATE = { customerId: CUSTOMER_ID, lineItems: [{ priceId: PRICE_ID, quantity: 1 }], successPath: "/checkout/success", cancelPath: "/checkout/cancel", idempotencyKey: "studio-1" }`. `recordingLane` records the four checkout methods. The refusing tree adds `checkout: { sessions: { create: reject("checkout.sessions.create"), expire: reject("checkout.sessions.expire") } }`, and its subscription callables become `unexpected`. The expected status is taken from each case. The cases:
  - resolve:
    - `GET /checkout-sessions` → `checkout_sessions.list`, 200, `[{ limit: 25 }]`
    - `GET /checkout-sessions/${SESSION_ID}` → `get`, 200
    - `POST /checkout-sessions` with `CREATE` → `create`, **201**, `[CREATE]`
    - `POST …/${SESSION_ID}/expire` with `{}` → `expire`, 200, `[SESSION_ID]`
  - 405: `DELETE /checkout-sessions` → `["GET", "POST"]`; `PUT` on detail → `["GET"]`; `GET …/expire` → `["POST"]`. There is no `…/complete` route: `POST` on it is `unknown_route`.
  - list query: `limit=50&status=EXPIRED&customer=${CUSTOMER_ID}&ending_before=${SESSION_ID}` passes through as `{ limit: 50, status: "EXPIRED", customer: CUSTOMER_ID, endingBefore: SESSION_ID }`. `status=PAID`, `customer=nope` and both cursors each answer 400 `invalid_query`, and the lane is called once.
  - refusals:
    - `[409, IDEMPOTENCY_IN_PROGRESS]` on create → `[409, checkout_create_in_progress]`
    - `[400, PRICE_NOT_ACTIVE]` on create → `[400, invalid_input]`
    - `[404, CUSTOMER_NOT_FOUND]` on create → `[400, invalid_input]`
    - `[400, SESSION_NOT_OPEN]` on expire → `[409, checkout_session_not_open]`
    - `[404, CHECKOUT_SESSION_NOT_FOUND]` on expire → `[404, unknown_checkout_session]`

    Each case keeps the api's sentence.

  - `{ ...CREATE, lineItems: [] }` and an `undefined` body → 400 `invalid_input`; `/checkout-sessions/cs_nope/expire` → 404 `unknown_checkout_session`. `writes` stays `[]`.
  - read-only: `POST /checkout-sessions` and `…/expire` → 403 `read_only`, journaled as `[["checkout_sessions.create", 403], ["checkout_sessions.expire", 403]]`, with no lane calls.

  Commit as `feat(studio): route checkout sessions on the domain lane`.

- [ ] **C6 Docker writes** (after merging A and B). Add a Docker half to `domain-writes-checkout.test.ts`. Copy the harness from `domain-writes-subscriptions.test.ts:662-821`: `createTestDatabase`, `createTestRedis`, `createSenly`, and Ada made through `kit.internalAdapter.createCustomer`. Build `$api` products "Setup" and "Growth". Create a `ONE_TIME` price at 1_500, and a `RECURRING` MONTH price, through `senly.$api.prices.create`. The cases:
  1. `createCheckoutSession(senly.$api, { …, quantity: 2, linkBaseUrl: "https://pay.example.co.ke", idempotencyKey: "k1" }, summaryOf)`:
     - The result matches `{ mode: "PAYMENT", status: "OPEN", amount: 3_000, itemCount: 1, customerName: "Ada Lovelace", pastExpiry: false }`, and `linkUrl` starts with `https://pay.example.co.ke/`.
     - The same call again answers the same `id`, and `select count(*) from checkout_sessions where customer_id = $1` is 1.
  2. `readCheckoutSessionDetail(ctx, id, new Date())` answers `lineItems` `[{ productName: "Setup", unitAmount: 1_500, quantity: 2, amount: 3_000 }]`, a timeline of `["checkout_session.created"]`, and `paymentIntent: null`.
  3. `expireCheckoutSession` answers `status: "EXPIRED"`. The row's `status` is `EXPIRED`, and `events` for the row id are `["checkout_session.created", "checkout_session.expired"]`. A second expire rejects with `checkout_session_not_open`.
  4. Create on the recurring price with a new key rejects with `invalid_input`, and the row count is unchanged. This relies on A's enum fix.

  Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-writes-checkout.test.ts\n' | newgrp docker` and expect 0 skipped. Commit as `test(studio): run checkout session writes against a real instance`.

- [ ] **C7 Live smoke** (after merging A and B). Setup:
  - Run `cd apps/studio-fixture && bun run up && bun run seed`.
  - Start `bun packages/studio/src/cli.ts ./apps/studio-fixture/src/senly.ts --no-open --port 4990` from the repo root. Take `T` from the printed `Hosted UI pairing: …#token=<T>&port=4990`.
  - `Q='docker exec senly-studio-fixture-pg psql -U postgres -d senly_studio -Atc'`.
  - `B=http://127.0.0.1:4990/api/studio/domain`.
  - `H="-H x-studio-token:$T -H content-type:application/json"`.

  Steps, each with its expected result:
  1. `curl -s $H "$B/checkout-sessions?status=OPEN" | jq '[.data[].pastExpiry]'` shows `true` for at least one row.
  2. Pick `CUS` with `$Q "select id from customers where not deleted order by id limit 1"` and `PRICE` with `$Q "select id from prices where type='ONE_TIME' and active and archived_at is null limit 1"`. POST `/checkout-sessions` with `{"customerId":"cus_$CUS","lineItems":[{"priceId":"price_$PRICE","quantity":2}],"successPath":"/checkout/success","cancelPath":"/checkout/cancel","linkBaseUrl":"https://pay.example.co.ke","idempotencyKey":"smoke-1"}`. It answers 201. POST it again: the same `id`.
  3. `$Q "select status, mode, checkout_url is not null from checkout_sessions where id='<uuid>'"` prints `OPEN|PAYMENT|t`, and `select count(*) … where id=` prints `1`.
  4. POST `/checkout-sessions/cs_<uuid>/expire` with `{}`. It answers 200 with `"status":"EXPIRED"`. `$Q` shows `EXPIRED`, and `select type from events where object_id='<uuid>' order by created_at` ends with `checkout_session.expired`.
  5. Expire it again: 409 `checkout_session_not_open`. Pick a `COMPLETE` session with `$Q "select id from checkout_sessions where status='COMPLETE' limit 1"`, expire it: 409 as well. GET its detail: `.paymentIntent.status` is `SUCCEEDED`.
  6. Create on `$Q "select id from prices where type='RECURRING' and active limit 1"`: 400 `invalid_input`.

  Finish with `bun run seed`. Nothing to commit.

- [ ] **C8 Docs.** Fill in the spec's "As built → C" and the parent spec's roadmap note. Commit as `docs(studio): record the checkout session lane as built`.

Verify:

- `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests\n' | newgrp docker` passes with 0 skipped.
- `cd packages/studio && bun run check-types` passes.
- `bunx oxlint packages/studio` passes.
- `bunx oxfmt` passes on the touched files.

---

## PR D — Pages, links, nav

Branch `feat/studio-checkout-pages`, worktree `../senly-wt/pages`, based on C's contract commit (it already adds the three `LANE_COPY` entries in `ui/src/lib/domain-errors.ts`). Paths below are under `packages/studio/`.

**Files:**

- Create: `ui/src/routes/checkout-sessions/{search.ts,write-form.ts,list.tsx,detail.tsx,write.tsx}`
- Modify: `ui/src/lib/domain-client.ts` (type after :339, impl after :774), `ui/src/lib/queries.ts` (keys after :268, hooks after :1073), `ui/src/lib/domain-errors.ts` (after :185), `ui/src/routes/customers/errors.tsx:115-124` (back-link case), `ui/src/router.tsx` (imports :33-35, routes after :209, tree :323-326), `ui/src/shell/nav.ts:155`, `ui/src/routes/customers/detail.tsx:434-437` (meta-row link), `ui/src/components/catalog-pickers.tsx:810-840,914-925,1012-1016` (`priceType` filter), `ui/src/routes/invoices/write-form.ts:30,44` and `ui/src/routes/invoices/write.tsx:94,105` (export `QUANTITY`, `positiveWhole`, `focusFirstInvalid`, `NumberField`), `ui/src/routes/customers/copy.tsx:14` (export `writeClipboard`), `../ui/src/components/toast.tsx:36-39` + `toast.css` (render `Toast.Action`)
- Test: `ui/tests/checkout-sessions-search.test.ts`, `ui/tests/checkout-write-form.test.ts`, `ui/tests/checkout-sessions-page.test.ts`, a checkout block in `ui/tests/router-phase3.test.ts` after :136

**Interfaces** (the contract names come from C: `checkoutSessionIdSchema`, `checkoutSessionStatusSchema`, `CheckoutSessionListQuery`, `CheckoutSessionCreateInput`, `encodeCheckoutSessionListQuery`, `checkoutSessionListSchema`, `checkoutSessionDetailSchema`, `checkoutSessionSummarySchema`):

```ts
// search.ts
export const PAGE_SIZES: readonly [25, 50, 100];
export const checkoutSessionsSearchSchema; export type CheckoutSessionsSearch;
export const initialCheckoutSessionsSearch: CheckoutSessionsSearch; // { limit: 25 }
export const checkoutSessionQueryFromSearch: (s: CheckoutSessionsSearch) => CheckoutSessionListQuery;
// write-form.ts
export type CheckoutLineValues = { id: string; priceId: string | null; quantity: string };
export type CheckoutFormValues = { customerId: string | null; lines: CheckoutLineValues[]; successPath: string; cancelPath: string; linkBaseUrl: string };
export type CheckoutFormErrors = { customer?: string; lines?: { price?: string; quantity?: string }[]; successPath?: string; cancelPath?: string; linkBaseUrl?: string };
export const validateCheckoutCreate: (v: CheckoutFormValues, idempotencyKey: string) =>
  { state: "invalid"; errors: CheckoutFormErrors } | { state: "ready"; input: CheckoutSessionCreateInput };
export const emptyCheckoutForm, withLineAdded, withLineRemoved, checkoutCreateDirty;
// domain-errors.ts
export const isStaleCheckoutSessionWrite: (error: Error) => boolean; // checkout_session_not_open only
// catalog-pickers.tsx
LinePricePicker props gain `priceType?: PriceType` (omitted = every type, the invoice sheet's behaviour)
```

- [ ] **D1 Search schema.** Write `ui/tests/checkout-sessions-search.test.ts`, a copy of `subscriptions-search.test.ts` with `ID = "cs_40090000-0000-4000-8000-000000000001"`, `OLDER = "cs_40090000-0000-4000-8000-000000000002"`, statuses `EXPIRED` (kept) and `PAID` (healed), `checkoutSessionListQuerySchema` in the third case, and this case added:

  ```ts
  it("heals a cursor that is not a checkout session id", () => {
  	expect(
  		checkoutSessionsSearchSchema.parse({
  			starting_after: "sub_40050000-0000-4000-8000-000000000001",
  		}),
  	).toEqual(initialCheckoutSessionsSearch);
  });
  ```

  Run `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/checkout-sessions-search.test.ts`: FAIL, module not found. Create `search.ts`: `subscriptions/search.ts:1-70` with `subscriptionIdSchema` → `checkoutSessionIdSchema`, `subscriptionStatusSchema` → `checkoutSessionStatusSchema`, `SubscriptionListQuery` → `CheckoutSessionListQuery`, and the names from Interfaces. The `.catch(...)` on every field, the `isPageSize` refine and the both-cursors `.transform` stay as they are. Run again: PASS.

- [ ] **D2 Create-form parser.** Export `QUANTITY` (`invoices/write-form.ts:30`) and `positiveWhole` (:44). Write `ui/tests/checkout-write-form.test.ts`:

  ```ts
  const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
  const PRICE = "price_40030000-0005-4000-8000-0000002dc6c5";
  const filled = (
  	patch: Partial<CheckoutFormValues> = {},
  ): CheckoutFormValues => ({
  	...emptyCheckoutForm(),
  	customerId: CUSTOMER,
  	lines: [{ id: "0", priceId: PRICE, quantity: " 2 " }],
  	...patch,
  });
  it("sends trimmed paths and no link base when the box is empty", () => {
  	expect(
  		validateCheckoutCreate(filled({ successPath: " /paid " }), "key-1"),
  	).toEqual({
  		state: "ready",
  		input: {
  			customerId: CUSTOMER,
  			lineItems: [{ priceId: PRICE, quantity: 2 }],
  			successPath: "/paid",
  			cancelPath: "/checkout/cancel",
  			idempotencyKey: "key-1",
  		},
  	});
  });
  it("sends an http(s) link base", () => {
  	const verdict = validateCheckoutCreate(
  		filled({ linkBaseUrl: "https://shop.example.com" }),
  		"k",
  	);
  	expect(verdict).toMatchObject({
  		state: "ready",
  		input: { linkBaseUrl: "https://shop.example.com" },
  	});
  });
  it("names every box the lane would refuse", () => {
  	expect(
  		validateCheckoutCreate(
  			{
  				customerId: null,
  				successPath: "//evil.example",
  				cancelPath: "checkout",
  				linkBaseUrl: "ftp://shop.example.com",
  				lines: [
  					{ id: "0", priceId: PRICE, quantity: "1" },
  					{ id: "1", priceId: null, quantity: "1.5" },
  				],
  			},
  			"k",
  		),
  	).toEqual({
  		state: "invalid",
  		errors: {
  			customer: "Choose a customer",
  			lines: [
  				{},
  				{
  					price: "Choose a price",
  					quantity: "Enter a whole quantity, 1 or more",
  				},
  			],
  			successPath: PATH_ERROR,
  			cancelPath: PATH_ERROR,
  			linkBaseUrl:
  				"Enter a full http or https address, like https://shop.example.com",
  		},
  	});
  });
  it("keeps one line and gives an added line an id no other row holds", () => {
  	const one = emptyCheckoutForm();
  	expect(withLineRemoved(one, "0")).toBe(one);
  	const two = withLineAdded(withLineAdded(one));
  	expect(new Set(withLineRemoved(two, "1").lines.map((l) => l.id)).size).toBe(
  		2,
  	);
  	expect(withLineAdded(withLineRemoved(two, "1")).lines.at(-1)?.id).toBe("3");
  });
  it("counts a picked price as work to discard, not a line id", () => {
  	expect(checkoutCreateDirty(emptyCheckoutForm())).toBe(false);
  	expect(
  		checkoutCreateDirty({
  			...emptyCheckoutForm(),
  			lines: [{ id: "7", priceId: null, quantity: "1" }],
  		}),
  	).toBe(false);
  	expect(checkoutCreateDirty(filled({ customerId: null }))).toBe(true);
  });
  ```

  (`PATH_ERROR = "Enter a path that starts with a single /, like /checkout/success"`.) Run: FAIL. Implement `write-form.ts` on the `validateInvoiceCreate` shape (`invoices/write-form.ts:103-123`):

  ```ts
  const SITE_PATH = /^\/(?!\/)/u; // the lane's rule: `//host` would send the buyer off-site
  const isHttpUrl = (text: string): boolean => {
  	try {
  		const { protocol } = new URL(text);
  		return protocol === "http:" || protocol === "https:";
  	} catch {
  		return false;
  	}
  };
  export const emptyCheckoutForm = (): CheckoutFormValues => ({
  	customerId: null,
  	lines: [{ id: "0", priceId: null, quantity: "1" }],
  	successPath: "/checkout/success",
  	cancelPath: "/checkout/cancel",
  	linkBaseUrl: "",
  });
  export const validateCheckoutCreate = (
  	values: CheckoutFormValues,
  	idempotencyKey: string,
  ): CheckoutCreateVerdict => {
  	const errors: CheckoutFormErrors = {};
  	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
  	const lineItems: CheckoutSessionCreateInput["lineItems"] = [];
  	const lineErrors = values.lines.map((line) => {
  		const quantity = positiveWhole(line.quantity);
  		const error: { price?: string; quantity?: string } = {};
  		if (line.priceId === null) error.price = PRICE_REQUIRED;
  		if (quantity === null) error.quantity = QUANTITY;
  		if (line.priceId !== null && quantity !== null)
  			lineItems.push({ priceId: line.priceId, quantity });
  		return error;
  	});
  	if (lineItems.length !== values.lines.length) errors.lines = lineErrors;
  	const successPath = values.successPath.trim(),
  		cancelPath = values.cancelPath.trim(),
  		linkBaseUrl = values.linkBaseUrl.trim();
  	if (!SITE_PATH.test(successPath)) errors.successPath = PATH;
  	if (!SITE_PATH.test(cancelPath)) errors.cancelPath = PATH;
  	if (linkBaseUrl !== "" && !isHttpUrl(linkBaseUrl))
  		errors.linkBaseUrl = BASE_URL;
  	if (values.customerId === null || Object.keys(errors).length > 0)
  		return { state: "invalid", errors };
  	const input: CheckoutSessionCreateInput = {
  		customerId: values.customerId,
  		lineItems,
  		successPath,
  		cancelPath,
  		idempotencyKey,
  	};
  	if (linkBaseUrl !== "") input.linkBaseUrl = linkBaseUrl;
  	return { state: "ready", input };
  };
  ```

  `withLineAdded` appends `{ id: nextLineId(lines), priceId: null, quantity: "1" }` (`nextLineId` is `customers/write-form.ts:46-53`'s `nextRowId` over line ids); `withLineRemoved` returns `values` unchanged when one line is left. `checkoutCreateDirty` compares a JSON trace (customerId, `[priceId, quantity.trim()]` per line, three trimmed boxes) with the empty form's trace, as `invoiceTrace` does (`invoices/write-form.ts:87-100`). Run: PASS.

- [ ] **D3 Client, queries, stale rule.** Write `ui/tests/checkout-sessions-page.test.ts` with `subscriptions-page.test.ts:10-74`'s harness (`stubFetch`, `onlyCall`, `answer`). Cases: `listCheckoutSessions({ limit: 50, status: "OPEN", customer: CUSTOMER })` hits `/api/studio/domain/checkout-sessions?limit=50&status=OPEN&customer=…`; `createCheckoutSession(input)` POSTs to `${BASE}/checkout-sessions` with the body equal to `input`, `idempotencyKey` included; `expireCheckoutSession(ID)` POSTs `{}` to `${BASE}/checkout-sessions/${ID}/expire`; `isStaleCheckoutSessionWrite` is true for `checkout_session_not_open` and false for `checkout_create_in_progress`, `invalid_input`, `unknown_checkout_session` and a `ConnectorError` (as :180-208). Run: FAIL. Add the four methods (the Interfaces signatures from the shared contract, plus `signal?`) with `checkoutSessionPath` beside `subscriptionPath` (:445), and `expireCheckoutSession` body `{}` as `keepSubscription` (:751-760). Add keys `checkoutSessions(clientId, query)` / `checkoutSession(clientId, id)` after :268; hooks `useCheckoutSessionList`, `useCheckoutSession` (copy :1008-1029), `useCreateCheckoutSession(client)` and `useExpireCheckoutSession(client, id)` through `useDomainWrite(client, isStaleCheckoutSessionWrite, …)` (:891). Add `STALE_CHECKOUT_SESSION_CODES = { checkout_session_not_open: true }` and the predicate after :185. Run: PASS. Commit: `feat(studio): read, create and expire checkout sessions from the domain client` — body: "The checkout pages call the lane's list, detail, create and expire routes. An expire refused because the session left OPEN drops the domain cache, so the detail reloads with its current status."

- [ ] **D4 Price filter and toast action.** In `catalog-pickers.tsx`, `LinePricePicker` gains `priceType?: PriceType` and passes it to `LinePriceChoices`, whose `usePriceList` query (:824-828) adds `type: priceType` (the lane already filters on it, `contract.ts:1381`). The empty sentence (:837) becomes `` `${product.name} has no active ${priceType === "ONE_TIME" ? "one-time " : ""}price with a single unit amount.` `` The only caller, `invoices/write.tsx:646`, omits the prop. In `packages/ui/src/components/toast.tsx`, add `<ToastPrimitive.Action className="senly-toast__action" render={<Button variant="outline" size="xs" />} />` after the description; Base UI renders nothing when a toast has no `actionProps`. `toast.css` places it: `:where(.senly-toast__action) { align-self: flex-start; margin-top: 0.375rem; }`. Export `writeClipboard` from `customers/copy.tsx:14`. Commit: `feat(ui): let a toast carry one action button` — body: "A created checkout session hands back its shareable link, and the toast is where the reader copies it."

- [ ] **D5 List page** `list.tsx`. Copy `subscriptions/list.tsx:40-374` with route `/checkout-sessions/`, `resource: "checkout_sessions"`, `HEADERS = ["Customer", "Amount", "Status", "Created", "Expires"]`, status items `{ all: "All statuses", OPEN: "Open", COMPLETE: "Complete", EXPIRED: "Expired" }` (`CHECKOUT_SESSION_STATUS_LABELS`, exported from `detail.tsx` with `CheckoutSessionStatusBadge`, shaped like `subscriptions/detail.tsx:62-74`), and aria-label "Checkout sessions per page". Amount cell: `<Link className="domain-rows__link domain-cell__lead">` to `/checkout-sessions/$id` with `formatSessionAmount(session)` over a muted `` `${itemCount} ${itemCount === 1 ? "item" : "items"}` ``. Right-align it with `domain-cell--amount`. Status cell: badge, then muted "Past expiry" when `pastExpiry`, then `<Badge variant="outline">Subscription</Badge>` when `mode === "SUBSCRIPTION"`. The "New session" button and its read-only `aria-label` copy `invoices/list.tsx:257-272`. Pass `create: handshake.readOnly ? undefined : { label: "Create checkout session", run: () => setCreating(true) }` and no `search` to `useListHotkeys`, so there is no `/` key. Render `<CheckoutSessionCreateSheet open={creating} onOpenChange={setCreating} />` last. Empty titles: "No checkout sessions yet", `` `No ${status} checkout sessions` ``, "This customer has no checkout sessions", `` `This customer has no ${status} checkout sessions` ``. Bodies: "Clear the filters to see every checkout session." / "Checkout sessions appear here as soon as your app, the API or Studio creates them."

  `currency` is nullable: it is null only for a session with no line items, and then `amount` is 0. `detail.tsx` exports `formatSessionAmount = (s: { amount: number; currency: string | null }): string => s.currency === null ? "—" : formatMoney(s.amount, s.currency)`, and every session amount in the list and the detail goes through it. `itemCount` counts line rows, not summed quantities. Line-item amounts use `formatMoney(unitAmount|amount, currency)` directly, since a line's `currency` is never null.

- [ ] **D6 Detail and Expire** `detail.tsx` + `write.tsx`. Page frame from `subscriptions/detail.tsx:369-549`: `useBackToList`, the "Checkout sessions" back link, the skeleton, and `<h1 ref={heading} className="domain-detail__title domain-detail__title--id" translate="no" tabIndex={-1}>{session.id}</h1>`, with `IdChip label="Copy session id"`. Session card (its `Field`/`StampField` from :120-146): Status, Mode ("Payment"/"Subscription"), Customer (link, `customerName ?? shortId`), Amount, Created, Expires (+ "Past expiry" note), Completed (only when set), Success path, Cancel path (mono), and Checkout link: `linkUrl` with a Copy button (`useCopy` + `CopyIcon`, as `customers/detail.tsx:168`, aria-label "Copy checkout link"), or "No shareable link". Line items card: a table of Product (link `/products/$id`), Unit price, Quantity, Amount, with amounts right-aligned. Payment intent card, only when `paymentIntent !== null`: title "Payment intent", a link to `/payment-intents/$id` and a `PAYMENT_INTENT_STATUS_LABELS` badge. Nothing on the page says "Paid"; the intent's own badge carries `SUCCEEDED`. Then `<TimelineCard events={timeline} record="checkout session" />`. Expire: on `OPEN` only, an outline button in the Session card head (`subscriptions/detail.tsx:491-521`, with its `writeLabel` read-only label), and one palette action with no `hotkey`:

  ```ts
  const actions = useMemo<StudioAction[]>(
  	() =>
  		status !== "OPEN"
  			? []
  			: [
  					{
  						id: "checkout_session.expire",
  						label: "Expire session…",
  						group: "This page",
  						keywords: ["cancel", "close", "invalidate"],
  						run: () => setExpiring(true),
  					},
  				],
  	[status],
  );
  useRegisterActions(actions);
  ```

  (`status` comes from `loaded`, which is undefined when read-only, as :383-385.) `CheckoutSessionExpireDialog` in `write.tsx` is `InvoiceFinalActionDialog` (`invoices/write.tsx:749-825`) with `useExpireCheckoutSession`, `isStaleCheckoutSessionWrite`, title "Expire this session?", description "Its checkout link stops working. This can't be undone.", buttons "Cancel" and destructive "Expire session", and toast `{ title: "Checkout session expired", description: session.id }`. `finalFocus` goes to `landing` after a success or a stale error. Add `case "unknown_checkout_session":` "Back to checkout sessions" to `customers/errors.tsx` after :124.

- [ ] **D7 Create sheet** `CheckoutSessionCreateSheet` in `write.tsx`, built on `InvoiceCreateSheet` (`invoices/write.tsx:235-355`, `DiscardGuard`, `SubmitButton`; export `focusFirstInvalid` :94 and `NumberField` :105). Title "New checkout session", description "Creates a one-time payment session for a customer." Fields: Customer (`CustomerSelect`); a "Line items" fieldset with one row per line: `LinePricePicker name={`price-${i}`} priceType="ONE_TIME"`, `NumberField name={`quantity-${i}`} label="Quantity" inputMode="numeric"`, and a ghost icon button `aria-label={`Remove line item ${i + 1}`}` disabled on the last row. Below them, "Add line item". Then Success path, Cancel path, and "Checkout link base URL (optional)" with hint "Leave empty for no shareable link." (`spellCheck={false}` on all three). The submit button is "Create session". The key rule:

  ```ts
  // Same form, same key: a double submit replays one create. Any edit mints a new key, so the
  // SDK never compares an edited body with the previous attempt's request hash.
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
  	crypto.randomUUID(),
  );
  useEffect(() => {
  	if (open) setIdempotencyKey(crypto.randomUUID());
  }, [open]);
  const change = (
  	next: (current: CheckoutFormValues) => CheckoutFormValues,
  ): void => {
  	setValues(next);
  	setIdempotencyKey(crypto.randomUUID());
  };
  ```

  (`crypto.randomUUID` as `database/console/index.tsx:230`.) On invalid, focus order is `["customer", ...lines.flatMap((_, i) => [`price-${i}`, `quantity-${i}`]), "successPath", "cancelPath", "linkBaseUrl"]` over the errors flattened to those names. On success: reset, close, navigate to `/checkout-sessions/$id`, and `toast({ title: "Checkout session created", description: session.id, actionProps: session.linkUrl === null ? undefined : { children: "Copy link", onClick: () => void writeClipboard(session.linkUrl) } })`. Commit (D5–D7): `feat(studio): checkout session list, detail, expire and create pages` — body: "Studio creates only payment-mode sessions: a subscription session never creates a subscription today. Expire has a button and a palette entry but no key, because it cannot be undone."
  Read `const { linkUrl } = session;` before the `toast` call and test `linkUrl === null` on that const. TypeScript does not keep a narrowing of `session.linkUrl` inside the `onClick` closure.

- [ ] **D8 Links, nav, router.** Add to `router-phase3.test.ts`:

  ```ts
  describe("phase 5 checkout wiring", () => {
  	it("makes the Checkout item a live link on G then O", () => {
  		const checkout = itemById("checkout");
  		expect([checkout.to, checkout.goKey, checkout.phase]).toEqual([
  			"/checkout-sessions",
  			"O",
  			undefined,
  		]);
  		expect(routableNavItems()).toContain(checkout);
  	});
  	it("lights the Checkout row while a session is open", () => {
  		expect(activeNavTo("/checkout-sessions/cs_40090000")).toBe(
  			"/checkout-sessions",
  		);
  	});
  });
  ```

  Run: FAIL. `nav.ts:155` becomes `{ id: "checkout", label: "Checkout", icon: CartIcon, to: "/checkout-sessions", goKey: "O" }`. `router.tsx` gets `checkoutSessionsRoute` / `checkoutSessionsListRoute` (`validateSearch: checkoutSessionsSearchSchema.parse`) / `checkoutSessionDetailRoute`, copied from :192-209, and joins the tree after `subscriptionsRoute`. `customers/detail.tsx`: after the stamp at :434-437, add `<Link to="/checkout-sessions" search={{ ...initialCheckoutSessionsSearch, customer: customer.id }} className="domain-field__link">Checkout sessions</Link>`. It goes in the meta row because the head already holds three actions. Run: PASS. Commit: `feat(studio): link checkout sessions from the nav and the customer page`.

- [ ] **D9 Browser pass** (drive the running app, no new suite). `cd apps/studio-fixture && printf 'bun run up && bun run seed\n' | newgrp docker`, then `bun packages/studio/src/cli.ts ./apps/studio-fixture/src/senly.ts --dev-ui --no-open` from the root with `bun run dev:ui` in `packages/studio`. Use `browser` in Eval and record:
  - **Numbers:** `scrollWidth <= innerWidth` at 360/768/1024/1440; the list toolbar and pager controls centred within 1px; badge contrast in light and dark, measured.
  - **List:** status and customer filters in the URL; `?status=PAID&limit=7` heals to the defaults; 25/50/100 page sizes; J/K/Enter/N; `/` does nothing.
  - **Detail:** verbatim copy, both "Past expiry" states and the "Subscription" badge; the ⌘K list shows "Expire session…" only on `OPEN`, and no key opens it.
  - **Expire:** confirm on an OPEN session, then `printf "docker exec senly-studio-fixture-pg psql -U postgres -d senly_studio -c \"select status from checkout_sessions where id = '<uuid>'\"\n" | newgrp docker` reads `EXPIRED`. Expire from a second tab on the same session: the detail reloads and the heading has focus.
  - **Create:** the price picker lists no recurring price. A double click on "Create session" leaves one new row (`select count(*) … where created_at > now() - interval '1 minute'`). With a base URL, the row has `checkout_url` set and "Copy link" puts it on the clipboard; without one, the toast has no action.
  - **Links:** the customer page's "Checkout sessions" link lands on a list filtered to that customer. Run `bun run seed` afterwards.

- [ ] **D10** Fill the spec's "As built → D" and the parent spec's roadmap note; commit `docs(studio): record what the checkout pages shipped`.

Verify: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests`, `bun run check-types`, `bunx oxlint packages/studio packages/ui`.
