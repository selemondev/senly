# Studio Usage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Usage pages in Studio — meters list and detail with per-customer usage, a usage-events list, and create/rename/retire meter plus record-test-event writes — backed by two SDK fixes and fixture usage data.

**Architecture:** Four PRs on the checkout pattern: SDK fixes in `packages/senly` (A), fixture rows in `apps/studio-fixture` (B), the domain lane in `packages/studio/src/lanes/domain` (C), and the pages in `packages/studio/ui` (D).

**Tech Stack:** Bun, TypeScript, zod 4, vitest, better-call 1.3.7, TanStack Router/Query, Base UI, Postgres and Redis through the Docker harness.

**Spec:** `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`

## Global Constraints

- Studio writes go through `senly.$api.meters.*` and `senly.$api.meterEvents.*`; reads go through `ctx.internalAdapter` (or `ctx.adapter.findMany` where no finder exists).
- Only a meter's `name` and `active` are editable from Studio; the update body is strict.
- The UI mints the usage event idempotency key when the sheet opens and on every form change.
- Usage events only target customers with an `external_id`; the lane refuses others with `customer_has_no_external_id` before calling the SDK.
- The versioned validation middleware hands handlers raw input (known gap, separate PR): the lane sends `timestamp` as a `Date`, `properties`, and `limit` explicitly, and `$api.meters.usage` gets `period_start`/`period_end` as `Date`s.
- Every table cell holds exactly one value; numeric columns are right-aligned with `domain-cell--amount`.
- Retire/Reactivate have a button and a ⌘K entry, never a single key; Rename is `E`.
- Docker-gated suites skip without Docker, and a skip is not a pass: run them through `printf '<cmd>\n' | newgrp docker`.
- Start Studio with `bun packages/studio/src/cli.ts ./apps/studio-fixture/src/senly.ts [--port N] [--no-open] [--dev-ui]` from the repo root; `bunx senly-studio` is not published.
- File tools resolve relative paths against the main checkout: implementers use ABSOLUTE paths under their worktree.
- Lint and format before each commit (`bunx oxlint <paths>`, `bunx oxfmt <files>`). Commit messages: conventional, imperative, body says why, body lines ≤100 chars, no mention of plans, specs, tasks or reviews.
- Code comments: only the why of non-obvious choices.

## Branches and worktrees

| PR  | Branch                    | Worktree              | Base                                                          |
| --- | ------------------------- | --------------------- | ------------------------------------------------------------- |
| A   | `fix/sdk-usage-errors`    | `../senly-wt/sdk`     | the plan commit on `feat/studio-usage`                        |
| B   | `chore/fixture-usage`     | `../senly-wt/fixture` | same                                                          |
| C   | `feat/studio-usage-lane`  | `../senly-wt/lane`    | same; merges A and B before C6 (Docker writes) and C7 (smoke) |
| D   | `feat/studio-usage-pages` | `../senly-wt/pages`   | C1's contract commit                                          |

Waves: A, B and C1 in parallel → C2–C5 and D1–D10 in parallel after C1 → C6–C8 after A and B → D11–D12 after C merges into D. Every PR targets `dev` and merges in order A, B, C, D.

---

## PR A — SDK fixes

Branch `fix/sdk-usage-errors`, worktree `../senly-wt/sdk`, base: the docs commit on `feat/studio-usage`. Paths below are under `packages/senly/`.

**Files:**

- Modify: `src/db/adapters/internal-adapter.ts` (`createUsageEvent` L7767-7809; the two `throw new Error(...)` at L7779-7783 and L7788-7790). `ApiError` is already imported at L1.
- Modify: `src/schemas/versions/2026-08-27/api/meter.schema.ts` (local schema consts L7-12; `meterListSchema.active` L65).
- Test: `tests/api/routes/meters/meter-events.integration.test.ts` (new). Harness copied from `tests/api/routes/checkout-sessions/checkout-session-create.integration.test.ts:1-73` (`integrationUnavailableReason`, `createTestDatabase`, passthrough `rateLimiters`, hand-built `PaymentContext`, `DirectEndpoint`, `expectApiError`).
- Unchanged, checked:
  - `src/api/routes/meters/index.ts` `createMeterEvent` (L196-218) and `listMeters` (L128-158) stay as they are. Their `responses()` helper (L42-47) lists no error codes, so the OpenAPI output needs no new enum.
  - `tests/api/routes/meters/index.test.ts:70-80` passes `active: false` as a boolean, which the new schema still accepts.
  - `src/schemas/versions/2026-08-27/api/benefit.schema.ts:219` keeps `z.coerce.boolean()`; the benefits phase fixes it.

**Where the checks live.** They stay in the adapter. `createUsageEvent` answers an idempotency replay (L7770-7773) before it looks up the customer or the meters. Moving the checks up into the route would refuse a replay once the meter retires or the customer's `external_id` changes. The adapter already throws coded `ApiError`s: `PRICE_NOT_FOUND` 404 at L1950 and `SEAT_LIMIT_REACHED` 409 at L6004. The message follows the `CUSTOMER_NOT_FOUND` wording in `src/api/routes/discounts/index.ts:584-587`.

**What the `active` bug really does.** The spec says `active=false` becomes `true`. At runtime it does not: senly's versioned validation middleware (`src/api/index.ts:421-448`, wired in at `:462-471`) validates the query, but the parsed value never reaches the handler, so the handler reads the raw input. A probe proved it: `listMeters` with `query: { active: "false", limit: "3" }` called `internalAdapter.listMeters("3", undefined, undefined, { active: "false" })`, and Postgres casts `'false'` correctly. The real bug is that `z.coerce.boolean()` lets any value through validation. `active=yes` lists active meters (Postgres reads `'yes'` as true), and `active=abc` reaches Postgres and fails there. The same probe showed `POST /meter_events` without a `timestamp` hands `undefined` to the adapter; the insert then fails on the NOT NULL `timestamp` column. Fixing that propagation is SDK-wide, so it stays out of this PR, and the tests below pass `timestamp` explicitly.

**No strict query-boolean helper exists.** `git grep` finds no `"true"`/`"false"` string parsing in `src/`. The other list schemas either coerce (`benefit.schema.ts:219`) or take a bare `z.boolean()`, which rejects every query string (`product.schema.ts:133`, `price.schema.ts:114`, `discount.schema.ts:79`, `webHook.schema.ts:49`). better-call hands query values over as strings (`node_modules/.bun/better-call@1.3.7+…/dist/router.mjs:53-58`). The fix adds one local const beside the file's other local consts (`meter.schema.ts:7-12`, e.g. `const TimestampSchema = z.number().int();`). It accepts booleans too, because `$api.meters.list({ query: { active: true } })` and `tests/api/routes/meters/index.test.ts:71` pass one. OpenAPI generation handles the transform: `src/api/openapi/generate.ts:520-522` converts with `io: "input"` and `unrepresentable: "any"`.

**Interfaces produced (consumed by C):**

- `$api.meterEvents.create({ body })` with an `external_customer_id` no live customer has → `ApiError` 404 `CUSTOMER_NOT_FOUND`.
- `$api.meterEvents.create({ body })` whose `event_name` no active meter accepts → `ApiError` 400 `NO_ACTIVE_METER`.
- A replay with a known `idempotency_key` still answers the stored event, before either check.
- `GET /meters?active=false` lists only inactive meters, and `active=true` only active ones. Any other `active` value → 400 `VALIDATION_ERROR` (better-call `APIError`, `statusCode: 400`). The callable also accepts `active: true | false`.
- Handlers see raw input, so no schema default applies. A caller of `$api.meterEvents.create` must pass `timestamp` (a `Date`) and `properties`, and a caller of `$api.meters.list` must pass `limit`.

### A1 Usage event refusals are coded

- [ ] **Step 1: Write the failing tests.** Create `tests/api/routes/meters/meter-events.integration.test.ts`:

```ts
import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { UsageAggregation } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createMeterEvent } from "@/core/api/routes/meters/index";
import type { UsageEventResponse } from "@/core/schemas";
import { meterCreateSchema, meterUpdateSchema } from "@/core/schemas";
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

describe.skipIf(skip !== null)("meter events (real PostgreSQL)", () => {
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
			requestId: "meter-events-test",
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

	const recordEvent = async (body: Record<string, unknown>) => {
		const response = (await (
			createMeterEvent(rateLimiters) as unknown as DirectEndpoint
		)({ body, context, asResponse: true })) as Response;
		return (await response.json()) as UsageEventResponse;
	};

	let seq = 0;
	const seedMeter = async (eventName: string, active: boolean) => {
		seq += 1;
		return kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `API calls ${seq}`,
				slug: `api_calls_${Date.now()}_${seq}`,
				event_name: eventName,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active,
			}),
		);
	};
	const seedCustomer = async () => {
		seq += 1;
		const externalId = `user_${randomUUID()}`;
		await kit.internalAdapter.createCustomer({
			email: `usage-${Date.now()}-${seq}@example.com`,
			first_name: "Achieng",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: externalId,
		});
		return externalId;
	};
	const eventBody = (externalId: string, eventName: string) => ({
		external_customer_id: externalId,
		event_name: eventName,
		properties: { quantity: 3 },
		idempotency_key: `usage-${randomUUID()}`,
		// The handler sees the raw body, so the schema's default timestamp never applies.
		timestamp: new Date("2026-09-01T00:00:00Z"),
	});

	test("an unknown external customer id is a coded 404", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);

		const error = await expectApiError(() =>
			recordEvent(eventBody(`user_${randomUUID()}`, eventName)),
		);

		expect(error.errorCode).toBe("CUSTOMER_NOT_FOUND");
		expect(error.statusCode).toBe(404);
	});

	test("an event no active meter accepts is a coded 400", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, false);
		const externalId = await seedCustomer();

		const error = await expectApiError(() =>
			recordEvent(eventBody(externalId, eventName)),
		);

		expect(error.errorCode).toBe("NO_ACTIVE_METER");
		expect(error.statusCode).toBe(400);
	});

	// Guards the placement of the checks: a replay answers before them.
	test("a replay answers the stored event after its meter retires", async () => {
		const eventName = `api.call.${randomUUID()}`;
		const meter = await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = eventBody(externalId, eventName);

		const first = await recordEvent(body);
		await kit.internalAdapter.updateMeter(
			meter.id,
			meterUpdateSchema.parse({ active: false }),
		);
		const replay = await recordEvent(body);

		expect(first.id).toMatch(/^uev_/);
		expect(replay.id).toBe(first.id);
	});
});
```

- [ ] **Step 2: Run, expect FAIL.** `cd packages/senly && printf 'bunx vitest run --config ../../vitest.config.ts tests/api/routes/meters/meter-events.integration.test.ts\n' | newgrp docker` → `Tests 2 failed | 1 passed (3)`. The refusal tests fail with `AssertionError: expected Error: Customer with external_id 'user_… to be an instance of ApiError` and `AssertionError: expected Error: No active meter accepts event 'api… to be an instance of ApiError`. The replay test already passes; it guards where the checks sit. "skipped" means Docker was not reached, which is not a pass.
- [ ] **Step 3: Implement.** In `src/db/adapters/internal-adapter.ts`:
  - Replace L7780-7782 with:

    ```ts
    throw new ApiError(
    	`Customer with external_id '${input.external_customer_id}' not found`,
    	"CUSTOMER_NOT_FOUND",
    	404,
    );
    ```

  - Replace L7789 with:

    ```ts
    throw new ApiError(
    	`No active meter accepts event '${input.event_name}'`,
    	"NO_ACTIVE_METER",
    	400,
    );
    ```

- [ ] **Step 4: Run, expect PASS.** Same command → `Tests 3 passed (3)`. Then `bunx vitest run --config ../../vitest.config.ts tests/api/routes/meters/index.test.ts` → all pass.
- [ ] **Step 5: Lint, format, commit.** `bunx oxfmt src/db/adapters/internal-adapter.ts tests/api/routes/meters/meter-events.integration.test.ts && bunx oxlint src/db/adapters/internal-adapter.ts tests/api/routes/meters`. Expect no errors; the `require-safety-comment-for-type-assertion` warnings match the checkout test.

```
fix(senly): answer meter event refusals with coded errors

createUsageEvent threw a plain Error for an unknown external customer id and for an event no
active meter accepts, so POST /meter_events answered 500. They are now 404 CUSTOMER_NOT_FOUND
and 400 NO_ACTIVE_METER, checked after the idempotency replay so a replay still succeeds.
```

### A2 The meter list parses `active` strictly

- [ ] **Step 1: Write the failing tests.** In the same file, widen two imports:

```ts
import { createMeterEvent, listMeters } from "@/core/api/routes/meters/index";
import type { MeterListResponse, UsageEventResponse } from "@/core/schemas";
```

Then append these inside the `describe` block:

```ts
const listOverHttp = async (query: Record<string, string>) => {
	const response = (await (
		listMeters(rateLimiters) as unknown as DirectEndpoint
	)({ query, context, asResponse: true })) as Response;
	return (await response.json()) as MeterListResponse;
};

test("active=false over HTTP lists only inactive meters", async () => {
	const eventName = `api.call.${randomUUID()}`;
	const live = await seedMeter(eventName, true);
	const retired = await seedMeter(eventName, false);

	const inactive = await listOverHttp({
		active: "false",
		event_name: eventName,
	});
	const active = await listOverHttp({ active: "true", event_name: eventName });

	expect(inactive.data.map((meter) => meter.id)).toEqual([retired.id]);
	expect(active.data.map((meter) => meter.id)).toEqual([live.id]);
});

test("an active value other than true or false is a 400", async () => {
	await expect(listOverHttp({ active: "yes" })).rejects.toMatchObject({
		statusCode: 400,
	});
});
```

- [ ] **Step 2: Run, expect FAIL.** Same command as A1 → `Tests 1 failed | 4 passed (5)`. The 400 test fails with `AssertionError: promise resolved "{ object: 'list', …(3) }" instead of rejecting`. The filter test already passes, because the raw `"false"` reaches Postgres; it stays to prove the strict schema still lets `"true"` and `"false"` through.
- [ ] **Step 3: Implement.** In `src/schemas/versions/2026-08-27/api/meter.schema.ts`:
  - After L12 (`const PropertiesSchema = metadataSchema;`) add:

    ```ts
    // Query strings arrive as text, and z.coerce.boolean() reads "false" as true.
    const QueryBooleanSchema = z.union([
    	z.boolean(),
    	z.enum(["true", "false"]).transform((value) => value === "true"),
    ]);
    ```

  - L65: `active: QueryBooleanSchema.optional(),`
- [ ] **Step 4: Run, expect PASS.** Same command → `Tests 5 passed (5)`. Then:
  - `printf 'bunx vitest run --config ../../vitest.config.ts tests/api/routes/meters tests/api/openapi/generate.test.ts\n' | newgrp docker` → `Test Files 3 passed (3)`, `Tests 32 passed (32)`.
  - `bun run check-types` → exit 0. The route's `ctx.query.active` stays `boolean | undefined`, so `listMeters(…, { active, event_name })` at `src/api/routes/meters/index.ts:150-155` still type-checks.
- [ ] **Step 5: Lint, format, commit.** `bunx oxfmt src/schemas/versions/2026-08-27/api/meter.schema.ts tests/api/routes/meters/meter-events.integration.test.ts && bunx oxlint src/schemas/versions/2026-08-27/api/meter.schema.ts tests/api/routes/meters`, then:

```
fix(senly): parse the meter list's active filter strictly

z.coerce.boolean() passed any value through validation, so active=yes listed active meters
and active=abc failed in Postgres with a 500. The filter now takes true or false, as a query
string or a boolean, and answers 400 for anything else.
```

### A3 As built

- [ ] **Step 1: Fill the As-built block.** In `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, replace the `Not started.` line under `### A. SDK` (L232) with:

```markdown
- `createUsageEvent` (`internal-adapter.ts`) throws `ApiError` 404
  `CUSTOMER_NOT_FOUND` and 400 `NO_ACTIVE_METER`. The checks run after the
  idempotency replay, so a replay still answers after its meter retires.
- `meterListSchema.active` accepts `true`/`false` as booleans or query
  strings and answers 400 `VALIDATION_ERROR` for anything else, through a
  file-local `QueryBooleanSchema`. `benefit.schema.ts` still coerces.
- Known gap: the versioned validation middleware (`src/api/index.ts:421-448`)
  never hands its parsed values to the handler, so schema defaults and
  coercions do not apply. `active=false` already filtered correctly, and a
  meter event without `timestamp` fails on the NOT NULL column. Callers pass
  `timestamp`, `properties` and `limit` explicitly.
- Tests: `tests/api/routes/meters/meter-events.integration.test.ts`
  (Docker-gated, 5 cases).
```

Do not touch the parent spec's roadmap note; D updates it.

- [ ] **Step 2: Commit.** `git add docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, then commit `docs(senly): record the meter event and list fixes as built`.

Verify:

- `cd packages/senly && printf 'bun run test\n' | newgrp docker` → no new failures.
- `bun run check-types` → exit 0.

A dry run of this test file in a throwaway worktree showed `3 failed | 2 passed` before both changes and `32 passed` after them, across the meters tests and `generate.test.ts`. `tsc` exited 0, and oxlint reported warnings only.

---

## PR B — Fixture usage data

Branch `chore/fixture-usage`, worktree `../senly-wt/fixture`, base: the spec commit `650974e3` on `feat/studio-usage`.

**Files:**

- Modify: `apps/studio-fixture/src/seed.ts`. Line numbers are from the base commit:
  - `USAGE_EVENT = 23` after `CHECKOUT_LINE = 22` (L71).
  - `"usage_events"` in `SEEDED_TABLES` after `"subscription_seats"` (L86).
  - Add a `customerExternalId` helper after `customerEmail` (L183-184), and use it in `seedCustomers` (L234).
  - `METER_SPECS` replaces the one-row `seedMeters` (L319-356).
  - A METERED entry appended to `PRICE_SPECS` (after L518). `seedPrices` gains a `meter_id` column (L546, L570).
  - `API_CALLS_PRICE` after `ENTERPRISE_MONTHLY` (L882), and the `SUBSCRIPTION_ITEM_PRICES` doc wording changes (L885).
  - Metered constants and `subscriptionPeriodStart` go after `SUBSCRIPTION_STATUSES` (ends L919). They are used at L947-948.
  - `seedSubscriptions` changes:
    - `meter_id` in the item rows (L982-990, L1011-1019);
    - an add-on item for three subscriptions;
    - drop the stale comment at L1008.
  - Add `seedUsageEvents` after `seedSubscriptions` (ends L1036). Call it in `main` after `seedSubscriptions()` (L2172).
  - The `ANNOUNCED_PRICES` doc (L1843-1846) loses "so the tiered prices lead", because the new price now leads.
- Modify: `apps/studio-fixture/README.md`, the `seeded rows` block (L71-95).
- Modify: `packages/studio/tests/fixture-subscription-items.test.ts`:
  - the counts test (L56-62);
  - the one-item-per-subscription test (L64-108), which now holds for the plan item only.
- Modify: `packages/studio/tsconfig.json`: add the new test to `exclude` after `"./tests/fixture-subscription-items.test.ts"` (L27). It imports `@/test-support/pg-harness` from outside the composite rootDir, exactly as the four fixture tests already excluded at L24-27 do. `tsconfig.tests.json` still checks it.
- Test (new): `packages/studio/tests/fixture-usage.test.ts`:
  - harness copied from `fixture-checkout-sessions.test.ts:1-43`: `integrationUnavailableReason`, `createTestDatabase`, `spawnSync("bun", ["src/seed.ts"])` with `DATABASE_URL: kit.connectionString`, and `kit.teardown()`;
  - id-order check copied from `fixture-checkout-sessions.test.ts:131-140`.
- Unchanged, checked:
  - `fixture-invoice-lines.test.ts`, `fixture-event-deliveries.test.ts` and `fixture-checkout-sessions.test.ts` pin nothing this PR moves.
  - The new price shifts which price each `price.created` event names (`ANNOUNCED_PRICES` starts at the newest index). The event test only checks delivery counters.
  - `usage_events.id` is a uuid, so the `setval` loop (L2187-2196) needs no entry.
  - The summary's `padEnd(28)` (L2209) already fits `usage_events`.

**Interfaces produced (consumed by C's smoke and D's manual pass):**

| Row                                           | Public id                                    |
| --------------------------------------------- | -------------------------------------------- |
| API calls meter (SUM `quantity`, active)      | `mtr_400d0000-0000-4000-8000-000000c65d40`   |
| SMS sent meter (COUNT, inactive, no events)   | `mtr_400d0000-0001-4000-8000-000000c65d41`   |
| Metered price (Usage Credits, KES 0.50/call)  | `price_40030000-000f-4000-8000-0000002dc6cf` |
| Customer 0, `crm_004000`                      | `cus_40010000-0000-4000-8000-0000000f4240`   |
| Customer 3, `crm_004003`                      | `cus_40010000-0003-4000-8000-0000000f4243`   |
| Customer 6, `crm_004006`                      | `cus_40010000-0006-4000-8000-0000000f4246`   |
| Oldest usage event (rank 0, `api_call_0000`)  | `uev_40170000-0000-4000-8000-0000015ef3c0`   |
| Newest usage event (rank 89, `api_call_0089`) | `uev_40170000-0059-4000-8000-0000015ef419`   |

`$api.meters.usage` on the API calls meter returns these figures. Measured equals billable because no credits are seeded.

| Customer     | Previous period (UTC)               | Measured         | Current period (UTC)                | Measured         |
| ------------ | ----------------------------------- | ---------------- | ----------------------------------- | ---------------- |
| `crm_004000` | 2025-11-16 09:00 → 2025-12-16 09:00 | 1701 (18 events) | 2025-12-16 09:00 → 2026-01-15 09:00 | 1494 (12 events) |
| `crm_004003` | 2025-11-19 09:00 → 2025-12-19 09:00 | 2314 (19 events) | 2025-12-19 09:00 → 2026-01-18 09:00 | 1031 (11 events) |
| `crm_004006` | 2025-11-22 09:00 → 2025-12-22 09:00 | 1990 (20 events) | 2025-12-22 09:00 → 2026-01-21 09:00 | 1145 (10 events) |

Two facts for C:

- `$api.meters.usage` needs `period_start`/`period_end` as `Date` objects. ISO strings reach drizzle unparsed and throw `value.toISOString is not a function` (ENDPOINT_ERROR). This was observed against a scratch seed of this plan's code.
- A live event recorded through `$api.meterEvents.create` gets a UUIDv7 id (`uev_01…`), which sorts below every seeded id. Metering is still correct: an event of quantity 6 for `crm_004000` at 2026-01-01 moved the current-period figure from 1494 to 1500 in the same scratch run. The events list orders by `timestamp`, so the id order never shows.

**Data** (checked against `packages/senly/tests/support/schema.pg.sql` L174-202, L397-409, L437-479):

- **Metered price.**
  - The price is `{ product: 5, amount: 50, type: "METERED", model: "PER_UNIT", interval: "MONTH", count: 1, trial: null, aggregation: "SUM", meter: API_CALLS_METER }`, at `PRICE_SPECS` index 15. Product 5 is "Usage Credits", which is active: only index 6 is inactive (L305). Its default price stays index 7, because `findIndex` (L596) finds that one first.
  - It satisfies each check constraint:
    - `price_recurring_fields_check`: interval and count are set, with no trial problem, since only ONE_TIME forbids a trial.
    - `price_meter_check`: METERED has a meter.
    - `price_usage_aggregation_check`: PER_UNIT has an aggregation.
    - `price_unit_amount_check`: PER_UNIT with a unit amount of at least 0.
  - It also passes the SDK's `validateMeteredPrice` (`internal-adapter.ts:1889-1905`): the meter exists and is active, and the price's aggregation equals the meter's SUM.
  - No tiers are needed, because PER_UNIT bills `unit_amount × quantity` in `meteredLineAmount` (`internal-adapter.ts:1389-1390`).
  - `priceCreatedAt(15)` is EPOCH − 145 days, after the meter (EPOCH − 290 days).
- **Subscriptions.**
  - Add the metered price as a second item to the existing subscriptions 0 (ACTIVE), 3 (PAST_DUE) and 6 (ACTIVE). Subscription `i` belongs to customer `i` (L957).
  - Customers 0, 3 and 6 have an `external_id`, since `i % 3 === 0` (L234). None is deleted; the deleted customers are 12, 25 and 38.
  - The alternative, new subscriptions, would shift `SUBSCRIPTION_STATUSES`, the intent → subscription links (L1107, L1559) and the invoice matching (L1529). A second item is also the real shape: a plan plus a usage add-on.
  - Studio's list shows the first item's plan (`itemsInOrder`, `packages/studio/src/lanes/domain/read.ts:2683-2694`, ordered by `created_at` then id). The add-on is dated later and has a higher id, so each list row keeps its plan.
  - Item ids are `uuidFor(SUBSCRIPTION_ITEM, 10 + n)`. Quantity is 1, the SDK default. `meter_id` is the API calls meter, as the SDK copies it from the price (`internal-adapter.ts:3966`).
  - `created_at` is the subscription's `created_at` + 25 days, which is 35 days before the current period opens. So the whole previous period is metered.
  - The 10 plan items keep `meter_id` null.
- **Usage events.** There are 30 per metered subscription, 90 in all.
  - Timing: events are spread evenly from the start of the previous period (`current_period_start − 30 days`) up to the fixed clock `EPOCH`, rounded to the minute. The last event is 2026-01-04 15:24 UTC. None falls after EPOCH or before the previous period.
  - Fields: `name = "api.call"`, the meter's `event_name`. `external_customer_id` is `customerExternalId(customer)`, and `customer_id` is set too.
  - Properties are `{ quantity, route }`. `quantity` is an integer from 20 to 199, because `meterPropertyValue` (`internal-adapter.ts:1321-1337`) throws on anything but a non-negative safe integer. `route` is a string, so the Properties column shows more than one key.
  - Ids and keys: events are sorted by timestamp, then `uuidFor(USAGE_EVENT, rank)` and `idempotency_key = api_call_<rank padded to 4>` follow the `evt_idem_0000` pattern at L2000. This is the ids-in-creation-order rule from commit `7dfef7cd`.
  - `created_at` is the timestamp + 2 s, the arrival lag. The `webhook_deliveries` rows use the same lag (L2146).
  - No PRNG call is made, so no later seed's `random()` sequence moves.
- **Inactive meter.** "SMS sent", `sms-sent`, `sms.sent`, COUNT with a null property (`meters_aggregation_property_check`, L449), `active: false`, created EPOCH − 200 days and retired (updated) EPOCH − 45 days. It has no events and no prices. Meter ids rise with `created_at`, so the SDK's id-descending list shows SMS sent first.

Tasks:

- [ ] **B1 Failing tests.** Create `packages/studio/tests/fixture-usage.test.ts`:

```ts
/**
 * Studio's usage pages list meters and usage events and ask the SDK for one
 * customer's usage in a period, so the fixture must seed events the SDK can
 * meter: on an active meter's event name, for a live customer resolved by
 * external id, with an integer quantity. Runs the real seed script against a
 * throwaway database.
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();

const FIXTURE_DIR = fileURLToPath(
	new URL("../../../apps/studio-fixture", import.meta.url),
);

describe.skipIf(skip !== null)("studio fixture usage", () => {
	let kit: TestDatabase;

	beforeAll(async () => {
		kit = await createTestDatabase();

		const seeded = spawnSync("bun", ["src/seed.ts"], {
			cwd: FIXTURE_DIR,
			env: { ...process.env, DATABASE_URL: kit.connectionString },
			encoding: "utf8",
		});
		if (seeded.status !== 0) {
			throw new Error(`seed failed:\n${seeded.stderr}`);
		}
	}, 180_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	it("seeds an active SUM meter with 90 events and a retired COUNT meter with none", async () => {
		const { rows } = await kit.pool.query(
			`select m.slug, m.aggregation::text as aggregation,
			        m.aggregation_property as property, m.active,
			        (select count(*)::int from usage_events e where e.name = m.event_name) as events,
			        (select count(*)::int from prices p where p.meter_id = m.id) as prices
			   from meters m order by m.id`,
		);
		expect(rows).toEqual([
			{
				slug: "api-calls",
				aggregation: "SUM",
				property: "quantity",
				active: true,
				events: 90,
				prices: 1,
			},
			{
				slug: "sms-sent",
				aggregation: "COUNT",
				property: null,
				active: false,
				events: 0,
				prices: 0,
			},
		]);
	});

	it("bills the API calls meter through one active monthly per-unit price on an active product", async () => {
		const { rows } = await kit.pool.query(
			`select pr.name as product, pr.active as product_active, p.active,
			        p.model::text as model, m.active as meter_active,
			        p.usage_aggregation = m.aggregation as aggregation_matches,
			        p.billing_interval::text as interval,
			        p.billing_interval_count as interval_count, p.unit_amount
			   from prices p
			   join products pr on pr.id = p.product_id
			   join meters m on m.id = p.meter_id
			  where p.type = 'METERED'`,
		);
		expect(rows).toEqual([
			{
				product: "Usage Credits",
				product_active: true,
				active: true,
				model: "PER_UNIT",
				meter_active: true,
				aggregation_matches: true,
				interval: "MONTH",
				interval_count: 1,
				unit_amount: 50,
			},
		]);
	});

	it("adds the metered price to three subscriptions of customers with an external id", async () => {
		const { rows } = await kit.pool.query(
			`select s.status::text as status, c.external_id, si.quantity,
			        si.meter_id = p.meter_id as meter_copied,
			        si.created_at < s.current_period_start
			          - (s.current_period_end - s.current_period_start) as before_previous_period
			   from subscription_items si
			   join prices p on p.id = si.price_id
			   join subscriptions s on s.id = si.subscription_id
			   join customers c on c.id = s.customer_id
			  where p.type = 'METERED'
			  order by s.id`,
		);
		const item = (status: string, externalId: string) => ({
			status,
			external_id: externalId,
			quantity: 1,
			meter_copied: true,
			before_previous_period: true,
		});
		expect(rows).toEqual([
			item("ACTIVE", "crm_004000"),
			item("PAST_DUE", "crm_004003"),
			item("ACTIVE", "crm_004006"),
		]);
	});

	it("sends every event for a live customer by its external id, to an active meter, with an integer quantity", async () => {
		// `quantity` is tested on its text form, so a string or fraction never
		// reaches a cast that would abort the query instead of counting it.
		const { rows } = await kit.pool.query(
			`select count(*)::int as events,
			        count(*) filter (where c.external_id is distinct from e.external_customer_id
			                            or c.deleted)::int as wrong_customer,
			        count(*) filter (where not exists (
			          select 1 from meters m where m.event_name = e.name and m.active
			        ))::int as no_active_meter,
			        count(*) filter (where jsonb_typeof(e.properties->'quantity') is distinct from 'number'
			                            or e.properties->>'quantity' !~ '^[0-9]+$')::int as bad_quantity
			   from usage_events e
			   left join customers c on c.id = e.customer_id`,
		);
		expect(rows).toEqual([
			{ events: 90, wrong_customer: 0, no_active_meter: 0, bad_quantity: 0 },
		]);
	});

	it("spreads each customer's usage over its previous and current period, before the seed clock", async () => {
		const { rows } = await kit.pool.query(
			`select e.external_customer_id as customer,
			        case when e."timestamp" >= '2026-01-05T09:00:00Z' then 'after seed clock'
			             when e."timestamp" >= s.current_period_start then 'current'
			             when e."timestamp" >= s.current_period_start
			                    - (s.current_period_end - s.current_period_start) then 'previous'
			             else 'earlier' end as period,
			        count(*)::int as events,
			        sum((e.properties->>'quantity')::int)::int as quantity
			   from usage_events e
			   join subscriptions s on s.customer_id = e.customer_id
			  group by 1, 2 order by 1, 2`,
		);
		const usage = (
			customer: string,
			period: string,
			events: number,
			quantity: number,
		) => ({ customer, period, events, quantity });
		expect(rows).toEqual([
			usage("crm_004000", "current", 12, 1494),
			usage("crm_004000", "previous", 18, 1701),
			usage("crm_004003", "current", 11, 1031),
			usage("crm_004003", "previous", 19, 2314),
			usage("crm_004006", "current", 10, 1145),
			usage("crm_004006", "previous", 20, 1990),
		]);
	});

	// The SDK meters a period by paging events on id, and every seeded table
	// numbers rows in creation order.
	it("numbers events and their idempotency keys in timestamp order", async () => {
		const { rows } = await kit.pool.query<{
			ordered: boolean | null;
			keyed: boolean | null;
		}>(
			`select bool_and(coalesce(prev_at < "timestamp", true)) as ordered,
			        bool_and(idempotency_key = format('api_call_%s', lpad((rank - 1)::text, 4, '0'))) as keyed
			   from (select "timestamp", idempotency_key,
			                lag("timestamp") over (order by id) as prev_at,
			                row_number() over (order by id) as rank
			           from usage_events) t`,
		);
		expect(rows).toEqual([{ ordered: true, keyed: true }]);
	});
});
```

In `packages/studio/tests/fixture-subscription-items.test.ts`, the add-on makes the "one item per subscription" claim wrong. It now holds for each subscription's plan item.

- Replace L56-62 with:

```ts
it("seeds 13 items and 6 seats", async () => {
	const { rows } = await kit.pool.query<{ items: number; seats: number }>(
		`select (select count(*)::int from subscription_items) as items,
			        (select count(*)::int from subscription_seats) as seats`,
	);
	expect(rows).toEqual([{ items: 13, seats: 6 }]);
});
```

- In the next test, rename L64 to `it("gives every subscription one monthly recurring plan item sized to its seats", async () => {`. Replace its two joins (L77-78) with:

```ts
			   left join (subscription_items si
			              join prices p on p.id = si.price_id and p.type <> 'METERED')
			     on si.subscription_id = s.id
```

- In `packages/studio/tsconfig.json`, change L27 to `"./tests/fixture-subscription-items.test.ts",` and add `"./tests/fixture-usage.test.ts"` after it.

- [ ] **B2 Run them and watch them fail.** Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-usage.test.ts tests/fixture-subscription-items.test.ts\n' | newgrp docker`. Expected: nothing is skipped, and these tests fail:
  - the meters test: one row, `events: 0, prices: 0`;
  - the price test and the item test: `rows` is `[]`;
  - the events test: `events: 0`;
  - the periods test: `[]`;
  - the order test: `ordered: null, keyed: null`;
  - "seeds 13 items": got `10`.

  The rewritten plan-item test passes both before and after.

- [ ] **B3 Seed the rows** in `apps/studio-fixture/src/seed.ts`:
  - After L71 add `const USAGE_EVENT = 23;`.
  - After `"subscription_seats",` (L86) add `"usage_events",`.
  - After `customerEmail` (L183-184) add the helper below, and replace L234 with `customerExternalId(i),`. It has two callers, and they must agree, the same reason `customerEmail` and `customerCreatedAt` are shared.

```ts
/** Every third customer carries the CRM id the usage API resolves them by. */
const customerExternalId = (index: number) =>
	index % 3 === 0 ? `crm_${(4_000 + index).toString().padStart(6, "0")}` : null;
```

- Replace L319-356 (the doc comment and `seedMeters`) with:

```ts
/**
 * `meters_aggregation_property_check`: `COUNT` takes no
 * `aggregation_property`, every other aggregation needs one, so API calls
 * sums each event's `quantity`. SMS sent is retired and has no events.
 */
const METER_SPECS = [
	{
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "SUM",
		property: "quantity",
		active: true,
		team: "platform",
		createdAt: EPOCH - 290 * DAY_MS,
		updatedAt: EPOCH - 288 * DAY_MS,
	},
	{
		name: "SMS sent",
		slug: "sms-sent",
		eventName: "sms.sent",
		aggregation: "COUNT",
		property: null,
		active: false,
		team: "messaging",
		createdAt: EPOCH - 200 * DAY_MS,
		updatedAt: EPOCH - 45 * DAY_MS,
	},
];

const API_CALLS_METER = 0;

const seedMeters = async () => {
	const rows: unknown[][] = [];
	for (let i = 0; i < METER_SPECS.length; i += 1) {
		const spec = METER_SPECS[i];
		rows.push([
			uuidFor(METER, i),
			spec.name,
			spec.slug,
			spec.eventName,
			null,
			spec.aggregation,
			spec.property,
			spec.active,
			JSON.stringify({ team: spec.team }),
			iso(spec.createdAt),
			iso(spec.updatedAt),
		]);
	}
	await insertRows(
		"meters",
		[
			"id",
			"name",
			"slug",
			"event_name",
			"filter",
			"aggregation",
			"aggregation_property",
			"active",
			"metadata",
			"created_at",
			"updated_at",
		],
		rows,
	);
};
```

API calls keeps its old values (created EPOCH − 290 days, updated two days later, `{ team: "platform" }`).

- After the PACKAGE entry (L518, before `];` at L519) append:

```ts
	// KES 0.50 per API call; `price_meter_check` needs the meter, and the SDK
	// refuses a usage aggregation that is not the meter's own.
	{
		product: 5,
		amount: 50,
		type: "METERED",
		model: "PER_UNIT",
		interval: "MONTH",
		count: 1,
		trial: null,
		aggregation: "SUM",
		meter: API_CALLS_METER,
	},
```

- In `seedPrices`, add `"meter_id",` after `"product_id",` (L546). Add `spec.meter === undefined ? null : uuidFor(METER, spec.meter),` after `uuidFor(PRODUCT, spec.product),` (L570). Array-literal normalisation types `meter` as optional on every entry, as it already does for `divideBy` (L579).
- Change L1843-1846 to:

```ts
/**
 * Prices the `price.created` events announce, newest first. The archived
 * price is left out: its one event is its deletion.
 */
```

- After `ENTERPRISE_MONTHLY` (L882) add `const API_CALLS_PRICE = 15;`. Change L885 to `* Each subscription's plan item price, indexed like`SUBSCRIPTION_STATUSES`.`.
- After `SUBSCRIPTION_STATUSES` (L919) add:

```ts
/** Subscriptions that add the metered API calls price to their plan. */
const METERED_SUBSCRIPTIONS = [0, 3, 6];

/**
 * The add-on joins 35 days before the current period opens, so the whole
 * previous period is metered.
 */
const METERED_ADDED_AFTER_MS = 25 * DAY_MS;

const SUBSCRIPTION_PERIOD_MS = 30 * DAY_MS;

/** Shared so usage events land in the subscription's own periods. */
const subscriptionPeriodStart = (subscription: number) =>
	EPOCH - (20 - subscription) * DAY_MS;
```

- Replace L947-948 with:

```ts
const periodStart = subscriptionPeriodStart(i);
const periodEnd = periodStart + SUBSCRIPTION_PERIOD_MS;
```

- In the plan item row, add `null,` after `JSON.stringify({}),` (L987), for `meter_id`. After that `itemRows.push` closes (L990) add:

```ts
const addOn = METERED_SUBSCRIPTIONS.indexOf(i);
if (addOn >= 0) {
	const addedAt = iso(createdAt + METERED_ADDED_AFTER_MS);
	// The SDK copies a metered price's meter onto the item.
	itemRows.push([
		uuidFor(SUBSCRIPTION_ITEM, SUBSCRIPTION_STATUSES.length + addOn),
		uuidFor(SUBSCRIPTION, i),
		uuidFor(PRICE, API_CALLS_PRICE),
		1,
		JSON.stringify({}),
		uuidFor(METER, API_CALLS_METER),
		addedAt,
		addedAt,
	]);
}
```

- Delete L1008 (`// No seeded price is METERED, …`). Add `"meter_id",` after `"metadata",` in the `subscription_items` columns (L1016).
- After `seedSubscriptions` (ends L1036) add:

```ts
const USAGE_EVENTS_PER_SUBSCRIPTION = 30;
const USAGE_ROUTES = ["/v1/payment_intents", "/v1/customers", "/v1/invoices"];

/**
 * API calls from each metered subscription's customer, spread evenly from the
 * start of its previous period up to the seed clock. The SDK meters
 * `quantity` only as a non-negative safe integer and throws on anything else.
 */
const seedUsageEvents = async () => {
	const meter = METER_SPECS[API_CALLS_METER];
	const events: Array<{
		customer: number;
		at: number;
		quantity: number;
		route: string;
	}> = [];
	for (let n = 0; n < METERED_SUBSCRIPTIONS.length; n += 1) {
		const subscription = METERED_SUBSCRIPTIONS[n];
		const from = subscriptionPeriodStart(subscription) - SUBSCRIPTION_PERIOD_MS;
		const step = (EPOCH - from) / USAGE_EVENTS_PER_SUBSCRIPTION;
		for (let k = 0; k < USAGE_EVENTS_PER_SUBSCRIPTION; k += 1) {
			events.push({
				customer: subscription,
				at: from + Math.round(((k + 0.5) * step) / 60_000) * 60_000,
				quantity: 20 + ((k * 37 + n * 53) % 180),
				route: USAGE_ROUTES[(k + n) % USAGE_ROUTES.length],
			});
		}
	}
	// The SDK's usage read pages events by id, so ids rise with the timestamp
	// as they would for events recorded live.
	const rows = events
		.toSorted((a, b) => a.at - b.at)
		.map((event, rank) => [
			uuidFor(USAGE_EVENT, rank),
			customerExternalId(event.customer),
			uuidFor(CUSTOMER, event.customer),
			meter.eventName,
			JSON.stringify({ quantity: event.quantity, route: event.route }),
			`api_call_${rank.toString().padStart(4, "0")}`,
			iso(event.at),
			iso(event.at + 2_000),
		]);
	await insertRows(
		"usage_events",
		[
			"id",
			"external_customer_id",
			"customer_id",
			"name",
			"properties",
			"idempotency_key",
			"timestamp",
			"created_at",
		],
		rows,
	);
};
```

- In `main`, add `await seedUsageEvents();` after `await seedSubscriptions();` (L2172).

- [ ] **B4 README.** Run `printf 'cd apps/studio-fixture && bun run up && bun run seed\n' | newgrp docker`. Replace the README's `seeded rows` block (L71-95) with the printed summary. It changes four lines against today's block:
  - `  meters                          2`
  - `  prices                         16`
  - `  subscription_items             13`
  - a new line `  usage_events                   90` after `subscription_seats`.

  Every other count stays the same.

- [ ] **B5 Green.**
  1. Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/fixture-usage.test.ts tests/fixture-subscription-items.test.ts tests/fixture-invoice-lines.test.ts tests/fixture-event-deliveries.test.ts tests/fixture-checkout-sessions.test.ts\n' | newgrp docker`. Expected: all pass, 0 skipped.
  2. Run `cd apps/studio-fixture && bun run check-types && bunx oxlint src/seed.ts`, then `cd packages/studio && bun run check-types`. The second command proves the new exclude entry, and that `tsconfig.tests.json` type-checks the new test.
  3. Run `bunx oxfmt apps/studio-fixture/src/seed.ts apps/studio-fixture/README.md packages/studio/tests/fixture-usage.test.ts packages/studio/tests/fixture-subscription-items.test.ts packages/studio/tsconfig.json`.
- [ ] **B6 Smoke against the SDK.** With the fixture seeded (B4), run this from `apps/studio-fixture`:

  `SENLY_STUDIO=1 bun -e 'const { senly } = await import("./src/senly.ts"); const q = (s, e) => senly.$api.meters.usage({ params: { id: "mtr_400d0000-0000-4000-8000-000000c65d40" }, query: { customer_id: "cus_40010000-0000-4000-8000-0000000f4240", period_start: new Date(s), period_end: new Date(e) } }); console.log((await q("2025-11-16T09:00:00Z", "2025-12-16T09:00:00Z")).measured_usage, (await q("2025-12-16T09:00:00Z", "2026-01-15T09:00:00Z")).measured_usage); process.exit(0)'`

  Expected: `1701 1494`. `SENLY_STUDIO=1` skips the Daraja environment check (`packages/senly/src/init/base.ts:197`).

- [ ] **B7 Commit.**

```
chore(studio-fixture): seed usage events, a metered price and a retired meter

Studio's usage pages need events the SDK can meter. The API calls meter gets a per-unit price,
three subscriptions carry it as an add-on for customers with an external id, and 90 events span
their previous and current periods with integer quantities. A second, retired COUNT meter covers
the inactive state.
```

- [ ] **B8 Docs.** In `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, replace `Not started.` under `### B. Fixture` (L234-236) with what shipped:
  - rows: 2 meters, 16 prices, 13 subscription items, 90 usage events;
  - the metered price on Usage Credits at KES 0.50 per call;
  - the add-on on subscriptions 0, 3 and 6 (customers `crm_004000`, `crm_004003`, `crm_004006`);
  - the six per-period measured figures from the table above;
  - the note that `$api.meters.usage` needs `Date` bounds.

  Do not touch the parent spec's roadmap note; D updates it. Commit `docs(studio): record the usage fixture as built`.

---

## PR C — Server lane

Branch `feat/studio-usage-lane`, worktree `../senly-wt/lane`. C1–C5 need neither A nor B. Merge A and B into the branch before C6 (Docker writes) and C7 (smoke). D branches from C1's commit.

Run every vitest command from `packages/studio` as `bunx vitest run --config ../../vitest.config.ts <file>`.

**Files:**

- Modify `packages/studio/src/lanes/domain/contract.ts`:
  - doc bullets for the two new codes after L82;
  - codes after `"checkout_create_in_progress"` L116;
  - extend `meterSummarySchema` L1284-1296 and page `meterListSchema` L1298-1305;
  - add the usage block after `checkoutSessionCreateInputSchema` (ends L2377);
  - add ops after `"meters.list"` L2413.
- Modify `packages/studio/src/lanes/domain/errors.ts`:
  - `DOMAIN_ERROR_STATUS`: `unknown_meter: 404` after L32 and `customer_has_no_external_id: 400` after L52;
  - `METER_ERROR_CODES` and `toMeterDomainError` after L333.
- Modify `packages/studio/src/lanes/domain/read.ts`:
  - `SdkMeter` L405-413 and `toMeterSummary` L1078-1084 (C1);
  - `DomainContext.internalAdapter.listMeters` where type L770, plus `listUsageEvents` after L810 (C3);
  - delete `METER_PICKER_LIMIT` L1963-1968 and replace `readMeters` L2376-2385 (C3);
  - new types after `CheckoutPrice` L213-218;
  - new read functions after `readCheckoutSessionDetail` (ends L3247).
- Modify `packages/studio/src/lanes/domain/write.ts`:
  - `DomainWriteCallable` L89-93 gains `query`;
  - `DomainWriteCallables` gains `meters` and `meterEvents` after `checkout` L142-147;
  - the write functions go at the end, after L1380.
- Modify `packages/studio/src/lanes/domain/index.ts`:
  - imports L13-41, L42-98, L104-136, L138-168;
  - `DomainLane.listMeters` L308-309, plus the new methods before L392;
  - `usageCustomerOf` after L527;
  - lane methods: `listMeters` L666, new ones after L764;
  - paths after L828;
  - the `meters.list` route L1212-1217, with the new routes right after it.
- Modify the UI files in C1, so `check-types` (which also runs `ui/tsconfig.json`) stays green:
  - `ui/src/lib/domain-errors.ts`: `LANE_COPY` after L96;
  - `ui/src/lib/domain-client.ts`: imports L23 and L39/L81, and `listMeters` at L262-263 and L676-677;
  - `ui/src/lib/queries.ts`: the key at L243 and `useMeterList` at L768-776;
  - `ui/src/components/meter-picker.tsx`: L12-13, L20-24 and L43.
- Modify existing tests:
  - C1: `ui/tests/prices-page.test.ts:237-251`, `ui/tests/price-form.test.ts:634-640`, `tests/domain-reads-catalog.test.ts:644-650`.
  - C3: `tests/domain-reads-catalog.test.ts:682-685`, `tests/domain-routes-catalog.test.ts:263-269`.
  - C4: the 13 fake `DomainWriteCallables` literals. Each gains `meters: { create: X, update: X, usage: X }, meterEvents: { create: X }`, where `X` is that literal's own `refuse`/`unexpected`:
    - `tests/domain-lane.test.ts:982` (inline throwers, "no meter write under test here");
    - `domain-phase3-contract.test.ts:357`;
    - `domain-routes-catalog.test.ts:461,765`;
    - `domain-routes-checkout.test.ts:261`;
    - `domain-routes-invoices.test.ts:300`;
    - `domain-routes-subscriptions.test.ts:278`;
    - `domain-writes-catalog.test.ts:212,277,325`;
    - `domain-writes-checkout.test.ts:142`;
    - `domain-writes-invoices.test.ts:189`;
    - `domain-writes-subscriptions.test.ts:148`.
  - C5: `tests/domain-lane.test.ts:1091` and `tests/domain-routes-catalog.test.ts:323-328,336`.
- New tests:
  - `tests/domain-usage-contract.test.ts`;
  - `tests/domain-usage-mapping.test.ts`;
  - `tests/domain-writes-usage.test.ts`, with a pure half and a Docker half;
  - `tests/domain-routes-usage.test.ts`.

**Contract produced (consumed by D).** These are the exact exports from `contract.ts`. `isoInstantSchema` is module-private, and it is the only new helper:

```ts
// Changed in place (L1289, L1302):
export const meterSummarySchema = z.object({
	id: z.string(), name: z.string(), slug: z.string(), eventName: z.string(), aggregation: z.string(),
	aggregationProperty: z.string().nullable(), active: z.boolean(), createdAt: z.string(),
});
export const meterListSchema = z.object({ data: z.array(meterSummarySchema), hasMore: z.boolean() });

// New block after checkoutSessionCreateInputSchema:
const isoInstantSchema = z.iso.datetime({ offset: true });
export const meterAggregationSchema = z.enum(["COUNT", "SUM", "MAX", "LAST_DURING_PERIOD", "LAST_EVER"]); // UsageAggregation, @senly/shared constants.ts:77-83
export const meterListQuerySchema;       // { limit, startingAfter?: meterIdSchema, endingBefore?: meterIdSchema, active?: boolean, eventName?: string } + cursor refine
export const encodeMeterListQuery / decodeMeterListQuery; // wire: limit, starting_after, ending_before, active (true|false via activeParam L990), event_name
export const usageEventIdSchema;         // /^uev_<uuid>$/i
export const usageEventSummarySchema;    // { id: usageEventIdSchema, customerId: string|null, customerName: string|null, externalCustomerId, eventName, properties: Record<string, string|number>, timestamp, createdAt }
export const usageEventListSchema;       // { data, hasMore }
export const usageEventListQuerySchema;  // { limit, startingAfter?, endingBefore?, customer?: customerIdSchema, eventName?, from?: iso, to?: iso } + cursor refine + from <= to
export const encodeUsageEventListQuery / decodeUsageEventListQuery; // wire: limit, starting_after, ending_before, customer, event_name, from, to
export const meterDetailSchema;          // { meter: meterSummarySchema, filter: z.unknown(), updatedAt: string|null, prices: z.array(priceListRowSchema), recentEvents: z.array(usageEventSummarySchema) }
export const meterUsageQuerySchema;      // { customer: customerIdSchema, start: iso, end: iso }, end > start
export const encodeMeterUsageQuery / decodeMeterUsageQuery; // wire: customer, start, end
export const meterUsageSchema;           // { meterId, customerId, periodStart, periodEnd, measured, credited, billable }
export const meterCreateInputSchema;     // { name, slug (^[a-z0-9]+(?:[_-][a-z0-9]+)*$), eventName, aggregation, aggregationProperty? } + COUNT rule
export const meterUpdateInputSchema;     // z.strictObject({ name?, active? }), at least one
export const usageEventCreateInputSchema; // { customerId, eventName, properties: Record<string, string|number>, timestamp?: iso, idempotencyKey: trimmed non-empty }
```

The types:

- z.infer: `MeterAggregation`, `MeterList`, `MeterListQuery`, `MeterDetail`, `UsageEventSummary`, `UsageEventList`, `UsageEventListQuery`, `MeterUsageQuery`, `MeterUsage`;
- z.input: `MeterListQueryInput`, `UsageEventListQueryInput`, `MeterCreateInput`, `MeterUpdateInput`, `UsageEventCreateInput`.

Ops: `meters.get`, `meters.create`, `meters.update`, `meters.usage`, `usage_events.list` and `usage_events.create`. They go after the existing `meters.list`. The codes are `unknown_meter` (404) and `customer_has_no_external_id` (400).

`MeterDetail.prices` is `PriceListRow[]`, a `PriceSummary` plus `productName`, so D's Product column has the name. `properties` values that are neither string nor number (nested JSON, booleans, null) arrive as `JSON.stringify`'d strings, so no value disappears from a cell.

**`DomainLane` produced:**

- `listMeters(query: MeterListQueryInput): Promise<MeterList>` replaces `listMeters(): Promise<MeterList>`.
- `getMeter(meterId: string): Promise<MeterDetail>`
- `createMeter(input: unknown): Promise<MeterSummary>`
- `updateMeter(meterId: string, input: unknown): Promise<MeterSummary>`
- `getMeterUsage(meterId: string, query: unknown): Promise<MeterUsage>`
- `listUsageEvents(query: UsageEventListQueryInput): Promise<UsageEventList>`
- `createUsageEvent(input: unknown): Promise<UsageEventSummary>`

**UI produced in C1 (consumed by D):**

- `DomainClient.listMeters(query: MeterListQueryInput, signal?: AbortSignal): Promise<MeterList>`
- `studioQueryKeys.domain.meters(clientId, query)`
- `useMeterList(client, query)`

D adds the other client methods and hooks.

**SDK facts this section relies on:**

- `internalAdapter.listMeters(limit, starting_after, ending_before, { active?, event_name? })` is at `packages/senly/src/types/context/index.ts:1191-1196`.
- `internalAdapter.listUsageEvents(limit, starting_after, ending_before, { customer_id?, event_name?, timestamp_gte?: Date, timestamp_lte?: Date })` is at `:1199-1210`. The adapter sorts it by `timestamp` desc (`internal-adapter.ts:7851-7858`).
- `internalAdapter.findMeterById(bareUuid)` is at `:1188`.
- No adapter finder reads prices by `meter_id`, so the detail reads `ctx.adapter.findMany({ model: "prices", where: [{ field: "meter_id", value: <bare uuid> }] })`, as `readArchivedPrices` does (`read.ts:2243-2252`).
- `$api.meters.update` is `PUT /meters/:id` with a body (`routes/meters/index.ts:98-127`).
- `$api.meters.usage` is `GET /meters/:id/usage` with query `{ customer_id, period_start, period_end }` (`:159-194`, schema `meter.schema.ts:141-145`).
- `$api.meterEvents.create` has the body `{ external_customer_id, event_name, properties, idempotency_key, timestamp }` (`meter.schema.ts:97-103`).
- An in-process `$api` call does not coerce the query. Verified against the real dist: `period_start: "<ISO string>"` throws `value.toISOString is not a function`. So the lane sends `Date` objects for `period_start`, `period_end` and `timestamp`. It always sends a timestamp (the form's, or the lane clock's), so it never depends on a schema default being applied.
- A duplicate slug fails `meters_slug_idx` (23505). `toDomainError` → `constraintMessage` (`errors.ts:151-176`) turns that into `invalid_input` "Meter with this slug already exists".

---

- [ ] **C1 Contract.**

  **What changes, in this commit:**

  - `contract.ts`: the schemas, ops and codes above.
  - `errors.ts`: the two `DOMAIN_ERROR_STATUS` entries (the map is `Record<DomainErrorCode, number>`).
  - `LANE_COPY`: the two entries.
  - `read.ts`: `SdkMeter` and `toMeterSummary` gain the new fields, and `readMeters` answers `hasMore`. Its reads do not change yet, so the unchanged route keeps answering valid JSON.
  - The UI client, query key, hook and picker, which read the paged answer.

  `LANE_COPY` is `Record<DomainErrorCode, LaneCopy>`, and `check-types` runs `ui/tsconfig.json`, so all of this lands in one commit, as checkout's C1 did.

  Step 1: write `tests/domain-usage-contract.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import {
	decodeMeterListQuery,
	decodeMeterUsageQuery,
	decodeUsageEventListQuery,
	encodeMeterListQuery,
	encodeMeterUsageQuery,
	encodeUsageEventListQuery,
	meterCreateInputSchema,
	meterUpdateInputSchema,
	usageEventCreateInputSchema,
	usageEventIdSchema,
} from "../src/lanes/domain/contract";

const METER_ID = "mtr_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_METER_ID = "mtr_fedcba98-7654-3210-fedc-ba9876543210";
const EVENT_ID = "uev_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_EVENT_ID = "uev_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const SEPT = "2026-09-01T00:00:00.000Z";
const OCT = "2026-10-01T00:00:00.000Z";
const params = (query: string) => new URLSearchParams(query);

describe("usage event ids", () => {
	it("accepts uev_<uuid> and refuses another prefix or a bare uuid", () => {
		expect(usageEventIdSchema.safeParse(EVENT_ID).success).toBe(true);
		for (const id of [
			METER_ID,
			"01234567-89ab-cdef-0123-456789abcdef",
			"uev_nope",
		]) {
			expect(usageEventIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("meter list query", () => {
	it("defaults the limit, holds it to 1..100 and decodes both filters", () => {
		expect(
			decodeMeterListQuery(params("active=false&event_name=api.call")).data,
		).toEqual({ limit: 25, active: false, eventName: "api.call" });
		expect(decodeMeterListQuery(params("limit=100")).data?.limit).toBe(100);
		for (const query of [
			"limit=0",
			"limit=101",
			"limit=ten",
			"active=yes",
			"active=",
			"event_name=",
			`starting_after=${CUSTOMER_ID}`,
		]) {
			expect(decodeMeterListQuery(params(query)).success, query).toBe(false);
		}
	});
	it("refuses both cursors at once", () => {
		const parsed = decodeMeterListQuery(
			params(`starting_after=${METER_ID}&ending_before=${OTHER_METER_ID}`),
		);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: METER_ID,
				active: true,
				eventName: "api.call",
			},
			{ limit: 10, endingBefore: OTHER_METER_ID, active: false },
		]) {
			expect(
				decodeMeterListQuery(params(encodeMeterListQuery(query))).data,
			).toEqual(query);
		}
	});
});

describe("usage event list query", () => {
	it("decodes every filter and refuses a date without a time", () => {
		expect(
			decodeUsageEventListQuery(
				params(
					`customer=${CUSTOMER_ID}&event_name=api.call&from=${SEPT}&to=${OCT}`,
				),
			).data,
		).toEqual({
			limit: 25,
			customer: CUSTOMER_ID,
			eventName: "api.call",
			from: SEPT,
			to: OCT,
		});
		for (const query of [
			"from=2026-09-01",
			"to=yesterday",
			"customer=nope",
			`customer=${METER_ID}`,
			`starting_after=${METER_ID}`,
			"limit=101",
		]) {
			expect(decodeUsageEventListQuery(params(query)).success, query).toBe(
				false,
			);
		}
	});
	it("refuses a window that ends before it starts, and takes a one-instant window", () => {
		expect(
			decodeUsageEventListQuery(params(`from=${OCT}&to=${SEPT}`)).success,
		).toBe(false);
		expect(
			decodeUsageEventListQuery(params(`from=${SEPT}&to=${SEPT}`)).success,
		).toBe(true);
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: EVENT_ID,
				customer: CUSTOMER_ID,
				eventName: "api.call",
				from: SEPT,
				to: OCT,
			},
			{ limit: 10, endingBefore: OTHER_EVENT_ID },
		]) {
			expect(
				decodeUsageEventListQuery(params(encodeUsageEventListQuery(query)))
					.data,
			).toEqual(query);
		}
	});
});

describe("meter usage query", () => {
	it("round-trips one customer and one period", () => {
		const query = { customer: CUSTOMER_ID, start: SEPT, end: OCT };
		expect(
			decodeMeterUsageQuery(params(encodeMeterUsageQuery(query))).data,
		).toEqual(query);
	});
	it("needs a customer and a period that ends after it starts", () => {
		for (const query of [
			`start=${SEPT}&end=${OCT}`,
			`customer=${CUSTOMER_ID}&start=${SEPT}&end=${SEPT}`,
			`customer=${CUSTOMER_ID}&start=${OCT}&end=${SEPT}`,
			`customer=${CUSTOMER_ID}&start=2026-09-01&end=${OCT}`,
			`customer=${CUSTOMER_ID}&start=${SEPT}`,
		]) {
			expect(decodeMeterUsageQuery(params(query)).success, query).toBe(false);
		}
	});
});

describe("meter create body", () => {
	const sum = {
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "SUM",
		aggregationProperty: "quantity",
	};
	it("takes a property for every aggregation but COUNT, and none for COUNT", () => {
		for (const aggregation of [
			"SUM",
			"MAX",
			"LAST_DURING_PERIOD",
			"LAST_EVER",
		]) {
			expect(
				meterCreateInputSchema.safeParse({ ...sum, aggregation }).success,
				aggregation,
			).toBe(true);
		}
		const { aggregationProperty: _property, ...count } = sum;
		expect(
			meterCreateInputSchema.safeParse({ ...count, aggregation: "COUNT" })
				.success,
		).toBe(true);
	});
	it("refuses a slug the sdk refuses and a property on the wrong aggregation", () => {
		const { aggregationProperty: _property, ...propertyless } = sum;
		for (const [label, bad] of [
			["uppercase slug", { ...sum, slug: "API-calls" }],
			["leading dash", { ...sum, slug: "-calls" }],
			["double separator", { ...sum, slug: "api--calls" }],
			["space in slug", { ...sum, slug: "api calls" }],
			["COUNT with a property", { ...sum, aggregation: "COUNT" }],
			["SUM without a property", propertyless],
			["unknown aggregation", { ...sum, aggregation: "AVG" }],
			["blank name", { ...sum, name: "  " }],
			["blank event name", { ...sum, eventName: "" }],
		] as const) {
			expect(meterCreateInputSchema.safeParse(bad).success, label).toBe(false);
		}
	});
});

describe("meter update body", () => {
	it("takes a name, the active flag or both", () => {
		for (const patch of [
			{ name: "API requests" },
			{ active: false },
			{ name: "API requests", active: true },
		]) {
			expect(
				meterUpdateInputSchema.safeParse(patch).success,
				JSON.stringify(patch),
			).toBe(true);
		}
	});
	it("refuses an empty patch and every billing term", () => {
		for (const patch of [
			{},
			{ eventName: "api.request" },
			{ aggregation: "SUM" },
			{ name: "API requests", aggregationProperty: "units" },
			{ name: "" },
			{ active: "false" },
		]) {
			expect(
				meterUpdateInputSchema.safeParse(patch).success,
				JSON.stringify(patch),
			).toBe(false);
		}
	});
});

describe("usage event create body", () => {
	const event = {
		customerId: CUSTOMER_ID,
		eventName: "api.call",
		properties: { quantity: 3, region: "ke" },
		idempotencyKey: "studio-9c1d",
	};
	it("takes flat string and number properties, with or without a timestamp", () => {
		for (const good of [
			event,
			{ ...event, timestamp: "2026-09-29T10:00:00.000Z" },
			{ ...event, properties: {} },
		]) {
			expect(usageEventCreateInputSchema.safeParse(good).success).toBe(true);
		}
	});
	it("refuses a body the lane cannot send or the sdk would refuse", () => {
		const { idempotencyKey: _key, ...keyless } = event;
		for (const [label, bad] of [
			["blank key", { ...event, idempotencyKey: "   " }],
			["no key", keyless],
			["another resource's id as customer", { ...event, customerId: METER_ID }],
			["nested property", { ...event, properties: { quantity: { n: 1 } } }],
			["boolean property", { ...event, properties: { billable: true } }],
			["date-only timestamp", { ...event, timestamp: "2026-09-29" }],
			["blank event name", { ...event, eventName: "" }],
		] as const) {
			expect(usageEventCreateInputSchema.safeParse(bad).success, label).toBe(
				false,
			);
		}
	});
});
```

Step 2: run `bunx vitest run --config ../../vitest.config.ts tests/domain-usage-contract.test.ts`. Expected: FAIL, "does not provide an export named 'decodeMeterListQuery'".

Step 3: write the contract, starting with the doc bullets after L82:

```ts
 * - `unknown_meter`: no such meter. A malformed id shares the verdict, as
 *   with every other `unknown_<resource>`.
 * - `customer_has_no_external_id`: a usage event names its customer by
 *   external id, and the chosen customer has none.
```

Codes after L116: `"unknown_meter",` and `"customer_has_no_external_id",`. Replace L1284-1305:

```ts
/**
 * A meter as its list, its detail and the usage-based price form show it.
 * `aggregation` stays a plain string: the price form copies it, nothing
 * branches on it. `aggregationProperty` is null for COUNT.
 */
export const meterSummarySchema = z.object({
	id: z.string(),
	name: z.string(),
	slug: z.string(),
	eventName: z.string(),
	aggregation: z.string(),
	aggregationProperty: z.string().nullable(),
	active: z.boolean(),
	createdAt: z.string(),
});
export type MeterSummary = z.infer<typeof meterSummarySchema>;

/** What `GET …/meters` answers. */
export const meterListSchema = z.object({
	data: z.array(meterSummarySchema),
	hasMore: z.boolean(),
});
export type MeterList = z.infer<typeof meterListSchema>;
```

After `CheckoutSessionCreateInput` (L2375-2377), add the block. The list queries copy `productListQuerySchema`/`encodeProductListQuery`/`decodeProductListQuery` (L1200-1256), including `activeParam` (L990):

```ts
/**
 * An instant with its offset. The SDK filters and bills on instants, so a
 * bare date would leave the time zone to whoever parses it.
 */
const isoInstantSchema = z.iso.datetime({ offset: true });

/** `UsageAggregation` in `@senly/shared`: how a meter adds up its events. */
export const meterAggregationSchema = z.enum([
	"COUNT",
	"SUM",
	"MAX",
	"LAST_DURING_PERIOD",
	"LAST_EVER",
]);
export type MeterAggregation = z.infer<typeof meterAggregationSchema>;

/** The meters list's query: the adapter's two filters. */
export const meterListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: meterIdSchema.optional(),
		endingBefore: meterIdSchema.optional(),
		active: z.boolean().optional(),
		eventName: z.string().trim().min(1).max(255).optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	);
/** The parsed query the lane runs: `limit` resolved to its default. */
export type MeterListQuery = z.infer<typeof meterListQuerySchema>;
/** The query a caller supplies: every field optional. */
export type MeterListQueryInput = z.input<typeof meterListQuerySchema>;

/** Serialize a meters list query into the query string it accepts. */
export const encodeMeterListQuery = (query: MeterListQueryInput): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.active !== undefined) params.set("active", String(query.active));
	if (query.eventName !== undefined) params.set("event_name", query.eventName);
	return params.toString();
};

/** Parse the query string produced by {@link encodeMeterListQuery}. */
export const decodeMeterListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterListQuery> => {
	const limit = params.get("limit");
	const active = params.get("active");
	return meterListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		active: active === null ? undefined : activeParam(active),
		eventName: params.get("event_name") ?? undefined,
	});
};

/** A usage event's public id, {@link customerIdSchema}'s verdict for `uev_`. */
export const usageEventIdSchema = z
	.string()
	.regex(
		/^uev_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		"Expected a usage event id of the form uev_<uuid>",
	);

/**
 * A usage event as a row shows it. `customerId` is null only for an event
 * whose customer row is gone. A property that is neither a string nor a
 * number arrives as its JSON text, so every cell holds one value.
 */
export const usageEventSummarySchema = z.object({
	id: usageEventIdSchema,
	customerId: z.string().nullable(),
	customerName: z.string().nullable(),
	externalCustomerId: z.string(),
	eventName: z.string(),
	properties: z.record(z.string(), z.union([z.string(), z.number()])),
	timestamp: z.string(),
	createdAt: z.string(),
});
export type UsageEventSummary = z.infer<typeof usageEventSummarySchema>;

/** What `GET …/usage-events` answers, newest event time first. */
export const usageEventListSchema = z.object({
	data: z.array(usageEventSummarySchema),
	hasMore: z.boolean(),
});
export type UsageEventList = z.infer<typeof usageEventListSchema>;

/** The usage events list's query. `from` and `to` bound the event time, inclusive. */
export const usageEventListQuerySchema = z
	.object({
		limit: z
			.number()
			.int()
			.min(1)
			.max(DOMAIN_LIST_LIMIT_MAX)
			.default(DOMAIN_LIST_LIMIT_DEFAULT),
		startingAfter: usageEventIdSchema.optional(),
		endingBefore: usageEventIdSchema.optional(),
		customer: customerIdSchema.optional(),
		eventName: z.string().trim().min(1).max(255).optional(),
		from: isoInstantSchema.optional(),
		to: isoInstantSchema.optional(),
	})
	.refine(
		(query) =>
			query.startingAfter === undefined || query.endingBefore === undefined,
		{ message: "startingAfter and endingBefore are mutually exclusive" },
	)
	.refine(
		(query) =>
			query.from === undefined ||
			query.to === undefined ||
			Date.parse(query.from) <= Date.parse(query.to),
		{ message: "from must not be after to", path: ["to"] },
	);
export type UsageEventListQuery = z.infer<typeof usageEventListQuerySchema>;
export type UsageEventListQueryInput = z.input<
	typeof usageEventListQuerySchema
>;

/** Serialize a usage events list query into the query string it accepts. */
export const encodeUsageEventListQuery = (
	query: UsageEventListQueryInput,
): string => {
	const params = new URLSearchParams();
	if (query.limit !== undefined) params.set("limit", String(query.limit));
	if (query.startingAfter !== undefined) {
		params.set("starting_after", query.startingAfter);
	}
	if (query.endingBefore !== undefined) {
		params.set("ending_before", query.endingBefore);
	}
	if (query.customer !== undefined) params.set("customer", query.customer);
	if (query.eventName !== undefined) params.set("event_name", query.eventName);
	if (query.from !== undefined) params.set("from", query.from);
	if (query.to !== undefined) params.set("to", query.to);
	return params.toString();
};

/** Parse the query string produced by {@link encodeUsageEventListQuery}. */
export const decodeUsageEventListQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<UsageEventListQuery> => {
	const limit = params.get("limit");
	return usageEventListQuerySchema.safeParse({
		// An unparseable limit stays a NaN so the schema rejects it, rather
		// than silently falling back to the default.
		limit: limit === null ? undefined : Number(limit),
		startingAfter: params.get("starting_after") ?? undefined,
		endingBefore: params.get("ending_before") ?? undefined,
		customer: params.get("customer") ?? undefined,
		eventName: params.get("event_name") ?? undefined,
		from: params.get("from") ?? undefined,
		to: params.get("to") ?? undefined,
	});
};

/**
 * What `GET …/meters/<id>` answers. `filter` is the meter's event filter as
 * stored, null when it has none. `prices` are every price on the meter,
 * archived ones too, newest first, capped at {@link DOMAIN_LIST_LIMIT_MAX};
 * `recentEvents` are the newest {@link DETAIL_RELATED_LIMIT} events with the
 * meter's event name.
 */
export const meterDetailSchema = z.object({
	meter: meterSummarySchema,
	filter: z.unknown(),
	updatedAt: z.string().nullable(),
	prices: z.array(priceListRowSchema),
	recentEvents: z.array(usageEventSummarySchema),
});
export type MeterDetail = z.infer<typeof meterDetailSchema>;

/** One customer over one period: the SDK computes usage per call. */
export const meterUsageQuerySchema = z
	.object({
		customer: customerIdSchema,
		start: isoInstantSchema,
		end: isoInstantSchema,
	})
	.refine((query) => Date.parse(query.start) < Date.parse(query.end), {
		message: "end must be after start",
		path: ["end"],
	});
export type MeterUsageQuery = z.infer<typeof meterUsageQuerySchema>;

/** Serialize a usage query into the query string it accepts. */
export const encodeMeterUsageQuery = (query: MeterUsageQuery): string =>
	new URLSearchParams({
		customer: query.customer,
		start: query.start,
		end: query.end,
	}).toString();

/** Parse the query string produced by {@link encodeMeterUsageQuery}. */
export const decodeMeterUsageQuery = (
	params: URLSearchParams,
): z.ZodSafeParseResult<MeterUsageQuery> =>
	meterUsageQuerySchema.safeParse({
		customer: params.get("customer") ?? undefined,
		start: params.get("start") ?? undefined,
		end: params.get("end") ?? undefined,
	});

/**
 * What `GET …/meters/<id>/usage` answers: the SDK's `measured_usage`,
 * `available_credits` and `billable_usage`, in the meter's own units.
 */
export const meterUsageSchema = z.object({
	meterId: z.string(),
	customerId: z.string(),
	periodStart: z.string(),
	periodEnd: z.string(),
	measured: z.number().int(),
	credited: z.number().int(),
	billable: z.number().int(),
});
export type MeterUsage = z.infer<typeof meterUsageSchema>;

/**
 * A new meter, without a filter. The slug rule and the COUNT rule are the
 * SDK's (`meterCreateSchema`), checked here so the form can name the field.
 */
export const meterCreateInputSchema = z
	.object({
		name: z.string().trim().min(1).max(255),
		slug: z
			.string()
			.min(1)
			.max(255)
			.regex(
				/^[a-z0-9]+(?:[_-][a-z0-9]+)*$/,
				"Use lowercase letters and digits, joined by single - or _",
			),
		eventName: z.string().trim().min(1).max(255),
		aggregation: meterAggregationSchema,
		aggregationProperty: z.string().trim().min(1).max(255).optional(),
	})
	.refine(
		(input) =>
			input.aggregation === "COUNT"
				? input.aggregationProperty === undefined
				: input.aggregationProperty !== undefined,
		{
			message:
				"COUNT takes no aggregation property; every other aggregation needs one",
			path: ["aggregationProperty"],
		},
	);
export type MeterCreateInput = z.input<typeof meterCreateInputSchema>;

/**
 * Name and active only. A billing term sent here is refused, not dropped:
 * changing one would silently change how every price on the meter bills.
 */
export const meterUpdateInputSchema = z
	.strictObject({
		name: z.string().trim().min(1).max(255).optional(),
		active: z.boolean().optional(),
	})
	.refine((input) => input.name !== undefined || input.active !== undefined, {
		message: "Send a name, the active flag or both",
	});
export type MeterUpdateInput = z.input<typeof meterUpdateInputSchema>;

/**
 * A usage event to record. `idempotencyKey` is minted by the UI, so a
 * double submit records one event; the lane reads the customer's external
 * id, which is how the SDK finds the customer.
 */
export const usageEventCreateInputSchema = z.object({
	customerId: customerIdSchema,
	eventName: z.string().trim().min(1).max(255),
	properties: z.record(z.string().min(1), z.union([z.string(), z.number()])),
	timestamp: isoInstantSchema.optional(),
	idempotencyKey: z.string().trim().min(1).max(255),
});
export type UsageEventCreateInput = z.input<typeof usageEventCreateInputSchema>;
```

Next, the ops. After `"meters.list",` (L2413), add `"meters.get", "meters.create", "meters.update", "meters.usage", "usage_events.list", "usage_events.create",`.

In `errors.ts`, add after L32:

```ts
	unknown_meter: 404,
```

and after `proration_credit_not_supported: 400,` (L52):

```ts
	// The payload names a customer the SDK cannot address an event to; another
	// customer, or an external id on this one, fixes it.
	customer_has_no_external_id: 400,
```

In `ui/src/lib/domain-errors.ts`, add after the `checkout_create_in_progress` entry (L93-96):

```ts
	unknown_meter: {
		title: "No such meter",
		body: "This instance has no meter with that id; it may belong to another environment. Check the id, or find the meter in the list.",
	},
	customer_has_no_external_id: {
		title: "This customer has no external ID",
		body: "Usage events find their customer by external ID. Give this customer one, or record the event for a customer that has one.",
	},
```

In `read.ts`, replace `SdkMeter` (L405-413):

```ts
/** A meter as the SDK returns it. Timestamps are unix seconds. */
export type SdkMeter = {
	id: string;
	name: string;
	slug: string;
	event_name: string;
	filter: unknown;
	aggregation: string;
	aggregation_property: string | null;
	active: boolean;
	created_at: number;
	updated_at: number | null;
};
```

Replace `toMeterSummary` (L1078-1084):

```ts
export const toMeterSummary = (meter: SdkMeter): MeterSummary => ({
	id: meter.id,
	name: meter.name,
	slug: meter.slug,
	eventName: meter.event_name,
	aggregation: meter.aggregation,
	aggregationProperty: meter.aggregation_property,
	active: meter.active,
	createdAt: isoFromUnix(meter.created_at),
});
```

Change `readMeters` L2384 to `return { data: page.data.map(toMeterSummary), hasMore: page.has_more };`.

UI changes:

- `domain-client.ts`:
  - Add `encodeMeterListQuery,` after L23 and `MeterListQueryInput,` after `MeterList,` (L99).
  - Replace L262-263 with `/** A page of meters, filtered by status and event name. */ listMeters(query: MeterListQueryInput, signal?: AbortSignal): Promise<MeterList>;`.
  - Replace L676-677, copying `listDiscounts` L678-685:

```ts
		listMeters: (query, signal) => {
			const encoded = encodeMeterListQuery(query);
			return request(
				`${DOMAIN_LANE_BASE}/meters${encoded === "" ? "" : `?${encoded}`}`,
				meterListSchema,
				signal,
			);
		},
```

- `queries.ts`:
  - L243 becomes a key with the query, `meters: (clientId: string, query: MeterListQueryInput): unknown[] => ["domain", clientId, "meters", query],`. Import `MeterListQueryInput` beside `MeterList` (L56).
  - Replace `useMeterList` (L768-776) with `useDiscountList`'s shape (L837-847):

```ts
export const useMeterList = (
	client: DomainClient,
	query: MeterListQueryInput,
): UseQueryResult<MeterList, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.meters(client.id, query),
		queryFn: ({ signal }) => client.listMeters(query, signal),
		placeholderData: keepPreviousData,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});
```

- `meter-picker.tsx`:
  - Import `DOMAIN_LIST_LIMIT_MAX` beside `MeterSummary` (L12).
  - Add `const PICKER_QUERY = { active: true, limit: DOMAIN_LIST_LIMIT_MAX } as const;` after `NO_METERS`.
  - L43 becomes `const meters = useMeterList(client, PICKER_QUERY);`.
  - The doc comment at L21-23 says: "picked from the first page of the instance's active meters, the lane's page ceiling. An instance runs a handful of meters, so the filtering is the combobox's own, over the meter's name."
  - Leave `NO_METERS` alone; D rewords it once New meter exists.

Tests to update:

- `ui/tests/prices-page.test.ts:237-251` becomes:

```ts
it("reads the active meters as one page", async () => {
	const meter = {
		id: "mtr_40040000-0000-4000-8000-000000000001",
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "SUM",
		aggregationProperty: "quantity",
		active: true,
		createdAt: "2026-09-01T09:00:00.000Z",
	};
	const calls = stubFetch(answer({ data: [meter], hasMore: false }));
	const client = createDomainClient(CONNECTOR, PAIRING);

	await expect(
		client.listMeters({ active: true, limit: 100 }),
	).resolves.toEqual({ data: [meter], hasMore: false });
	const [url] = onlyCall(calls);
	expect(url).toBe(
		"http://127.0.0.1:4983/api/studio/domain/meters?limit=100&active=true",
	);
});
```

- `ui/tests/price-form.test.ts:634-640`: the meter literal gains `aggregationProperty: "quantity", active: true, createdAt: "2026-09-01T09:00:00.000Z",`.
- `tests/domain-reads-catalog.test.ts:644-650`: the expected meter gains `aggregationProperty: null, active: true, createdAt: expect.any(String),`. It is a COUNT meter.

Also create `tests/domain-usage-mapping.test.ts` with the `toMeterSummary` case. C2 and C3 append to it.

```ts
/**
 * The usage lane's own decisions, pure: the shapes it maps, the reads each
 * surface makes, and which lane code each SDK refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toMeterDomainError,
} from "../src/lanes/domain/errors";
import {
	readMeterDetail,
	readMeters,
	readUsageEvents,
	toMeterSummary,
	toUsageEventSummary,
} from "../src/lanes/domain/read";
import type {
	DomainContext,
	SdkMeter,
	SdkUsageEvent,
} from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;
const METER: SdkMeter = {
	id: "mtr_0199a0a0-0000-7000-8000-000000000040",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	created_at: CREATED,
	updated_at: CREATED + 60,
};

describe("toMeterSummary", () => {
	it("carries the property and status and turns seconds into ISO strings", () => {
		expect(toMeterSummary(METER)).toEqual({
			id: METER.id,
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
			active: true,
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});
});
```

Until C2 and C3 land, keep only the imports this commit's case uses (`describe`, `expect`, `it`, `toMeterSummary`, `SdkMeter`). Each later step adds its own imports.

Step 4: run `bunx vitest run --config ../../vitest.config.ts tests/domain-usage-contract.test.ts tests/domain-usage-mapping.test.ts ui/tests/prices-page.test.ts ui/tests/price-form.test.ts`. Expected: PASS. Then run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-catalog.test.ts\n' | newgrp docker`. Expected: PASS with 0 skipped. Then run `cd packages/studio && bun run check-types`. Expected: exit 0.

Step 5: `bunx oxlint packages/studio`, then `bunx oxfmt` on the touched files. Commit it alone as `feat(studio): add the usage shapes to the domain lane contract`, with the body: "The lane and the pages are built separately against this contract, so the meter and usage event shapes, ops and error codes land first, each code with its status and UI copy. The meter list becomes a page, and the price form's picker asks for the active ones." Send the sha to the orchestrator; D branches from it.

- [ ] **C2 Errors.** Add after L333 of `errors.ts`, following `CHECKOUT_SESSION_ERROR_CODES` L316-333:

```ts
/**
 * A missing meter keeps its own 404. An event's unknown customer or unmatched
 * event name is the payload's fault, not a missing meter, so both are 400s.
 */
export const METER_ERROR_CODES: Readonly<Record<string, DomainErrorCode>> = {
	METER_NOT_FOUND: "unknown_meter",
	CUSTOMER_NOT_FOUND: "invalid_input",
	NO_ACTIVE_METER: "invalid_input",
};

/** Translate a meter or usage event call's rejection into the meter codes. */
export const toMeterDomainError = (cause: unknown): StudioDomainError =>
	recodeBySdkCode(cause, METER_ERROR_CODES);
```

Append to `domain-usage-mapping.test.ts`. `refusal` and the `afterEach` are copied from `domain-checkout-mapping.test.ts:242-255`:

```ts
/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toMeterDomainError", () => {
	it("re-codes each meter refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "METER_NOT_FOUND", "unknown_meter", 404],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[400, "NO_ACTIVE_METER", "invalid_input", 400],
			[400, "VALIDATION_ERROR", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toMeterDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});
	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toMeterDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});
```

Run the mapping file. Expected: FAIL, "does not provide an export named 'toMeterDomainError'". Implement, then run it again. Expected: PASS. Commit as `feat(studio): translate meter and usage event refusals into lane codes`, with the body: "The SDK answers a missing meter 404 and an event it cannot place 404 or 400; the page needs the first as a missing meter and the others as a fixable payload, not as a missing customer."

- [ ] **C3 Reads.** In `read.ts`, add these types after `CheckoutPrice` (L213-218):

```ts
/** A usage event as the SDK returns it. Timestamps are unix seconds. */
export type SdkUsageEvent = {
	id: string;
	external_customer_id: string;
	customer_id: string | null;
	event_name: string;
	properties: Record<string, unknown>;
	idempotency_key: string;
	timestamp: number;
	created_at: number;
};

/** The filters the SDK's `listUsageEvents` accepts; ids are public ids. */
export type UsageEventFilter = {
	customer_id?: string;
	event_name?: string;
	timestamp_gte?: Date;
	timestamp_lte?: Date;
};

/** What recording a usage event needs from its customer. */
export type UsageCustomer = { name: string | null; externalId: string | null };
```

`DomainContext.internalAdapter`:

- Change `listMeters`' `where` at L770 to `{ active?: boolean; event_name?: string }`.
- Add after L810:

```ts
		listUsageEvents(
			limit?: number,
			startingAfter?: string,
			endingBefore?: string,
			where?: UsageEventFilter,
		): Promise<SdkList<SdkUsageEvent>>;
```

Delete `METER_PICKER_LIMIT` (L1963-1968). Replace `readMeters` (L2376-2385):

```ts
/** One page of meters, filtered and cursor-walked by the SDK. */
export const readMeters = async (
	ctx: DomainContext,
	query: MeterListQuery,
): Promise<MeterList> => {
	const where: { active?: boolean; event_name?: string } = {};
	if (query.active !== undefined) where.active = query.active;
	if (query.eventName !== undefined) where.event_name = query.eventName;

	const page = await ctx.internalAdapter.listMeters(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	return { data: page.data.map(toMeterSummary), hasMore: page.has_more };
};
```

Append after `readCheckoutSessionDetail`:

```ts
/**
 * JSON that is neither a string nor a number becomes its JSON text, so each
 * property is one value in one cell and nothing is dropped.
 */
const propertyValue = (value: unknown): string | number =>
	typeof value === "string" || typeof value === "number"
		? value
		: JSON.stringify(value);

export const toUsageEventSummary = (
	event: SdkUsageEvent,
	customerName: string | null,
): UsageEventSummary => ({
	id: event.id,
	customerId: event.customer_id,
	customerName,
	externalCustomerId: event.external_customer_id,
	eventName: event.event_name,
	properties: Object.fromEntries(
		Object.entries(event.properties).map(([key, value]) => [
			key,
			propertyValue(value),
		]),
	),
	timestamp: isoFromUnix(event.timestamp),
	createdAt: isoFromUnix(event.created_at),
});

/** Events as rows, their customers named with one read a page. */
const toUsageEventSummaries = async (
	ctx: DomainContext,
	events: SdkUsageEvent[],
): Promise<UsageEventSummary[]> => {
	const names = await readCustomerNames(
		ctx,
		events.flatMap((event) =>
			event.customer_id === null ? [] : [event.customer_id],
		),
	);
	return events.map((event) =>
		toUsageEventSummary(
			event,
			event.customer_id === null
				? null
				: (names.get(event.customer_id) ?? null),
		),
	);
};

/** One page of usage events, newest event time first, filtered by the SDK. */
export const readUsageEvents = async (
	ctx: DomainContext,
	query: UsageEventListQuery,
): Promise<UsageEventList> => {
	const where: UsageEventFilter = {};
	if (query.customer !== undefined) where.customer_id = query.customer;
	if (query.eventName !== undefined) where.event_name = query.eventName;
	if (query.from !== undefined) where.timestamp_gte = new Date(query.from);
	if (query.to !== undefined) where.timestamp_lte = new Date(query.to);

	const page = await ctx.internalAdapter.listUsageEvents(
		query.limit,
		query.startingAfter,
		query.endingBefore,
		where,
	);
	return {
		data: await toUsageEventSummaries(ctx, page.data),
		hasMore: page.has_more,
	};
};

/**
 * The meter `meterId` names. A malformed id is refused here, as
 * {@link findSubscription} does.
 */
const findMeter = async (
	ctx: DomainContext,
	meterId: string,
): Promise<SdkMeter> => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
	const meter = await ctx.internalAdapter.findMeterById(
		meterId.slice(METER_ID_PREFIX.length),
	);
	if (meter === null) {
		throw new StudioDomainError(
			"unknown_meter",
			`no meter "${meterId}" on this instance.`,
		);
	}
	return meter;
};

/**
 * One meter with the prices that bill it and its newest events. No adapter
 * finder reads prices by meter, so they come from the rows, archived ones
 * included: a retired price still billed through this meter once.
 */
export const readMeterDetail = async (
	ctx: DomainContext,
	meterId: string,
): Promise<MeterDetail> => {
	const meter = await findMeter(ctx, meterId);
	const [priceRows, events] = await Promise.all([
		ctx.adapter.findMany({
			model: "prices",
			where: [
				{ field: "meter_id", value: meterId.slice(METER_ID_PREFIX.length) },
			],
			limit: DOMAIN_LIST_LIMIT_MAX,
			sortBy: { field: "id", direction: "desc" },
		}),
		ctx.internalAdapter.listUsageEvents(
			DETAIL_RELATED_LIMIT,
			undefined,
			undefined,
			{ event_name: meter.event_name },
		),
	]);
	// SAFETY: `prices` columns as the Senly schema declares them; the
	// narrowing only re-attaches what the generated row types erase (see
	// {@link PriceRow}).
	const prices = (priceRows as PriceRow[]).map(priceFromRow);
	const [priceList, recentEvents] = await Promise.all([
		toPriceListRows(ctx, prices),
		toUsageEventSummaries(ctx, events.data),
	]);
	return {
		meter: toMeterSummary(meter),
		filter: meter.filter ?? null,
		updatedAt: isoOrNull(meter.updated_at),
		prices: priceList,
		recentEvents,
	};
};

/**
 * The customer a usage event is recorded for, or null when no live customer
 * has that id. A malformed id is no customer either.
 */
export const readUsageCustomer = async (
	ctx: DomainContext,
	customerId: string,
): Promise<UsageCustomer | null> => {
	if (!customerIdSchema.safeParse(customerId).success) return null;
	const customer = await ctx.internalAdapter.findCustomerById(
		customerId.slice(CUSTOMER_ID_PREFIX.length),
	);
	return customer === null
		? null
		: { name: customerDisplayName(customer), externalId: customer.external_id };
};
```

Imports in `read.ts`:

- Add `meterIdSchema` to the value import (L11-31).
- Add `MeterDetail`, `MeterListQuery`, `UsageEventList`, `UsageEventListQuery` and `UsageEventSummary` to the type import (L32-108).

Lane wiring in `index.ts`:

- `DomainLane`: replace L308-309 with:

```ts
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listMeters(query: MeterListQueryInput): Promise<MeterList>;
	/** Rejects with `unknown_meter` when the id resolves to nothing. */
	getMeter(meterId: string): Promise<MeterDetail>;
```

    and, before L392, add:

```ts
	/** Validates and defaults its own query, like {@link listCustomers}. */
	listUsageEvents(query: UsageEventListQueryInput): Promise<UsageEventList>;
```

- Replace lane L666, copying `listCheckoutSessions` L747-758:

```ts
		listMeters: (query) => {
			const parsed = meterListQuerySchema.safeParse(query);
			if (!parsed.success) {
				return Promise.reject(
					invalidQuery(parsed.error, "the meter query could not be parsed."),
				);
			}
			return run((ctx) => readMeters(ctx, parsed.data));
		},
		getMeter: (meterId) => run((ctx) => readMeterDetail(ctx, meterId)),
```

- After L764, add `listUsageEvents`, the same shape with `usageEventListQuerySchema`, `"the usage event query could not be parsed."` and `readUsageEvents(ctx, parsed.data)`.
- The `meters.list` route (L1216) becomes `handle: (url) => listing(decodeMeterListQuery, url, "the meter query could not be parsed.", (query) => lane.listMeters(query)),`.
- Imports: `decodeMeterListQuery`, `meterListQuerySchema` and `usageEventListQuerySchema` in L13-41; `MeterDetail`, `MeterListQueryInput`, `UsageEventList` and `UsageEventListQueryInput` in L42-98; `readMeterDetail` and `readUsageEvents` in L104-136.

Existing tests to update:

- `tests/domain-routes-catalog.test.ts:268`: the meter case's `args: []` becomes `args: [{ limit: 25 }]`.
- `tests/domain-reads-catalog.test.ts:683`: `readMeters(ctx)` becomes `readMeters(ctx, { limit: 100, active: true })`.

Append to `domain-usage-mapping.test.ts`:

```ts
const EVENT: SdkUsageEvent = {
	id: "uev_0199a0a0-0000-7000-8000-000000000041",
	external_customer_id: "ada-ext",
	customer_id: "cus_0199a0a0-0000-7000-8000-000000000042",
	event_name: "api.call",
	properties: { quantity: 3, region: "ke", tags: ["a"], billable: true },
	idempotency_key: "k1",
	timestamp: CREATED + 30,
	created_at: CREATED + 31,
};
const ADA = {
	id: EVENT.customer_id,
	email: "ada@example.com",
	phone_number: null,
	first_name: "Ada",
	last_name: "Lovelace",
	external_id: "ada-ext",
	created_at: CREATED,
};
const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-00000000000c";
const priceRow = {
	id: "0199a0a0-0000-7000-8000-00000000000d",
	product_id: PRODUCT_ID.slice(5),
	unit_amount: 0,
	currency: "KES",
	type: "METERED",
	model: "PER_UNIT",
	billing_interval: "MONTH",
	billing_interval_count: 1,
	active: true,
	archived_at: null,
	created_at: new Date(CREATED * 1000),
};

describe("toUsageEventSummary", () => {
	it("keeps strings and numbers and writes any other property as its JSON", () => {
		expect(toUsageEventSummary(EVENT, "Ada Lovelace")).toEqual({
			id: EVENT.id,
			customerId: EVENT.customer_id,
			customerName: "Ada Lovelace",
			externalCustomerId: "ada-ext",
			eventName: "api.call",
			properties: {
				quantity: 3,
				region: "ke",
				tags: '["a"]',
				billable: "true",
			},
			timestamp: "2023-11-14T22:13:50.000Z",
			createdAt: "2023-11-14T22:13:51.000Z",
		});
	});
});

describe("readMeters", () => {
	it("hands both filters and the cursor to the finder and keeps its verdict on more", async () => {
		const listed: unknown[][] = [];
		// SAFETY: readMeters reaches only this member.
		const ctx = {
			internalAdapter: {
				listMeters: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [METER], has_more: true };
				},
			},
		} as unknown as DomainContext;
		expect(
			await readMeters(ctx, {
				limit: 50,
				endingBefore: METER.id,
				active: false,
				eventName: "api.call",
			}),
		).toEqual({ data: [toMeterSummary(METER)], hasMore: true });
		await readMeters(ctx, { limit: 25 });
		expect(listed).toEqual([
			[50, undefined, METER.id, { active: false, event_name: "api.call" }],
			[25, undefined, undefined, {}],
		]);
	});
});

describe("readUsageEvents", () => {
	it("turns the window into Date bounds and names each customer once a page", async () => {
		const listed: unknown[][] = [];
		const customerReads: unknown[] = [];
		const orphan = {
			...EVENT,
			id: "uev_0199a0a0-0000-7000-8000-000000000043",
			customer_id: null,
		};
		// SAFETY: readUsageEvents reaches only these members.
		const ctx = {
			internalAdapter: {
				listUsageEvents: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [EVENT, EVENT, orphan], has_more: false };
				},
				findCustomersByIds: async (ids: string[]) => {
					customerReads.push(ids);
					return [ADA];
				},
			},
		} as unknown as DomainContext;
		const page = await readUsageEvents(ctx, {
			limit: 25,
			customer: EVENT.customer_id ?? "",
			eventName: "api.call",
			from: "2026-09-01T00:00:00.000Z",
			to: "2026-09-30T00:00:00.000Z",
		});
		expect(listed).toEqual([
			[
				25,
				undefined,
				undefined,
				{
					customer_id: EVENT.customer_id,
					event_name: "api.call",
					timestamp_gte: new Date("2026-09-01T00:00:00.000Z"),
					timestamp_lte: new Date("2026-09-30T00:00:00.000Z"),
				},
			],
		]);
		expect(customerReads).toEqual([[EVENT.customer_id?.slice(4)]]);
		expect(page.data.map((row) => row.customerName)).toEqual([
			"Ada Lovelace",
			"Ada Lovelace",
			null,
		]);
		expect(page.hasMore).toBe(false);
	});
});

describe("readMeterDetail", () => {
	const detailContext = (meter: SdkMeter | null) => {
		const reads: unknown[][] = [];
		// SAFETY: the detail reaches only these members.
		const ctx = {
			adapter: {
				findMany: async (query: {
					where: unknown;
					limit: number;
					sortBy: unknown;
				}) => {
					reads.push(["prices", query.where, query.limit, query.sortBy]);
					return [priceRow];
				},
			},
			internalAdapter: {
				findMeterById: async (id: string) => {
					reads.push(["meter", id]);
					return meter;
				},
				listUsageEvents: async (...args: unknown[]) => {
					reads.push(["events", ...args]);
					return { data: [EVENT], has_more: true };
				},
				findProductsByIds: async (ids: string[]) => {
					reads.push(["products", ids]);
					return [{ id: PRODUCT_ID, name: "API", default_price: null }];
				},
				findCustomersByIds: async (ids: string[]) => {
					reads.push(["customers", ids]);
					return [ADA];
				},
			},
		} as unknown as DomainContext;
		return { ctx, reads };
	};

	it("reads the meter, its prices by meter_id, and its newest events by event name", async () => {
		const { ctx, reads } = detailContext(METER);
		const detail = await readMeterDetail(ctx, METER.id);
		expect(reads).toEqual([
			["meter", METER.id.slice(4)],
			[
				"prices",
				[{ field: "meter_id", value: METER.id.slice(4) }],
				100,
				{ field: "id", direction: "desc" },
			],
			["events", 10, undefined, undefined, { event_name: "api.call" }],
			["products", [PRODUCT_ID]],
			["customers", [EVENT.customer_id?.slice(4)]],
		]);
		expect(detail).toEqual({
			meter: toMeterSummary(METER),
			filter: null,
			updatedAt: "2023-11-14T22:14:20.000Z",
			prices: [
				{
					id: "price_0199a0a0-0000-7000-8000-00000000000d",
					productId: PRODUCT_ID,
					unitAmount: 0,
					currency: "KES",
					type: "METERED",
					model: "PER_UNIT",
					billingInterval: "MONTH",
					billingIntervalCount: 1,
					active: true,
					archivedAt: null,
					isDefault: false,
					createdAt: "2023-11-14T22:13:20.000Z",
					productName: "API",
				},
			],
			recentEvents: [toUsageEventSummary(EVENT, "Ada Lovelace")],
		});
	});
	it("answers unknown_meter for a malformed id before any read, and for a missing one", async () => {
		const malformed = detailContext(METER);
		await expect(
			readMeterDetail(malformed.ctx, "mtr_nope"),
		).rejects.toMatchObject({ code: "unknown_meter" });
		expect(malformed.reads).toEqual([]);

		const missing = detailContext(null);
		await expect(readMeterDetail(missing.ctx, METER.id)).rejects.toMatchObject({
			code: "unknown_meter",
		});
		expect(missing.reads).toEqual([["meter", METER.id.slice(4)]]);
	});
});
```

Run the mapping file and `tests/domain-routes-catalog.test.ts`. Expected: FAIL, missing exports `readMeterDetail`, `readUsageEvents` and `toUsageEventSummary`; the catalog meter case gets `args: []`. Implement, then run both again. Expected: PASS. Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-reads-catalog.test.ts\n' | newgrp docker`. Expected: PASS, 0 skipped. Run `bun run check-types`. Commit as `feat(studio): read meters and usage events through the domain lane`, with the body: "The meter list pages and filters like every other list. The detail reads its prices from the rows, archived ones included, because no finder reads prices by meter and a retired price still billed through it."

- [ ] **C4 Writes and usage.**

  `write.ts` types:

  - `DomainWriteCallable`'s context (L89-93) gains `query?: Record<string, unknown>;`. better-call's `UserInputContext` takes a `query`, so `launch.ts:128`'s `$api?: DomainWriteCallables` still fits.
  - After `checkout` (L142-147), `DomainWriteCallables` gains:

```ts
meters: {
	create: DomainWriteCallable;
	update: DomainWriteCallable;
	usage: DomainWriteCallable;
}
meterEvents: {
	create: DomainWriteCallable;
}
```

Append to `write.ts`. `meterCall` copies `checkoutCall` (L1311-1327) without the id check, `requireMeterId` copies `requireCheckoutSessionId` (L1298-1305), `meterFrom` copies `priceFrom` (L485), and `sdkMeterUsageSchema` follows `sdkSubscriptionRowSchema` (L1056):

```ts
/** Run one meter or usage event callable and translate its refusal. */
const meterCall = async (call: () => Promise<unknown>): Promise<unknown> => {
	try {
		return await call();
	} catch (error) {
		throw toMeterDomainError(error);
	}
};

/**
 * The meter routes read `:id` unchecked, so a malformed id gets the verdict
 * a missing meter gets rather than reaching a uuid comparison.
 */
const requireMeterId = (meterId: string): void => {
	if (!meterIdSchema.safeParse(meterId).success) {
		throw new StudioDomainError(
			"unknown_meter",
			`"${meterId}" is not a meter id.`,
		);
	}
};

/** Guards against a route answering something that is not a meter. */
const meterFrom = (value: unknown): SdkMeter => {
	if (
		!hasId(value) ||
		!("event_name" in value) ||
		typeof value.event_name !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a meter write with something that is not a meter.",
		);
	}
	// SAFETY: validated by the route against the version's meter response
	// schema before it was returned; `id` and `event_name` are checked above.
	return value as unknown as SdkMeter;
};

/** Guards against a route answering something that is not a usage event. */
const usageEventFrom = (value: unknown): SdkUsageEvent => {
	if (
		!hasId(value) ||
		!("external_customer_id" in value) ||
		typeof value.external_customer_id !== "string"
	) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a usage event write with something that is not a usage event.",
		);
	}
	// SAFETY: validated by the route against the version's meter event
	// response schema; `id` and `external_customer_id` are checked above.
	return value as unknown as SdkUsageEvent;
};

const sdkMeterUsageSchema = z.object({
	meter_id: z.string(),
	customer_id: z.string(),
	period_start: z.number(),
	period_end: z.number(),
	measured_usage: z.number(),
	available_credits: z.number(),
	billable_usage: z.number(),
});

/** Create a meter with no filter. Its answer is the whole meter, so no read follows. */
export const createMeter = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<MeterSummary> => {
	const parsed = meterCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, slug, eventName, aggregation, aggregationProperty } =
		parsed.data;
	const answer = await meterCall(() =>
		api.meters.create({
			body: {
				name,
				slug,
				event_name: eventName,
				aggregation,
				...(aggregationProperty === undefined
					? {}
					: { aggregation_property: aggregationProperty }),
			},
		}),
	);
	return toMeterSummary(meterFrom(answer));
};

/** Rename, retire or reactivate a meter; nothing else is sent. */
export const updateMeter = async (
	api: DomainWriteCallables,
	meterId: string,
	patch: unknown,
): Promise<MeterSummary> => {
	requireMeterId(meterId);
	const parsed = meterUpdateInputSchema.safeParse(patch);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { name, active } = parsed.data;
	const answer = await meterCall(() =>
		api.meters.update({
			params: { id: meterId },
			body: {
				...(name === undefined ? {} : { name }),
				...(active === undefined ? {} : { active }),
			},
		}),
	);
	return toMeterSummary(meterFrom(answer));
};

/**
 * One customer's measured, credited and billable usage over one period.
 * The bounds go as `Date`s: an in-process call skips the query schema's
 * coercion, and the SDK calls `toISOString` on them.
 */
export const meterUsage = async (
	api: DomainWriteCallables,
	meterId: string,
	query: MeterUsageQuery,
): Promise<MeterUsage> => {
	requireMeterId(meterId);
	const answer = sdkMeterUsageSchema.safeParse(
		await meterCall(() =>
			api.meters.usage({
				params: { id: meterId },
				query: {
					customer_id: query.customer,
					period_start: new Date(query.start),
					period_end: new Date(query.end),
				},
			}),
		),
	);
	if (!answer.success) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a usage read with something that is not usage.",
		);
	}
	const usage = answer.data;
	return {
		meterId: usage.meter_id,
		customerId: usage.customer_id,
		periodStart: isoFromUnix(usage.period_start),
		periodEnd: isoFromUnix(usage.period_end),
		measured: usage.measured_usage,
		credited: usage.available_credits,
		billable: usage.billable_usage,
	};
};

/** The customer a usage event names, read by the lane. */
export type UsageCustomerOf = (
	customerId: string,
) => Promise<UsageCustomer | null>;

/**
 * Record one usage event. The SDK finds the customer by external id, so a
 * customer without one is refused here, before the call. The form's key
 * rides in the body, so a replay answers the first event. The timestamp is
 * always sent, as a `Date`, for {@link meterUsage}'s reason.
 */
export const createUsageEvent = async (
	api: DomainWriteCallables,
	input: unknown,
	customerOf: UsageCustomerOf,
	now: Date,
): Promise<UsageEventSummary> => {
	const parsed = usageEventCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);
	const { customerId, eventName, properties, timestamp, idempotencyKey } =
		parsed.data;

	const customer = await customerOf(customerId);
	if (customer === null) {
		throw new StudioDomainError(
			"invalid_input",
			`customerId: no customer "${customerId}" on this instance.`,
		);
	}
	const externalId = customer.externalId;
	if (externalId === null || externalId === "") {
		throw new StudioDomainError(
			"customer_has_no_external_id",
			`customer "${customerId}" has no external id, and a usage event finds its customer by it.`,
		);
	}
	const answer = await meterCall(() =>
		api.meterEvents.create({
			body: {
				external_customer_id: externalId,
				event_name: eventName,
				properties,
				idempotency_key: idempotencyKey,
				timestamp: timestamp === undefined ? now : new Date(timestamp),
			},
		}),
	);
	return toUsageEventSummary(usageEventFrom(answer), customer.name);
};
```

Imports in `write.ts`:

- `meterCreateInputSchema`, `meterIdSchema`, `meterUpdateInputSchema` and `usageEventCreateInputSchema` into L10-33.
- `MeterSummary`, `MeterUsage`, `MeterUsageQuery` and `UsageEventSummary` into L34-57.
- `toMeterDomainError` into L58-64.
- `toMeterSummary` and `toUsageEventSummary` into L65-74.
- `SdkMeter`, `SdkUsageEvent` and `UsageCustomer` into L75-82.

Lane wiring in `index.ts`:

- `DomainLane` before L392:

```ts
	/** A meter with no filter; its billing terms are fixed from here on. */
	createMeter(input: unknown): Promise<MeterSummary>;
	/** Name and active only. Rejects with `unknown_meter` for a missing id. */
	updateMeter(meterId: string, input: unknown): Promise<MeterSummary>;
	/** One customer over one period, computed by the SDK per call. */
	getMeterUsage(meterId: string, query: unknown): Promise<MeterUsage>;
	/**
	 * Refuses `customer_has_no_external_id` before the SDK is called. The
	 * input's idempotency key makes a replay answer the first event.
	 */
	createUsageEvent(input: unknown): Promise<UsageEventSummary>;
```

- After L527:

```ts
const usageCustomerOf = (customerId: string): Promise<UsageCustomer | null> =>
	run((ctx) => readUsageCustomer(ctx, customerId));
```

- The lane methods, after `listUsageEvents`:

```ts
		createMeter: async (payload) => createMeter(callables(), payload),
		updateMeter: async (meterId, payload) =>
			updateMeter(callables(), meterId, payload),
		getMeterUsage: async (meterId, query) => {
			const api = callables();
			const parsed = meterUsageQuerySchema.safeParse(query);
			if (!parsed.success) {
				throw invalidQuery(parsed.error, "the usage query could not be parsed.");
			}
			return meterUsage(api, meterId, parsed.data);
		},
		createUsageEvent: async (payload) =>
			createUsageEvent(callables(), payload, usageCustomerOf, now()),
```

    Import `meterUsageQuerySchema`, `MeterSummary`, `MeterUsage`, `UsageEventSummary`, `readUsageCustomer`, the `UsageCustomer` type, and `createMeter`, `updateMeter`, `meterUsage` and `createUsageEvent` from `./write`.

- Update the 13 fake literals listed under Files.

Test: create `domain-writes-usage.test.ts`, starting with the pure half. The header, imports, `rejection` and `refuse` come from `domain-writes-checkout.test.ts:1-88`. The Docker imports are needed by C6.

```ts
const METER_ID = "mtr_0199a0a0-0000-7000-8000-000000000050";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000051";
const EVENT_ID = "uev_0199a0a0-0000-7000-8000-000000000052";
const NOW = new Date("2026-09-29T10:05:00.000Z");
const ADA: UsageCustomer = { name: "Ada Lovelace", externalId: "ada-ext" };

const METER_ANSWER = {
	id: METER_ID,
	object: "meter",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	metadata: {},
	created_at: 1_788_220_800,
	updated_at: null,
};
const METER_SUMMARY: MeterSummary = {
	id: METER_ID,
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
	active: true,
	createdAt: "2026-09-01T00:00:00.000Z",
};
const EVENT_ANSWER = {
	id: EVENT_ID,
	object: "meter_event",
	external_customer_id: "ada-ext",
	customer_id: CUSTOMER_ID,
	event_name: "api.call",
	properties: { quantity: 3 },
	idempotency_key: "studio-9c1d",
	timestamp: 1_790_676_000,
	created_at: 1_790_676_001,
};
const RECORD = {
	customerId: CUSTOMER_ID,
	eventName: "api.call",
	properties: { quantity: 3 },
	timestamp: "2026-09-29T10:00:00.000Z",
	idempotencyKey: "studio-9c1d",
};

type Step =
	| "meters.create"
	| "meters.update"
	| "meters.usage"
	| "meterEvents.create"
	| "customer";

/**
 * A callable tree whose meter callables record each call in order and answer
 * from `answers`, and a customer reader that records its reads in the same
 * log. A step with no answer fails the case.
 */
const meterApi = (
	answers: Partial<Record<Exclude<Step, "customer">, DomainWriteCallable>>,
	customer: UsageCustomer | null = ADA,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "customer">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: {
			create: record("meters.create"),
			update: record("meters.update"),
			usage: record("meters.usage"),
		},
		meterEvents: { create: record("meterEvents.create") },
	};
	const customerOf: UsageCustomerOf = async (customerId) => {
		calls.push({ op: "customer", context: { params: { id: customerId } } });
		return customer;
	};
	return {
		api,
		customerOf,
		calls,
		ops: () => calls.map((call) => call.op),
		sent: () => calls.find((call) => call.op !== "customer")?.context,
	};
};

describe("meter and usage event writes", () => {
	it("creates a meter with the sdk's field names, and no property for COUNT", async () => {
		const sum = meterApi({ "meters.create": async () => METER_ANSWER });
		expect(
			await createMeter(sum.api, {
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "SUM",
				aggregationProperty: "quantity",
			}),
		).toEqual(METER_SUMMARY);
		expect(sum.sent()).toEqual({
			body: {
				name: "API calls",
				slug: "api-calls",
				event_name: "api.call",
				aggregation: "SUM",
				aggregation_property: "quantity",
			},
		});

		const count = meterApi({
			"meters.create": async () => ({
				...METER_ANSWER,
				aggregation: "COUNT",
				aggregation_property: null,
			}),
		});
		await createMeter(count.api, {
			name: "Logins",
			slug: "logins",
			eventName: "auth.login",
			aggregation: "COUNT",
		});
		expect(count.sent()).toEqual({
			body: {
				name: "Logins",
				slug: "logins",
				event_name: "auth.login",
				aggregation: "COUNT",
			},
		});
	});

	it("updates by the path id and sends only the fields given", async () => {
		for (const patch of [
			{ name: "API requests" },
			{ active: false },
			{ name: "API requests", active: true },
		]) {
			const { api, sent } = meterApi({
				"meters.update": async () => METER_ANSWER,
			});
			await updateMeter(api, METER_ID, patch);
			expect(sent(), JSON.stringify(patch)).toEqual({
				params: { id: METER_ID },
				body: patch,
			});
		}
	});

	it("asks for usage with Date bounds and answers the figures with ISO bounds", async () => {
		const { api, sent } = meterApi({
			"meters.usage": async () => ({
				object: "meter_usage",
				meter_id: METER_ID,
				customer_id: CUSTOMER_ID,
				period_start: 1_788_220_800,
				period_end: 1_790_812_800,
				measured_usage: 12,
				available_credits: 5,
				billable_usage: 7,
			}),
		});
		expect(
			await meterUsage(api, METER_ID, {
				customer: CUSTOMER_ID,
				start: "2026-09-01T00:00:00.000Z",
				end: "2026-10-01T00:00:00.000Z",
			}),
		).toEqual({
			meterId: METER_ID,
			customerId: CUSTOMER_ID,
			periodStart: "2026-09-01T00:00:00.000Z",
			periodEnd: "2026-10-01T00:00:00.000Z",
			measured: 12,
			credited: 5,
			billable: 7,
		});
		// An in-process call skips the query schema's coercion: a string here
		// reaches the SDK's `toISOString` and throws.
		expect(sent()?.query?.period_start).toBeInstanceOf(Date);
		expect(sent()).toEqual({
			params: { id: METER_ID },
			query: {
				customer_id: CUSTOMER_ID,
				period_start: new Date("2026-09-01T00:00:00.000Z"),
				period_end: new Date("2026-10-01T00:00:00.000Z"),
			},
		});
	});

	it("records an event under the customer's external id with the form's key", async () => {
		const { api, customerOf, sent, ops } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		expect(await createUsageEvent(api, RECORD, customerOf, NOW)).toEqual({
			id: EVENT_ID,
			customerId: CUSTOMER_ID,
			customerName: "Ada Lovelace",
			externalCustomerId: "ada-ext",
			eventName: "api.call",
			properties: { quantity: 3 },
			timestamp: "2026-09-29T10:00:00.000Z",
			createdAt: "2026-09-29T10:00:01.000Z",
		});
		expect(ops()).toEqual(["customer", "meterEvents.create"]);
		expect(sent()).toEqual({
			body: {
				external_customer_id: "ada-ext",
				event_name: "api.call",
				properties: { quantity: 3 },
				idempotency_key: "studio-9c1d",
				timestamp: new Date("2026-09-29T10:00:00.000Z"),
			},
		});
	});

	it("stamps an event without a timestamp with the lane's clock, as a Date", async () => {
		const { api, customerOf, sent } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		const { timestamp: _timestamp, ...untimed } = RECORD;
		await createUsageEvent(api, untimed, customerOf, NOW);
		expect(sent()?.body).toMatchObject({ timestamp: NOW });
	});

	it("refuses a customer without an external id, or no customer, before the sdk", async () => {
		const bare = meterApi({}, { name: "Grace Hopper", externalId: null });
		expect(
			(
				await rejection(
					createUsageEvent(bare.api, RECORD, bare.customerOf, NOW),
				)
			).code,
		).toBe("customer_has_no_external_id");
		expect(bare.ops()).toEqual(["customer"]);

		const gone = meterApi({}, null);
		expect(
			(
				await rejection(
					createUsageEvent(gone.api, RECORD, gone.customerOf, NOW),
				)
			).code,
		).toBe("invalid_input");
		expect(gone.ops()).toEqual(["customer"]);
	});

	it("refuses a bad body and a malformed id before any callable or read", async () => {
		const { api, customerOf, calls } = meterApi({});
		// Thunks, so each call starts only when its case is awaited and no
		// rejection sits unhandled while an earlier case runs.
		const refused: Array<[string, () => Promise<unknown>, string]> = [
			[
				"COUNT with a property",
				() =>
					createMeter(api, {
						name: "Logins",
						slug: "logins",
						eventName: "auth.login",
						aggregation: "COUNT",
						aggregationProperty: "n",
					}),
				"invalid_input",
			],
			["empty patch", () => updateMeter(api, METER_ID, {}), "invalid_input"],
			[
				"billing term in the patch",
				() => updateMeter(api, METER_ID, { eventName: "api.request" }),
				"invalid_input",
			],
			[
				"malformed id on update",
				() => updateMeter(api, "mtr_nope", { name: "x" }),
				"unknown_meter",
			],
			[
				"malformed id on usage",
				() =>
					meterUsage(api, "mtr_nope", {
						customer: CUSTOMER_ID,
						start: "2026-09-01T00:00:00.000Z",
						end: "2026-10-01T00:00:00.000Z",
					}),
				"unknown_meter",
			],
			[
				"blank key",
				() =>
					createUsageEvent(
						api,
						{ ...RECORD, idempotencyKey: " " },
						customerOf,
						NOW,
					),
				"invalid_input",
			],
		];
		for (const [label, run, code] of refused) {
			expect((await rejection(run())).code, label).toBe(code);
		}
		expect(calls).toEqual([]);
	});
});
```

Imports it adds beyond the copied header:

- `createMeter`, `createUsageEvent`, `meterUsage` and `updateMeter` from `../src/lanes/domain/write`.
- The types `DomainWriteCallable`, `DomainWriteCallables` and `UsageCustomerOf`.
- The `MeterSummary` type from `contract`.
- The `UsageCustomer` type from `read`.

Run the file. Expected: FAIL, "does not provide an export named 'createMeter'". Implement, then run it again. Expected: PASS. Then run `bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts tests/domain-phase3-contract.test.ts tests/domain-routes-catalog.test.ts tests/domain-routes-checkout.test.ts tests/domain-routes-invoices.test.ts tests/domain-routes-subscriptions.test.ts tests/domain-writes-catalog.test.ts tests/domain-writes-checkout.test.ts tests/domain-writes-invoices.test.ts tests/domain-writes-subscriptions.test.ts` and `bun run check-types`. Expected: PASS. Commit as `feat(studio): write meters and record usage events through the sdk`, with the body: "Only a meter's name and active flag are sent, so its billing terms never change under its prices. Usage events go out under the customer's external id with the form's key, and the bounds and timestamp go as Dates because an in-process call skips the query schema's coercion."

- [ ] **C5 Routes.** Add the paths after L828:

```ts
const METER_DETAIL_PATH = `${METERS_PATH}/${ID_SEGMENT}`;
const METER_USAGE_PATH = `${METER_DETAIL_PATH}/usage`;
const USAGE_EVENTS_PATH = `${DOMAIN_LANE_BASE}/usage-events`;
```

Add these routes right after `meters.list`, so the route table keeps each resource together:

```ts
	{
		method: "GET",
		op: "meters.get",
		path: METER_DETAIL_PATH,
		handle: (url) => byId(METERS_PATH, url, "meter", (id) => lane.getMeter(id)),
	},
	{
		method: "POST",
		op: "meters.create",
		path: METERS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /meters` answers.
		handle: (_url, body) => answer(() => lane.createMeter(body), 201),
	},
	{
		method: "POST",
		op: "meters.update",
		path: METER_DETAIL_PATH,
		handle: (url, body) =>
			byId(METERS_PATH, url, "meter", (id) => lane.updateMeter(id, body)),
	},
	{
		method: "GET",
		op: "meters.usage",
		path: METER_USAGE_PATH,
		handle: (url) => {
			const parsed = decodeMeterUsageQuery(url.searchParams);
			if (!parsed.success) {
				return Promise.resolve(
					failure(
						invalidQuery(parsed.error, "the usage query could not be parsed."),
					),
				);
			}
			return byId(
				METERS_PATH,
				url,
				"meter",
				(id) => lane.getMeterUsage(id, parsed.data),
				"usage",
			);
		},
	},
	{
		method: "GET",
		op: "usage_events.list",
		path: USAGE_EVENTS_PATH,
		handle: (url) =>
			listing(
				decodeUsageEventListQuery,
				url,
				"the usage event query could not be parsed.",
				(query) => lane.listUsageEvents(query),
			),
	},
	{
		method: "POST",
		op: "usage_events.create",
		path: USAGE_EVENTS_PATH,
		// 201, for `customers.create`'s reason: it is what `POST /meter_events` answers.
		handle: (_url, body) => answer(() => lane.createUsageEvent(body), 201),
	},
```

Import `decodeMeterUsageQuery` and `decodeUsageEventListQuery` in L13-41.

Existing tests to update:

- `tests/domain-lane.test.ts`: after L1091, add these lines, in order:
  - `` `GET ${DOMAIN_LANE_BASE}/meters/:id meters.get` ``
  - `` `POST ${DOMAIN_LANE_BASE}/meters meters.create` ``
  - `` `POST ${DOMAIN_LANE_BASE}/meters/:id meters.update` ``
  - `` `GET ${DOMAIN_LANE_BASE}/meters/:id/usage meters.usage` ``
  - `` `GET ${DOMAIN_LANE_BASE}/usage-events usage_events.list` ``
  - `` `POST ${DOMAIN_LANE_BASE}/usage-events usage_events.create` ``
- `tests/domain-routes-catalog.test.ts`: delete the "Meters are read-only" assertion (L323-328) and `` `/meters/mtr_1` `` (L336); both routes now exist. The usage route test covers meter verbs.

Test: create `tests/domain-routes-usage.test.ts`. Copy `domain-routes-checkout.test.ts` in full and change only what follows.

Constants:

```ts
const METER_ID = "mtr_00000000-0000-4000-8000-000000007600";
const CUSTOMER_ID = "cus_00000000-0000-4000-8000-000000007601";
const EVENT_ID = "uev_00000000-0000-4000-8000-000000007602";
const SEPT = "2026-09-01T00:00:00.000Z";
const OCT = "2026-10-01T00:00:00.000Z";
const CREATE = {
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
};
const RECORD = {
	customerId: CUSTOMER_ID,
	eventName: "api.call",
	properties: { quantity: 1 },
	idempotencyKey: "studio-1",
};
const USAGE = `/meters/${METER_ID}/usage?customer=${CUSTOMER_ID}&start=${SEPT}&end=${OCT}`;
```

`recordingLane` records `listMeters`, `getMeter`, `createMeter`, `updateMeter`, `getMeterUsage`, `listUsageEvents` and `createUsageEvent`.

The resolve cases:

| Method and path            | Body                | Op                    | Status  | Lane call                                                                    |
| -------------------------- | ------------------- | --------------------- | ------- | ---------------------------------------------------------------------------- |
| `GET /meters`              |                     | `meters.list`         | 200     | `listMeters [{ limit: 25 }]`                                                 |
| `GET /meters/${METER_ID}`  |                     | `meters.get`          | 200     | `getMeter [METER_ID]`                                                        |
| `POST /meters`             | `CREATE`            | `meters.create`       | **201** | `createMeter [CREATE]`                                                       |
| `POST /meters/${METER_ID}` | `{ active: false }` | `meters.update`       | 200     | `updateMeter [METER_ID, { active: false }]`                                  |
| `GET ${USAGE}`             |                     | `meters.usage`        | 200     | `getMeterUsage [METER_ID, { customer: CUSTOMER_ID, start: SEPT, end: OCT }]` |
| `GET /usage-events`        |                     | `usage_events.list`   | 200     | `listUsageEvents [{ limit: 25 }]`                                            |
| `POST /usage-events`       | `RECORD`            | `usage_events.create` | **201** | `createUsageEvent [RECORD]`                                                  |

`matchDomainRoute` matches on `url.pathname`, so the usage case's query string does not affect the match.

405s:

- `DELETE /meters` → `["GET", "POST"]`
- `PUT /meters/${METER_ID}` → `["GET", "POST"]`
- `POST /meters/${METER_ID}/usage` → `["GET"]`
- `DELETE /usage-events` → `["GET", "POST"]`

Unknown routes:

- `GET /usage-events/${EVENT_ID}` has no event detail route, so it is `unknown_route`.
- `POST /meters/${METER_ID}/retire` is `unknown_route`: retire is an update.

Queries:

- `GET /meters?limit=50&active=false&event_name=api.call&ending_before=${METER_ID}` passes through as `{ limit: 50, active: false, eventName: "api.call", endingBefore: METER_ID }`.
- `active=maybe`, `starting_after=${EVENT_ID}` and both cursors each answer 400 `invalid_query`.
- `GET /usage-events?customer=${CUSTOMER_ID}&event_name=api.call&from=${SEPT}&to=${OCT}` passes through as `{ limit: 25, customer: CUSTOMER_ID, eventName: "api.call", from: SEPT, to: OCT }`.
- `from=2026-09-01` and `customer=nope` each answer 400 `invalid_query`.
- The usage path without `customer`, and with `start=${OCT}&end=${SEPT}`, each answer 400 `invalid_query`.
- The lane records only the three good calls.

`refusingLane(refusal, externalId: string | null = "ada-ext")`:

- Its tree adds `meters: { create: reject("meters.create"), update: reject("meters.update"), usage: reject("meters.usage") }, meterEvents: { create: reject("meterEvents.create") }`. Its checkout callables become `unexpected`.
- The context is `{ internalAdapter: { findCustomerById: async () => ({ id: CUSTOMER_ID, email: "ada@example.com", phone_number: null, first_name: "Ada", last_name: "Lovelace", external_id: externalId, created_at: 1_700_000_000 }) } } as unknown as DomainContext`. Only `createUsageEvent` reads it.
- `request(method: "GET" | "POST", path, body?)` replaces the POST-only helper.

Refusal cases. Each keeps the api's sentence:

| Refusal                     | Call                                                       | Answer                 |
| --------------------------- | ---------------------------------------------------------- | ---------------------- |
| `[400, VALIDATION_ERROR]`   | `POST /meters`                                             | `[400, invalid_input]` |
| `[404, METER_NOT_FOUND]`    | `POST /meters/${METER_ID}` with `{ name: "API requests" }` | `[404, unknown_meter]` |
| `[404, METER_NOT_FOUND]`    | `GET ${USAGE}`                                             | `[404, unknown_meter]` |
| `[400, NO_ACTIVE_METER]`    | `POST /usage-events`                                       | `[400, invalid_input]` |
| `[404, CUSTOMER_NOT_FOUND]` | `POST /usage-events`                                       | `[400, invalid_input]` |

Lane-side refusals. `writes` stays `[]` for all of these:

- `{ ...CREATE, aggregation: "COUNT" }` → 400 `invalid_input`
- `POST /meters/${METER_ID}` with `{ eventName: "api.request" }` → 400 `invalid_input`
- `POST /meters/mtr_nope` with `{ name: "x" }` → 404 `unknown_meter`
- `GET /meters/mtr_nope/usage?customer=${CUSTOMER_ID}&start=${SEPT}&end=${OCT}` → 404 `unknown_meter`
- `refusingLane(new Error("unreachable"), null)` with `POST /usage-events RECORD` → 400 `customer_has_no_external_id`

Read-only: `POST /meters` (`CREATE`), `POST /meters/${METER_ID}` (`{ active: false }`) and `POST /usage-events` (`RECORD`) each answer 403 `read_only`. They are journaled as `[["meters.create", 403], ["meters.update", 403], ["usage_events.create", 403]]`, with no lane calls.

Run the file. Expected: FAIL, since `POST /meters` is a 405. Implement, then run it again with `tests/domain-lane.test.ts` and `tests/domain-routes-catalog.test.ts`. Expected: PASS. Run `bun run check-types`. Commit as `feat(studio): route meters and usage events on the domain lane`, with the body: "A rename and a retire are both the one update route, so the journal records them as `meters.update`, and the usage read validates its period before the meter id is looked at."

- [ ] **C6 Docker writes** (after merging A and B). Append the Docker half to `domain-writes-usage.test.ts`. Copy the harness from `domain-writes-checkout.test.ts:223-316`, with `appName`, `secret` and the describe title using `usage`. Replace the fixture setup with:

```ts
ctx = await senly.$context;
customerOf = (id) => readUsageCustomer(ctx, id);
ada = (
	await kit.internalAdapter.createCustomer({
		email: "ada@example.com",
		first_name: "Ada",
		last_name: "Lovelace",
		external_id: "ada-ext",
	})
).id;
grace = (
	await kit.internalAdapter.createCustomer({
		email: "grace@example.com",
		first_name: "Grace",
		last_name: "Hopper",
	})
).id;
```

Helpers:

- `rowId` is the checkout one.
- `const count = async (sql: string, value: string) => (await kit.pool.query<{ count: number }>(sql, [value])).rows[0]?.count;`
- `const SUM_METER = { name: "API calls", slug: "api-calls", eventName: "api.call", aggregation: "SUM", aggregationProperty: "quantity" };`
- `const RECORD = (idempotencyKey: string, customerId = ada) => ({ customerId, eventName: "api.call", properties: { quantity: 5 }, timestamp: "2026-09-29T10:00:00.000Z", idempotencyKey });`

The cases, in order, sharing `meterId` and `eventId`:

1. "creates a meter once per slug":
   - `createMeter(senly.$api, SUM_METER)` matches `{ name: "API calls", slug: "api-calls", eventName: "api.call", aggregation: "SUM", aggregationProperty: "quantity", active: true }`. `active: true` proves the create schema's default reached the row.
   - The same call again rejects with `invalid_input`, and the message contains `"slug"`.
   - `count("select count(*)::int as count from meters where slug = $1", "api-calls")` is 1.
2. "records one event per key under Ada's external id":
   - `createUsageEvent(senly.$api, RECORD("k1"), customerOf, new Date())` matches `{ customerId: ada, customerName: "Ada Lovelace", externalCustomerId: "ada-ext", eventName: "api.call", properties: { quantity: 5 }, timestamp: "2026-09-29T10:00:00.000Z" }`.
   - The replay answers the same `id`.
   - `select count(*)::int as count from usage_events where idempotency_key = $1` for `k1` is 1.
   - `select customer_id, "timestamp" from usage_events where idempotency_key = 'k1'` gives `customer_id === rowId(ada)` and `timestamp.toISOString() === "2026-09-29T10:00:00.000Z"`.
3. "measures Ada's usage for September":
   - `meterUsage(senly.$api, meterId, { customer: ada, start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" })` equals `{ meterId, customerId: ada, periodStart: "2026-09-01T00:00:00.000Z", periodEnd: "2026-10-01T00:00:00.000Z", measured: 5, credited: 0, billable: 5 }`.
   - For August the figure is `measured: 0`.
4. "reads the meter with its events and lists them by customer":
   - `readMeterDetail(ctx, meterId)` answers `recentEvents.map((e) => e.id)` equal to `[eventId]`, `prices` equal to `[]` and `filter` null.
   - `readUsageEvents(ctx, { limit: 25, customer: ada })` answers one row, with `customerName` "Ada Lovelace".
5. "refuses Grace, who has no external id, without a row":
   - `createUsageEvent(…, RECORD("k2", grace), …)` rejects with `customer_has_no_external_id`.
   - `select count(*)::int as count from usage_events where idempotency_key = $1` for `k2` is 0.
6. "renames without touching the terms, retires, and then refuses events":
   - `updateMeter(senly.$api, meterId, { name: "API requests" })` matches `{ name: "API requests", eventName: "api.call", aggregation: "SUM" }`.
   - `updateMeter(…, { active: false })` answers `active: false`, and `select active from meters where id = $1` is `false`.
   - `readMeters(ctx, { limit: 25, active: false })` contains `meterId`.
   - `createUsageEvent(…, RECORD("k3"), …)` rejects with `invalid_input`, since A's `NO_ACTIVE_METER` is a 400. The `k3` count is 0.
   - `updateMeter(…, "mtr_00000000-0000-4000-8000-000000000000", { name: "x" })` rejects with `unknown_meter`.

Run `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-writes-usage.test.ts\n' | newgrp docker`. Expected: every test passes, 0 skipped. Without A merged, case 6's event rejects with `unknown_customer` from the SDK's plain `Error`; that is the check that A is in. Commit as `test(studio): run meter and usage event writes against a real instance`.

- [ ] **C7 Live smoke** (after merging A and B). Setup:

  - Run `cd apps/studio-fixture && bun run up && bun run seed`.
  - From the repo root, start `bun packages/studio/src/cli.ts ./apps/studio-fixture/src/senly.ts --no-open --port 4990`. Take `T` from the printed `Hosted UI pairing: …#token=<T>&port=4990`.
  - `Q='docker exec senly-studio-fixture-pg psql -U postgres -d senly_studio -Atc'`
  - `B=http://127.0.0.1:4990/api/studio/domain`
  - `H="-H x-studio-token:$T -H content-type:application/json"`
  - `S=$(date -u +%Y-%m-01T00:00:00.000Z)`
  - `E=$(date -u -d tomorrow +%Y-%m-%dT00:00:00.000Z)`

  Steps, each with its expected result:

  1. `curl -s $H "$B/meters?active=false" | jq '[.data[].active] | unique'` prints `[false]`: B's inactive meter. `curl -s $H "$B/meters?event_name=api.call" | jq '.data | length'` prints `1`.
  2. `M=mtr_$($Q "select id from meters where slug='api-calls'")`. Then `curl -s $H "$B/meters/$M" | jq '{p: (.prices | length), e: (.recentEvents | length), n: .recentEvents[0].customerName}'` shows `p >= 1`, `e = 10` and a non-null `n`.
  3. POST `/meters` with `{"name":"Smoke calls","slug":"smoke-calls","eventName":"smoke.call","aggregation":"SUM","aggregationProperty":"quantity"}`. It answers 201; take `id` as `SM`. The same POST again answers 400 `invalid_input` "Meter with this slug already exists". `$Q "select event_name, aggregation, aggregation_property, active from meters where slug='smoke-calls'"` prints `smoke.call|SUM|quantity|t`.
  4. Pick `CUS=cus_$($Q "select id from customers where external_id is not null and not deleted order by id limit 1")` and `BARE=cus_$($Q "select id from customers where external_id is null and not deleted order by id limit 1")`. POST `/usage-events` with `{"customerId":"$CUS","eventName":"smoke.call","properties":{"quantity":5},"idempotencyKey":"smoke-1"}`. It answers 201 with `"externalCustomerId"` equal to `$Q "select external_id from customers where id='${CUS#cus_}'"`. The same POST again answers the same `id`. `$Q "select count(*), sum((properties->>'quantity')::int) from usage_events where idempotency_key='smoke-1'"` prints `1|5`.
  5. `curl -s $H "$B/meters/$SM/usage?customer=$CUS&start=$S&end=$E" | jq -c '[.measured,.credited,.billable]'` prints `[5,0,5]`. The same URL without `customer` answers 400 `invalid_query`.
  6. POST `/usage-events` for `$BARE` with key `smoke-2` answers 400 `customer_has_no_external_id`. `$Q "select count(*) from usage_events where idempotency_key='smoke-2'"` prints `0`.
  7. POST `/meters/$SM` with `{"active":false}` answers 200 with `"active":false`, and `$Q "select active from meters where id='${SM#mtr_}'"` prints `f`. POST `/meters/$SM` with `{"eventName":"x"}` answers 400 `invalid_input`, and `event_name` is still `smoke.call`.
  8. POST `/usage-events` for `$CUS` on `smoke.call` with key `smoke-3` answers 400 `invalid_input` (`NO_ACTIVE_METER`), and its count is `0`.
  9. `curl -s $H "$B/usage-events?customer=$CUS&event_name=smoke.call" | jq '.data | length'` prints `1`.

  Finish with `bun run seed` to reset the fixture. Nothing to commit.

- [ ] **C8 Docs.** In `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, replace "Not started." under `### C. Server lane` with:

  - the seven routes and their ops;
  - the two codes;
  - `MeterDetail.prices` as `PriceListRow[]`;
  - the `Date` bounds and the always-sent timestamp, and why;
  - the paged meter picker;
  - the C6 and C7 results as run.

  Do not touch the parent spec: D updates its roadmap note. Commit as `docs(studio): record the usage lane as built`.

Verify:

- `printf 'cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests ui/tests\n' | newgrp docker` passes with 0 skipped.
- `cd packages/studio && bun run check-types` passes.
- `bunx oxlint packages/studio` passes.
- `bunx oxfmt` passes on the touched files.

---

## PR D — Pages, tabs, nav

Branch `feat/studio-usage-pages`, worktree `../senly-wt/pages`, based on C1's contract commit. Paths below are under `packages/studio/`. Line numbers are from `650974e3`, before C1. C1 touches only `ui/src/lib/domain-client.ts:262-263,676-677` (`listMeters(query, signal)`), `ui/src/lib/queries.ts:243,768-776` (`domain.meters(clientId, query)`, `useMeterList(client, query)`), `ui/src/components/meter-picker.tsx:43` (`{ active: true, limit: 100 }`) and `LANE_COPY` in `ui/src/lib/domain-errors.ts` for `unknown_meter` and `customer_has_no_external_id`. Re-anchor on those four files after rebasing.

**Files:**

- Create: `ui/src/routes/meters/{search.ts,write-form.ts,usage-tabs.tsx,list.tsx,detail.tsx,write.tsx}` and `ui/src/routes/usage-events/{search.ts,write-form.ts,list.tsx,write.tsx}`
- Modify:
  - `ui/src/lib/domain-client.ts`: type after :362-365, impl after :820-826.
  - `ui/src/lib/queries.ts`: keys after :282-287, hooks after :1130-1138.
  - `ui/src/routes/customers/errors.tsx`: import after :13, and a back-link case after :126-135.
  - `ui/src/components/catalog-pickers.tsx`: `customerOption` :348-359, and `CustomerSelect` :420-559.
  - `ui/src/components/meter-picker.tsx`: `NO_METERS` :16-18, the query at :43, and new exports after :116.
  - `ui/src/routes/discounts/write-form.ts`: export `localDateTimeMs` out of `unixFrom`, :223-252.
  - `ui/src/routes/webhooks/search.ts`: export `toActive`, :26.
  - `ui/src/routes/prices/detail.tsx`: the Meter field :380-410, and imports :15 and :42.
  - `ui/src/shell/nav.ts`: `NavItem` :59-69, Usage :162, `activeNavTo` :253-266, `pageTitle` :279-299.
  - `ui/src/router.tsx`: imports after :26 and :41, routes after :227-231, tree after :349-352.
  - `ui/src/routes/domain.css`: append after :1767.
- Test (new):
  - `ui/tests/meters-search.test.ts`
  - `ui/tests/usage-events-search.test.ts`
  - `ui/tests/meter-write-form.test.ts`
  - `ui/tests/usage-event-write-form.test.ts`
  - `ui/tests/usage-page.test.ts`
- Test (extend):
  - `ui/tests/catalog-pickers.test.ts`
  - `ui/tests/router-phase3.test.ts`, after :154
  - `ui/tests/nav-title.test.ts`
- Unchanged, checked:
  - `tests/discount-write-form.test.ts:195-236` ("sends the window as unix seconds", "rejects a date it cannot read") guards the `unixFrom` refactor.
  - `tests/action-registry.test.ts:123` checks that go-letters are unique. `U` is unused today; the letters taken are C P R D A T V M S I O E W L B Q.

**Interfaces.** The contract names come from C1: `meterIdSchema`, `usageEventIdSchema`, `customerIdSchema`, `meterAggregationSchema`, `MeterAggregation`, `MeterSummary`, `MeterList`, `MeterListQueryInput`, `MeterDetail`, `MeterUsage`, `MeterUsageQuery`, `UsageEventSummary`, `UsageEventList`, `UsageEventListQueryInput`, `MeterCreateInput`, `MeterUpdateInput`, `UsageEventCreateInput`, `meterDetailSchema`, `meterSummarySchema`, `meterUsageSchema`, `usageEventListSchema`, `usageEventSummarySchema`, `encodeMeterUsageQuery`, `encodeUsageEventListQuery`, `meterListQuerySchema`, `usageEventListQuerySchema`, `DOMAIN_LIST_LIMIT_DEFAULT` and `DOMAIN_LIST_LIMIT_MAX`. `MeterDetail.prices` is `PriceListRow[]` (`contract.ts:1365`): archived prices included, newest first, at most 100. `UsageEventSummary.properties` values that are not a string or a number arrive as JSON strings. List `from`/`to` are inclusive (`timestamp_gte`/`timestamp_lte`). The usage window is the SDK's `[start, end)` (`internal-adapter.ts:1755,1761`).

```ts
// meters/search.ts
export const PAGE_SIZES: readonly [25, 50, 100];
export const eventNameSearch; // z.string().trim().min(1).max(255).optional().catch(undefined)
export const metersSearchSchema; export type MetersSearch; // { limit, starting_after?, ending_before?, page?, active?: boolean, event_name? }
export const initialMetersSearch: MetersSearch; // { limit: 25 }
export const meterQueryFromSearch: (s: MetersSearch) => MeterListQueryInput;
export const isCalendarDay: (text: string) => boolean;
export const utcDayStart: (day: string) => string; // `${day}T00:00:00.000Z`
export const utcDayEnd: (day: string) => string;   // `${day}T23:59:59.999Z`
export const currentMonthUtc: (now: Date) => { from: string; to: string };
export type UsagePeriod = { state: "idle" } | { state: "invalid"; from?: string; to?: string } | { state: "ready"; query: MeterUsageQuery };
export const usagePeriodQuery: (customer: string | null, from: string, to: string) => UsagePeriod;
// usage-events/search.ts
export const usageEventsSearchSchema; export type UsageEventsSearch; // + customer?, event_name?, from?, to? (YYYY-MM-DD)
export const initialUsageEventsSearch: UsageEventsSearch; // { limit: 25 }
export const usageEventQueryFromSearch: (s: UsageEventsSearch) => UsageEventListQueryInput;
// meters/write-form.ts
export const AGGREGATION_LABELS: Record<MeterAggregation, string>;
export const aggregationLabel: (aggregation: string) => string;
export const slugFromName: (name: string) => string;
export type MeterFormValues = { name: string; slug: string; slugEdited: boolean; eventName: string; aggregation: MeterAggregation; aggregationProperty: string };
export type MeterFormErrors = { name?: string; slug?: string; eventName?: string; aggregationProperty?: string };
export const emptyMeterForm, withMeterName, withMeterSlug, meterCreateDirty;
export const validateMeterCreate: (v: MeterFormValues) => { state: "invalid"; errors: MeterFormErrors } | { state: "ready"; input: MeterCreateInput };
export const validateMeterRename: (current: string, text: string) => { state: "invalid"; error: string } | { state: "unchanged" } | { state: "ready"; input: MeterUpdateInput };
// usage-events/write-form.ts
export type UsageEventFormValues = { customerId: string | null; eventName: string | null; properties: MetadataRow[]; timestamp: string };
export type UsageEventFormErrors = { customer?: string; eventName?: string; properties?: Record<string, string>; timestamp?: string };
export const emptyUsageEventForm, propertyPrefill, withEventName, usageEventDirty;
export const validateUsageEventCreate: (v: UsageEventFormValues, idempotencyKey: string) => { state: "invalid"; errors: UsageEventFormErrors } | { state: "ready"; input: UsageEventCreateInput };
// discounts/write-form.ts
export const localDateTimeMs: (text: string) => number | null;
// components/catalog-pickers.tsx
export const NEEDS_EXTERNAL_ID = "Needs an external ID";
export const usageCustomerOption: (c: CustomerSummary) => { id: string; label: string; hint: string | null; disabled: boolean };
// CustomerSelect props gain `requireExternalId?: boolean`; omitted means every customer, which is the behaviour today.
// components/meter-picker.tsx
export const ACTIVE_METERS: MeterListQueryInput; // { active: true, limit: DOMAIN_LIST_LIMIT_MAX }
export const ALL_METERS: MeterListQueryInput;    // { limit: DOMAIN_LIST_LIMIT_MAX }
export const distinctEventNames: (meters: readonly { eventName: string }[], keep?: string) => string[];
export const EventNamePicker, EventNameFilter;
// shell/nav.ts
NavItem gains `alsoOwns?: readonly string[]`
```

- [ ] **D1 Search schemas and the usage period.** Write `ui/tests/meters-search.test.ts`:

  ```ts
  import { describe, expect, it } from "vitest";

  import { meterListQuerySchema } from "../../src/lanes/domain/contract";
  import {
  	currentMonthUtc,
  	initialMetersSearch,
  	isCalendarDay,
  	meterQueryFromSearch,
  	metersSearchSchema,
  	usagePeriodQuery,
  } from "../src/routes/meters/search";

  const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
  const OLDER = "mtr_400d0000-0001-4000-8000-000000c65d41";
  const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

  describe("metersSearchSchema", () => {
  	it("heals a hand-edited url to the first unfiltered page", () => {
  		expect(
  			metersSearchSchema.parse({
  				limit: "7",
  				active: "maybe",
  				event_name: "",
  				starting_after: "cs_40090000-0000-4000-8000-000000000001",
  				ending_before: "mtr_1",
  				page: "0",
  			}),
  		).toEqual(initialMetersSearch);
  	});

  	it("keeps the page and filters a shared link carries", () => {
  		expect(
  			metersSearchSchema.parse({
  				limit: "50",
  				starting_after: METER,
  				page: "2",
  				active: "false",
  				event_name: " api.call ",
  			}),
  		).toEqual({
  			limit: 50,
  			starting_after: METER,
  			page: 2,
  			active: false,
  			event_name: "api.call",
  		});
  	});

  	it("keeps only the older-page cursor when a url carries both", () => {
  		expect(
  			metersSearchSchema.parse({
  				starting_after: METER,
  				ending_before: OLDER,
  			}),
  		).toEqual({ limit: 25, starting_after: METER });
  	});
  });

  describe("meterQueryFromSearch", () => {
  	it("sends Inactive as active=false, not as no filter", () => {
  		const query = meterQueryFromSearch({
  			...initialMetersSearch,
  			active: false,
  			event_name: "api.call",
  		});
  		expect(query).toEqual({
  			limit: 25,
  			active: false,
  			eventName: "api.call",
  		});
  		expect(meterListQuerySchema.safeParse(query).success).toBe(true);
  	});

  	it("sends no status or event name for an unfiltered list", () => {
  		expect(meterQueryFromSearch(initialMetersSearch)).toEqual({ limit: 25 });
  	});
  });

  describe("the usage period", () => {
  	it("defaults to the calendar month the instant falls in, in UTC", () => {
  		// 23:30 on 30 September at UTC−7 is already 1 October in UTC.
  		expect(currentMonthUtc(new Date("2026-09-30T23:30:00-07:00"))).toEqual({
  			from: "2026-10-01",
  			to: "2026-10-31",
  		});
  		expect(currentMonthUtc(new Date("2028-02-10T12:00:00Z"))).toEqual({
  			from: "2028-02-01",
  			to: "2028-02-29",
  		});
  	});

  	it("refuses a day the calendar does not have", () => {
  		expect(["2026-09-30", "2028-02-29"].map(isCalendarDay)).toEqual([
  			true,
  			true,
  		]);
  		expect(
  			["2026-02-30", "2026-13-01", "2026-9-1", ""].map(isCalendarDay),
  		).toEqual([false, false, false, false]);
  	});

  	it("reads whole UTC days with the To day included", () => {
  		expect(usagePeriodQuery(CUSTOMER, "2026-09-01", "2026-09-30")).toEqual({
  			state: "ready",
  			query: {
  				customer: CUSTOMER,
  				start: "2026-09-01T00:00:00.000Z",
  				end: "2026-10-01T00:00:00.000Z",
  			},
  		});
  		// One day is a period: the SDK's window is [start, end).
  		expect(
  			usagePeriodQuery(CUSTOMER, "2026-09-30", "2026-09-30"),
  		).toMatchObject({
  			state: "ready",
  			query: { end: "2026-10-01T00:00:00.000Z" },
  		});
  	});

  	it("waits for a customer, and names a period it cannot send", () => {
  		expect(usagePeriodQuery(null, "2026-09-01", "2026-09-30")).toEqual({
  			state: "idle",
  		});
  		expect(usagePeriodQuery(CUSTOMER, "2026-09-30", "2026-09-01")).toEqual({
  			state: "invalid",
  			to: "Choose a To date on or after the From date",
  		});
  		expect(usagePeriodQuery(CUSTOMER, "", "2026-02-30")).toEqual({
  			state: "invalid",
  			from: "Enter a date",
  			to: "Enter a date",
  		});
  	});
  });
  ```

  And `ui/tests/usage-events-search.test.ts`:

  ```ts
  import { describe, expect, it } from "vitest";

  import { usageEventListQuerySchema } from "../../src/lanes/domain/contract";
  import {
  	initialUsageEventsSearch,
  	usageEventQueryFromSearch,
  	usageEventsSearchSchema,
  } from "../src/routes/usage-events/search";

  const EVENT = "uev_40130000-0000-4000-8000-000000000001";
  const OLDER = "uev_40130000-0000-4000-8000-000000000002";
  const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
  const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

  describe("usageEventsSearchSchema", () => {
  	it("heals a hand-edited url to the first unfiltered page", () => {
  		expect(
  			usageEventsSearchSchema.parse({
  				limit: "0",
  				customer: "amina",
  				event_name: "x".repeat(256),
  				from: "2026-02-30",
  				to: "yesterday",
  				starting_after: METER,
  				page: "1",
  			}),
  		).toEqual(initialUsageEventsSearch);
  	});

  	it("keeps the page and filters a shared link carries", () => {
  		expect(
  			usageEventsSearchSchema.parse({
  				limit: "100",
  				ending_before: EVENT,
  				page: "3",
  				customer: CUSTOMER,
  				event_name: "api.call",
  				from: "2026-09-01",
  				to: "2026-09-30",
  			}),
  		).toEqual({
  			limit: 100,
  			ending_before: EVENT,
  			page: 3,
  			customer: CUSTOMER,
  			event_name: "api.call",
  			from: "2026-09-01",
  			to: "2026-09-30",
  		});
  	});

  	it("keeps only the older-page cursor when a url carries both", () => {
  		expect(
  			usageEventsSearchSchema.parse({
  				starting_after: EVENT,
  				ending_before: OLDER,
  			}),
  		).toEqual({ limit: 25, starting_after: EVENT });
  	});

  	it("drops an end day before the start day rather than send a window the lane refuses", () => {
  		expect(
  			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-01" }),
  		).toEqual({ limit: 25, from: "2026-09-30" });
  		expect(
  			usageEventsSearchSchema.parse({ from: "2026-09-30", to: "2026-09-30" }),
  		).toEqual({ limit: 25, from: "2026-09-30", to: "2026-09-30" });
  	});
  });

  describe("usageEventQueryFromSearch", () => {
  	it("sends whole UTC days, both included", () => {
  		const query = usageEventQueryFromSearch({
  			...initialUsageEventsSearch,
  			customer: CUSTOMER,
  			event_name: "api.call",
  			from: "2026-09-01",
  			to: "2026-09-30",
  		});
  		expect(query).toEqual({
  			limit: 25,
  			customer: CUSTOMER,
  			eventName: "api.call",
  			from: "2026-09-01T00:00:00.000Z",
  			to: "2026-09-30T23:59:59.999Z",
  		});
  		expect(usageEventListQuerySchema.safeParse(query).success).toBe(true);
  	});
  });
  ```

  Run `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/meters-search.test.ts ui/tests/usage-events-search.test.ts`. Expect FAIL: module not found.

  In `webhooks/search.ts:26`, change `const toActive` to `export const toActive`. Then create `meters/search.ts`. It follows `checkout-sessions/search.ts:1-72`: page sizes, `isPageSize`, `cursorSearchFields`, id-shaped cursors and the both-cursors `.transform`. The `active` field is copied from `webhooks/search.ts:41`.

  ```ts
  import * as z from "zod";

  import {
  	DOMAIN_LIST_LIMIT_DEFAULT,
  	meterIdSchema,
  } from "../../../../src/lanes/domain/contract";
  import type {
  	MeterListQueryInput,
  	MeterUsageQuery,
  } from "../../../../src/lanes/domain/contract";
  import { cursorSearchFields } from "../../lib/cursor-pager";
  import { toActive } from "../webhooks/search";

  export const PAGE_SIZES = [25, 50, 100] as const;

  const isPageSize = (value: number): boolean =>
  	PAGE_SIZES.some((size) => size === value);

  /** The SDK stores 1–255 characters; anything else heals to no filter. */
  export const eventNameSearch = z
  	.string()
  	.trim()
  	.min(1)
  	.max(255)
  	.optional()
  	.catch(undefined);

  export const metersSearchSchema = z
  	.object({
  		limit: z.coerce
  			.number()
  			.int()
  			.refine(isPageSize)
  			.catch(DOMAIN_LIST_LIMIT_DEFAULT),
  		...cursorSearchFields,
  		starting_after: meterIdSchema.optional().catch(undefined),
  		ending_before: meterIdSchema.optional().catch(undefined),
  		active: z.preprocess(toActive, z.boolean().optional()).catch(undefined),
  		event_name: eventNameSearch,
  	})
  	.transform((search) =>
  		search.starting_after === undefined
  			? search
  			: { ...search, ending_before: undefined },
  	);

  export type MetersSearch = z.infer<typeof metersSearchSchema>;

  export const initialMetersSearch: MetersSearch = {
  	limit: DOMAIN_LIST_LIMIT_DEFAULT,
  };

  export const meterQueryFromSearch = (
  	search: MetersSearch,
  ): MeterListQueryInput => {
  	const query: MeterListQueryInput = { limit: search.limit };
  	if (search.starting_after !== undefined) {
  		query.startingAfter = search.starting_after;
  	}
  	if (search.ending_before !== undefined) {
  		query.endingBefore = search.ending_before;
  	}
  	if (search.active !== undefined) query.active = search.active;
  	if (search.event_name !== undefined) query.eventName = search.event_name;
  	return query;
  };

  const DAY = /^\d{4}-\d{2}-\d{2}$/u;

  /** What a date input holds. The round trip catches `2026-02-30`, which engines roll into March. */
  export const isCalendarDay = (text: string): boolean => {
  	if (!DAY.test(text)) return false;
  	const at = new Date(`${text}T00:00:00.000Z`);
  	return (
  		!Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text
  	);
  };

  export const utcDayStart = (day: string): string => `${day}T00:00:00.000Z`;
  export const utcDayEnd = (day: string): string => `${day}T23:59:59.999Z`;

  const utcNextDay = (day: string): string => {
  	const at = new Date(utcDayStart(day));
  	at.setUTCDate(at.getUTCDate() + 1);
  	return at.toISOString();
  };

  const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

  /** The calendar month `now` falls in, in UTC, as a period's two date boxes hold it. */
  export const currentMonthUtc = (now: Date): { from: string; to: string } => {
  	const year = now.getUTCFullYear();
  	const month = now.getUTCMonth();
  	return {
  		from: dayOf(new Date(Date.UTC(year, month, 1))),
  		to: dayOf(new Date(Date.UTC(year, month + 1, 0))),
  	};
  };

  const DAY_REQUIRED = "Enter a date";
  const PERIOD_ORDER = "Choose a To date on or after the From date";

  export type UsagePeriod =
  	| { state: "idle" }
  	| { state: "invalid"; from?: string; to?: string }
  	| { state: "ready"; query: MeterUsageQuery };

  /**
   * One customer's usage over whole UTC days, the To day included. The SDK's
   * window is `[start, end)`, so `end` is the day after `to`.
   */
  export const usagePeriodQuery = (
  	customer: string | null,
  	from: string,
  	to: string,
  ): UsagePeriod => {
  	const errors: { from?: string; to?: string } = {};
  	if (!isCalendarDay(from)) errors.from = DAY_REQUIRED;
  	if (!isCalendarDay(to)) errors.to = DAY_REQUIRED;
  	else if (errors.from === undefined && to < from) errors.to = PERIOD_ORDER;
  	if (errors.from !== undefined || errors.to !== undefined) {
  		return { state: "invalid", ...errors };
  	}
  	if (customer === null) return { state: "idle" };
  	return {
  		state: "ready",
  		query: { customer, start: utcDayStart(from), end: utcNextDay(to) },
  	};
  };
  ```

  Create `usage-events/search.ts` the same way. The cursors use `usageEventIdSchema`; `customer` is `customerIdSchema.optional().catch(undefined)` (`checkout-sessions/search.ts:39`); `event_name` is `eventNameSearch`. `from` and `to` are each `z.string().refine(isCalendarDay).optional().catch(undefined)`. The transform:

  ```ts
  .transform((search) => {
  	const paged =
  		search.starting_after === undefined
  			? search
  			: { ...search, ending_before: undefined };
  	// The lane refuses `to` before `from`. The end gives way, as the newer
  	// cursor does above, so the list still loads.
  	return paged.from !== undefined &&
  		paged.to !== undefined &&
  		paged.to < paged.from
  		? { ...paged, to: undefined }
  		: paged;
  })
  ```

  `usageEventQueryFromSearch` copies `meterQueryFromSearch`. It sets `customer`, sets `eventName` from `event_name`, and converts the days to UTC bounds: `query.from = utcDayStart(search.from)` and `query.to = utcDayEnd(search.to)`. The lane's `to` is inclusive (`timestamp_lte`). Run again. Expect PASS.

- [ ] **D2 Meter form.** Write `ui/tests/meter-write-form.test.ts`:

  ```ts
  import { describe, expect, it } from "vitest";

  import { distinctEventNames } from "../src/components/meter-picker";
  import {
  	emptyMeterForm,
  	meterCreateDirty,
  	slugFromName,
  	validateMeterCreate,
  	validateMeterRename,
  	withMeterName,
  	withMeterSlug,
  } from "../src/routes/meters/write-form";
  import type { MeterFormValues } from "../src/routes/meters/write-form";

  const filled = (patch: Partial<MeterFormValues> = {}): MeterFormValues => ({
  	...withMeterName(emptyMeterForm(), " API calls "),
  	eventName: " api.call ",
  	...patch,
  });

  describe("slugFromName", () => {
  	it("derives a slug the SDK accepts", () => {
  		expect(slugFromName("API calls")).toBe("api-calls");
  		expect(slugFromName("  Café — Orders!! ")).toBe("cafe-orders");
  		expect(slugFromName("GPU_seconds v2")).toBe("gpu-seconds-v2");
  		expect(slugFromName("—")).toBe("");
  	});

  	it("stays within 255 characters without a trailing dash", () => {
  		expect(slugFromName(`${"a".repeat(254)} b`)).toBe("a".repeat(254));
  	});
  });

  describe("the slug box", () => {
  	it("follows the name until the reader types a slug, and again once they clear it", () => {
  		const named = withMeterName(emptyMeterForm(), "API calls");
  		expect(named.slug).toBe("api-calls");
  		const typed = withMeterSlug(named, "calls");
  		expect(withMeterName(typed, "API requests").slug).toBe("calls");
  		const cleared = withMeterSlug(typed, "");
  		expect(withMeterName(cleared, "API requests").slug).toBe("api-requests");
  	});
  });

  describe("validateMeterCreate", () => {
  	it("sends no property for a count, even one typed before switching to Count", () => {
  		expect(
  			validateMeterCreate(
  				filled({ aggregation: "COUNT", aggregationProperty: "quantity" }),
  			),
  		).toEqual({
  			state: "ready",
  			input: {
  				name: "API calls",
  				slug: "api-calls",
  				eventName: "api.call",
  				aggregation: "COUNT",
  			},
  		});
  	});

  	it("requires the property for every other aggregation, and sends it trimmed", () => {
  		expect(
  			validateMeterCreate(
  				filled({ aggregation: "SUM", aggregationProperty: " " }),
  			),
  		).toEqual({
  			state: "invalid",
  			errors: {
  				aggregationProperty:
  					"Enter the event property to aggregate, like quantity",
  			},
  		});
  		expect(
  			validateMeterCreate(
  				filled({
  					aggregation: "LAST_DURING_PERIOD",
  					aggregationProperty: " seats ",
  				}),
  			),
  		).toMatchObject({
  			state: "ready",
  			input: {
  				aggregation: "LAST_DURING_PERIOD",
  				aggregationProperty: "seats",
  			},
  		});
  	});

  	it("names every box the SDK would refuse", () => {
  		expect(
  			validateMeterCreate({
  				...emptyMeterForm(),
  				name: "x".repeat(256),
  				slug: "API calls",
  				slugEdited: true,
  				aggregation: "MAX",
  			}),
  		).toEqual({
  			state: "invalid",
  			errors: {
  				name: "Shorten the name to 255 characters or fewer",
  				slug: "Use lowercase letters and digits joined by single - or _, like api-calls",
  				eventName: "Enter the event name your app reports, like api.call",
  				aggregationProperty:
  					"Enter the event property to aggregate, like quantity",
  			},
  		});
  		expect(
  			validateMeterCreate(filled({ name: " ", slug: "", slugEdited: false })),
  		).toEqual({
  			state: "invalid",
  			errors: { name: "Enter a name", slug: "Enter a slug" },
  		});
  	});
  });

  describe("validateMeterRename", () => {
  	it("sends the trimmed name only when it changed", () => {
  		expect(validateMeterRename("API calls", " API requests ")).toEqual({
  			state: "ready",
  			input: { name: "API requests" },
  		});
  		expect(validateMeterRename("API calls", " API calls ")).toEqual({
  			state: "unchanged",
  		});
  	});

  	it("refuses an empty or over-long name", () => {
  		expect(validateMeterRename("API calls", "  ")).toEqual({
  			state: "invalid",
  			error: "Enter a name",
  		});
  		expect(validateMeterRename("API calls", "x".repeat(256))).toEqual({
  			state: "invalid",
  			error: "Shorten the name to 255 characters or fewer",
  		});
  	});
  });

  describe("meterCreateDirty", () => {
  	it("is clean untouched or with stray whitespace, dirty once a name is typed", () => {
  		expect(meterCreateDirty(emptyMeterForm())).toBe(false);
  		expect(meterCreateDirty({ ...emptyMeterForm(), eventName: "  " })).toBe(
  			false,
  		);
  		expect(meterCreateDirty(withMeterName(emptyMeterForm(), "A"))).toBe(true);
  	});
  });

  describe("distinctEventNames", () => {
  	it("offers each event name once, in order, keeping one the url already holds", () => {
  		expect(
  			distinctEventNames(
  				[
  					{ eventName: "gpu.second" },
  					{ eventName: "api.call" },
  					{ eventName: "api.call" },
  				],
  				"legacy.call",
  			),
  		).toEqual(["api.call", "gpu.second", "legacy.call"]);
  	});
  });
  ```

  Run `bunx vitest run --config ../../vitest.config.ts ui/tests/meter-write-form.test.ts`. Expect FAIL: module not found.

  Implement `meters/write-form.ts`. The verdict shapes copy `checkout-sessions/write-form.ts:53-55,111-149`, and the dirty trace copies `:96-109`. The copy strings match the tests, and the name-length wording is `discounts/write-form.ts:139`'s.

  ```ts
  export const AGGREGATION_LABELS: Record<MeterAggregation, string> = {
  	COUNT: "Count",
  	SUM: "Sum",
  	MAX: "Max",
  	LAST_DURING_PERIOD: "Last during period",
  	LAST_EVER: "Last ever",
  };

  /** A stored aggregation this build does not know still shows, verbatim. */
  export const aggregationLabel = (aggregation: string): string => {
  	const known = meterAggregationSchema.safeParse(aggregation);
  	return known.success ? AGGREGATION_LABELS[known.data] : aggregation;
  };

  const TEXT_MAX = 255;
  /** The SDK's rule, `meter.schema.ts:31`. */
  const SLUG = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/u;

  /** `API calls` → `api-calls`; empty when the name has no letter or digit. */
  export const slugFromName = (name: string): string =>
  	name
  		.normalize("NFKD")
  		.replace(/\p{M}/gu, "")
  		.toLowerCase()
  		.replace(/[^a-z0-9]+/gu, "-")
  		.replace(/^-/u, "")
  		.slice(0, TEXT_MAX)
  		.replace(/-$/u, "");

  export const emptyMeterForm = (): MeterFormValues => ({
  	name: "",
  	slug: "",
  	slugEdited: false,
  	eventName: "",
  	aggregation: "COUNT",
  	aggregationProperty: "",
  });

  export const withMeterName = (
  	values: MeterFormValues,
  	name: string,
  ): MeterFormValues => ({
  	...values,
  	name,
  	slug: values.slugEdited ? values.slug : slugFromName(name),
  });

  /** A cleared box goes back to following the name. */
  export const withMeterSlug = (
  	values: MeterFormValues,
  	slug: string,
  ): MeterFormValues => ({ ...values, slug, slugEdited: slug.trim() !== "" });
  ```

  `validateMeterCreate` trims each box. The name gets "Enter a name" or the length message. The slug gets "Enter a slug", then "Shorten the slug to 255 characters or fewer", then the format message. The event name gets its required message or "Shorten the event name to 255 characters or fewer". For anything but `COUNT`, the property gets its required message or "Shorten the property to 255 characters or fewer". Only when there are no errors does it build `{ name, slug, eventName, aggregation }` and add `aggregationProperty` when `aggregation !== "COUNT"`. `meterCreateDirty` compares `JSON.stringify([name.trim(), slug.trim(), eventName.trim(), aggregation, aggregation === "COUNT" ? "" : aggregationProperty.trim()])` with the empty form's trace. `validateMeterRename` trims. Empty or too long is `invalid`, equal to `current` is `unchanged`, anything else is `ready` with `{ name }`. `distinctEventNames` goes in `meter-picker.tsx` (D5):

  ```ts
  export const distinctEventNames = (
  	meters: readonly { eventName: string }[],
  	keep?: string,
  ): string[] => {
  	const names = new Set(meters.map((meter) => meter.eventName));
  	if (keep !== undefined) names.add(keep);
  	return [...names].sort();
  };
  ```

  Add it together with D5's exports, so the import resolves. Run: PASS. Commit D1–D2: `feat(studio): parse the usage lists' searches and the meter form` — body: "The period is whole UTC days with the To day included, and the SDK reads `[start, end)`, so `end` is the day after To. A count meter sends no aggregation property even when one was typed before switching, since the SDK refuses a property on COUNT."

- [ ] **D3 Usage event form.** In `discounts/write-form.ts`, move the parse out of `unixFrom` (:227-241) into an export placed after `sameCalendarDay` (:246-252), and move `unixFrom`'s doc comment onto it:

  ```ts
  /**
   * A `datetime-local` value as epoch milliseconds, or null. A date-time with
   * no offset parses as local time, which is what the reader chose. The shape
   * is checked first because `Date.parse` accepts far more than the input
   * produces, and a round trip catches a day the calendar does not have.
   */
  export const localDateTimeMs = (text: string): number | null => {
  	const ms = LOCAL_DATE_TIME.test(text) ? Date.parse(text) : Number.NaN;
  	return Number.isNaN(ms) || !sameCalendarDay(text, ms) ? null : ms;
  };
  ```

  `unixFrom` keeps its `empty` branch and becomes `const ms = localDateTimeMs(trimmed); return ms === null ? { state: "invalid", message: DATE_FORMAT } : { state: "ok", value: Math.floor(ms / 1000) };`. Run `bunx vitest run --config ../../vitest.config.ts ui/tests/discount-write-form.test.ts`. Expect PASS, which shows the refactor changed nothing.

  Write `ui/tests/usage-event-write-form.test.ts`:

  ```ts
  import { describe, expect, it } from "vitest";

  import type { MeterSummary } from "../../src/lanes/domain/contract";
  import {
  	emptyUsageEventForm,
  	propertyPrefill,
  	usageEventDirty,
  	validateUsageEventCreate,
  	withEventName,
  } from "../src/routes/usage-events/write-form";
  import type { UsageEventFormValues } from "../src/routes/usage-events/write-form";

  const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

  const meter = (patch: Partial<MeterSummary>): MeterSummary => ({
  	id: "mtr_400d0000-0000-4000-8000-000000c65d40",
  	name: "API calls",
  	slug: "api-calls",
  	eventName: "api.call",
  	aggregation: "SUM",
  	aggregationProperty: "quantity",
  	active: true,
  	createdAt: "2026-01-01T00:00:00.000Z",
  	...patch,
  });

  const METERS = [
  	meter({}),
  	meter({
  		id: "mtr_400d0000-0001-4000-8000-000000c65d41",
  		name: "Seat syncs",
  		slug: "seat-syncs",
  		eventName: "seat.sync",
  		aggregation: "COUNT",
  		aggregationProperty: null,
  	}),
  ];

  const ready: UsageEventFormValues = {
  	...emptyUsageEventForm(),
  	customerId: CUSTOMER,
  	eventName: "api.call",
  	properties: [
  		{ id: "0", key: " quantity ", value: " 3 " },
  		{ id: "1", key: "region", value: "eu-west" },
  		{ id: "2", key: "", value: "" },
  	],
  };

  describe("validateUsageEventCreate", () => {
  	it("sends numbers as numbers, text as text, and no timestamp when the box is empty", () => {
  		expect(validateUsageEventCreate(ready, "key-1")).toEqual({
  			state: "ready",
  			input: {
  				customerId: CUSTOMER,
  				eventName: "api.call",
  				properties: { quantity: 3, region: "eu-west" },
  				idempotencyKey: "key-1",
  			},
  		});
  	});

  	it("sends a typed timestamp as the instant the reader meant", () => {
  		expect(
  			validateUsageEventCreate(
  				{ ...ready, timestamp: "2026-09-15T10:30" },
  				"k",
  			),
  		).toMatchObject({
  			state: "ready",
  			input: { timestamp: new Date("2026-09-15T10:30").toISOString() },
  		});
  	});

  	it("names every box it cannot send", () => {
  		expect(
  			validateUsageEventCreate(
  				{
  					customerId: null,
  					eventName: null,
  					timestamp: "2026-02-30T10:00",
  					properties: [
  						{ id: "0", key: "", value: "3" },
  						{ id: "1", key: "quantity", value: "" },
  						{ id: "2", key: "region", value: "eu" },
  						{ id: "3", key: " region ", value: "us" },
  					],
  				},
  				"k",
  			),
  		).toEqual({
  			state: "invalid",
  			errors: {
  				customer: "Choose a customer with an external ID",
  				eventName: "Choose an event name",
  				properties: {
  					"0": "Give this value a key, or clear it.",
  					"1": "Give this key a value, or remove it.",
  					"3": 'The key "region" is already set above. Rename it, or remove this row.',
  				},
  				timestamp:
  					"Enter a date and time, or leave it empty to record it now",
  			},
  		});
  	});
  });

  describe("withEventName", () => {
  	it("starts a metered event with its property counted once", () => {
  		expect(
  			withEventName(emptyUsageEventForm(), "api.call", METERS).properties,
  		).toEqual([{ id: "0", key: "quantity", value: "1" }]);
  		expect(propertyPrefill(METERS, "seat.sync")).toEqual([]);
  	});

  	it("replaces rows the reader left alone and keeps rows they edited", () => {
  		const picked = withEventName(emptyUsageEventForm(), "api.call", METERS);
  		expect(withEventName(picked, "seat.sync", METERS).properties).toEqual([]);
  		const edited: UsageEventFormValues = {
  			...picked,
  			properties: [{ id: "0", key: "quantity", value: "40" }],
  		};
  		expect(withEventName(edited, "seat.sync", METERS).properties).toBe(
  			edited.properties,
  		);
  	});
  });

  describe("usageEventDirty", () => {
  	it("is clean until something is chosen or typed", () => {
  		expect(usageEventDirty(emptyUsageEventForm())).toBe(false);
  		expect(
  			usageEventDirty({
  				...emptyUsageEventForm(),
  				properties: [{ id: "0", key: " ", value: "" }],
  			}),
  		).toBe(false);
  		expect(
  			usageEventDirty({ ...emptyUsageEventForm(), customerId: CUSTOMER }),
  		).toBe(true);
  	});
  });
  ```

  Run: FAIL. Implement `usage-events/write-form.ts`. The rows are `MetadataRow` (`customers/write-form.ts:29`), and the sheet edits them with `addMetadataRow`, `editMetadataRow` and `removeMetadataRow` (:100-115). Properties go through a `Map` for the same `__proto__` reason as `assembleMetadata` (:220-243), whose key and duplicate messages they reuse. Values are not JSON-parsed as metadata's are, because the contract takes only `string | number`.

  ```ts
  const CUSTOMER_REQUIRED = "Choose a customer with an external ID";
  const EVENT_NAME_REQUIRED = "Choose an event name";
  const KEY_REQUIRED = "Give this value a key, or clear it.";
  const VALUE_REQUIRED = "Give this key a value, or remove it.";
  const TIMESTAMP = "Enter a date and time, or leave it empty to record it now";

  /** A number when the box holds one, so a SUM meter can add it; text otherwise. */
  const NUMBER = /^-?\d+(?:\.\d+)?$/u;
  const propertyValue = (text: string): string | number =>
  	NUMBER.test(text) ? Number(text) : text;

  /** An empty timestamp records the event at submit, not when the sheet opened. */
  export const emptyUsageEventForm = (): UsageEventFormValues => ({
  	customerId: null,
  	eventName: null,
  	properties: [],
  	timestamp: "",
  });

  /** The rows an event name starts with: its meter's aggregation property, counted once. */
  export const propertyPrefill = (
  	meters: readonly MeterSummary[],
  	eventName: string | null,
  ): MetadataRow[] => {
  	const meter = meters.find(
  		(candidate) =>
  			candidate.eventName === eventName &&
  			candidate.aggregationProperty !== null,
  	);
  	const property = meter?.aggregationProperty ?? null;
  	return property === null ? [] : [{ id: "0", key: property, value: "1" }];
  };

  /** Rows as comparable text: blank rows and ids are not part of it. */
  const rowsTrace = (rows: readonly MetadataRow[]): string =>
  	JSON.stringify(
  		rows
  			.map((row) => [row.key.trim(), row.value.trim()])
  			.filter(([key, value]) => key !== "" || value !== ""),
  	);

  /** Rows still showing the previous name's prefill follow the new name; edited rows stay. */
  export const withEventName = (
  	values: UsageEventFormValues,
  	eventName: string | null,
  	meters: readonly MeterSummary[],
  ): UsageEventFormValues => ({
  	...values,
  	eventName,
  	properties:
  		rowsTrace(values.properties) ===
  		rowsTrace(propertyPrefill(meters, values.eventName))
  			? propertyPrefill(meters, eventName)
  			: values.properties,
  });

  export const usageEventDirty = (values: UsageEventFormValues): boolean =>
  	values.customerId !== null ||
  	values.eventName !== null ||
  	values.timestamp.trim() !== "" ||
  	rowsTrace(values.properties) !== "[]";
  ```

  `validateUsageEventCreate(values, idempotencyKey)` sets `customer` and `eventName` when they are null. It walks the rows: a fully blank row is skipped. The first failing rule wins: `KEY_REQUIRED`, then `VALUE_REQUIRED`, then the duplicate message `` `The key "${key}" is already set above. Rename it, or remove this row.` ``. Errors are keyed by row id under `errors.properties`. It trims the timestamp; a non-empty one that `localDateTimeMs` refuses gets `TIMESTAMP`. With no errors it returns `{ customerId, eventName, properties: Object.fromEntries(map), idempotencyKey }`, plus `timestamp: new Date(ms).toISOString()` when one was typed. Run: PASS. Commit: `feat(studio): validate the record usage event form` — body: "Property values become numbers when they look like one, so a SUM meter adds them rather than skipping strings. An empty timestamp lets the SDK stamp the event at submit instead of when the sheet opened."

- [ ] **D4 Client, queries and the missing-meter back link.** Write `ui/tests/usage-page.test.ts`. Copy the harness from `checkout-sessions-page.test.ts:1-71` (`PAIRING`, `CONNECTOR`, `BASE`, `answer`, `stubFetch`, `onlyCall`, `afterEach`), then add:

  ```ts
  const METER = "mtr_400d0000-0000-4000-8000-000000c65d40";
  const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";
  const EVENT = {
  	id: "uev_40130000-0000-4000-8000-000000000001",
  	customerId: CUSTOMER,
  	customerName: "Amina Otieno",
  	externalCustomerId: "usr_amina",
  	eventName: "api.call",
  	properties: { quantity: 3 },
  	timestamp: "2026-09-12T08:00:00.000Z",
  	createdAt: "2026-09-12T08:00:01.000Z",
  };
  const USAGE = {
  	meterId: METER,
  	customerId: CUSTOMER,
  	periodStart: "2026-09-01T00:00:00.000Z",
  	periodEnd: "2026-10-01T00:00:00.000Z",
  	measured: 12,
  	credited: 2,
  	billable: 10,
  };

  describe("domain client usage", () => {
  	it("reads usage for one customer over the period the panel chose", async () => {
  		const calls = stubFetch(answer(USAGE));
  		const client = createDomainClient(CONNECTOR, PAIRING);

  		await expect(
  			client.getMeterUsage(METER, {
  				customer: CUSTOMER,
  				start: USAGE.periodStart,
  				end: USAGE.periodEnd,
  			}),
  		).resolves.toEqual(USAGE);

  		const sent = new URL(onlyCall(calls)[0]);
  		expect(sent.pathname).toBe(`/api/studio/domain/meters/${METER}/usage`);
  		expect(Object.fromEntries(sent.searchParams)).toEqual({
  			customer: CUSTOMER,
  			start: USAGE.periodStart,
  			end: USAGE.periodEnd,
  		});
  	});

  	it("lists usage events with every filter in the lane's names", async () => {
  		const calls = stubFetch(answer({ data: [EVENT], hasMore: false }));
  		const client = createDomainClient(CONNECTOR, PAIRING);

  		await expect(
  			client.listUsageEvents({
  				limit: 50,
  				customer: CUSTOMER,
  				eventName: "api.call",
  				from: "2026-09-01T00:00:00.000Z",
  				to: "2026-09-30T23:59:59.999Z",
  			}),
  		).resolves.toMatchObject({ data: [{ id: EVENT.id }], hasMore: false });

  		const sent = new URL(onlyCall(calls)[0]);
  		expect(sent.pathname).toBe("/api/studio/domain/usage-events");
  		expect(Object.fromEntries(sent.searchParams)).toEqual({
  			limit: "50",
  			customer: CUSTOMER,
  			event_name: "api.call",
  			from: "2026-09-01T00:00:00.000Z",
  			to: "2026-09-30T23:59:59.999Z",
  		});
  	});
  });
  ```

  Run: FAIL (`getMeterUsage` is not a function).

  In `domain-client.ts`, add these type members after :365:
  - `getMeter(id, signal?): Promise<MeterDetail>`
  - `createMeter(input: MeterCreateInput, signal?): Promise<MeterSummary>`
  - `updateMeter(id, input: MeterUpdateInput, signal?): Promise<MeterSummary>`, with the doc "Name and active only: a meter's billing terms are fixed once created."
  - `getMeterUsage(id, query: MeterUsageQuery, signal?): Promise<MeterUsage>`
  - `listUsageEvents(query: UsageEventListQueryInput, signal?): Promise<UsageEventList>`
  - `createUsageEvent(input: UsageEventCreateInput, signal?): Promise<UsageEventSummary>`, with the doc "`idempotencyKey` makes a resubmit a replay."

  Next to `checkoutSessionPath` (:473-474), add `const meterPath = (id: string): string => `${DOMAIN_LANE_BASE}/meters/${encodeURIComponent(id)}`;`. The implementations go after :826 and copy `listCheckoutSessions`/`createCheckoutSession` (:803-819):
  - `getMeter` → `request(meterPath(id), meterDetailSchema, signal)`
  - `createMeter` → POST `${DOMAIN_LANE_BASE}/meters`, `meterSummarySchema`
  - `updateMeter` → POST `meterPath(id)`, `meterSummarySchema`
  - `getMeterUsage` → `request(`${meterPath(id)}/usage?${encodeMeterUsageQuery(query)}`, meterUsageSchema, signal)`
  - `listUsageEvents` → the `encoded === ""` shape over `encodeUsageEventListQuery`, `usageEventListSchema`
  - `createUsageEvent` → POST `${DOMAIN_LANE_BASE}/usage-events`, `usageEventSummarySchema`

  `queries.ts` keys, after :287:

  ```ts
  meter: (clientId: string, id: string): unknown[] => ["domain", clientId, "meter", id],
  meterUsage: (clientId: string, id: string, query: MeterUsageQuery | null): unknown[] =>
  	["domain", clientId, "meter-usage", id, query],
  usageEvents: (clientId: string, query: UsageEventListQueryInput): unknown[] =>
  	["domain", clientId, "usage-events", query],
  ```

  The hooks go after :1138. `useMeter` copies `useCheckoutSession` (:1106-1115). `useUsageEventList` copies `useCheckoutSessionList` (:1094-1104, `keepPreviousData`). `useCreateMeter`, `useUpdateMeter(client, id)` and `useCreateUsageEvent` copy `useUpdateProduct` (:685-697). None needs a stale predicate, because no lane code means the meter moved under the page, and the shared `MutationCache` toast explains every refusal. Invalidating `domain.all` also refetches the events list and any open usage figures, as the spec asks.

  ```ts
  /** No customer picked is no read, not a paused one, so the key carries no stand-in query. */
  export const useMeterUsage = (
  	client: DomainClient,
  	id: string,
  	query: MeterUsageQuery | null,
  ): UseQueryResult<MeterUsage, Error> =>
  	useQuery({
  		queryKey: studioQueryKeys.domain.meterUsage(client.id, id, query),
  		queryFn:
  			query === null
  				? skipToken
  				: ({ signal }) => client.getMeterUsage(id, query, signal),
  		staleTime: 5_000,
  		retry: retryTransportOnly,
  	});
  ```

  (`skipToken` comes from `@tanstack/react-query` ^5.102.8. `useCustomer`'s `enabled` flag (:438-450) would need a fake query in the key.) In `customers/errors.tsx`, import `initialMetersSearch` from `../meters/search` after :13. After :135, add `case "unknown_meter":` returning `<Link to="/meters" search={initialMetersSearch} className={LINK_CLASS}>Back to meters</Link>`. Run: PASS.

- [ ] **D5 Pickers.** In `catalog-pickers.test.ts`, import `usageCustomerOption` and add:

  ```ts
  describe("usageCustomerOption", () => {
  	it("offers a customer with an external id and holds back one without", () => {
  		const named = {
  			firstName: "Amina",
  			lastName: "Achieng",
  			email: "amina@acme.test",
  		};
  		expect(
  			usageCustomerOption(customer({ ...named, externalId: "usr_42" })),
  		).toEqual({
  			id: ID,
  			label: "Amina Achieng",
  			hint: "amina@acme.test",
  			disabled: false,
  		});
  		expect(usageCustomerOption(customer(named))).toEqual({
  			id: ID,
  			label: "Amina Achieng",
  			hint: "Needs an external ID",
  			disabled: true,
  		});
  	});
  });
  ```

  Run: FAIL. In `catalog-pickers.tsx`, after `customerOption` (:348-359):

  ```ts
  /** The SDK finds a usage event's customer by `external_id`, so a customer without one cannot be named. */
  export const NEEDS_EXTERNAL_ID = "Needs an external ID";

  type CustomerChoice = PickerOption & { disabled: boolean };

  export const usageCustomerOption = (
  	customer: CustomerSummary,
  ): CustomerChoice =>
  	customer.externalId === null
  		? { ...customerOption(customer), hint: NEEDS_EXTERNAL_ID, disabled: true }
  		: { ...customerOption(customer), disabled: false };

  const anyCustomerOption = (customer: CustomerSummary): CustomerChoice => ({
  	...customerOption(customer),
  	disabled: false,
  });
  ```

  `CustomerSelect` takes `requireExternalId?: boolean`. At :450, build options with `results.data?.data.map(requireExternalId === true ? usageCustomerOption : anyCustomerOption) ?? []`, and at :530 render `<ComboboxItem key={id} value={id} disabled={option?.disabled}>`. The invoice, subscription and checkout callers omit the prop and behave as before.

  In `meter-picker.tsx`, :16-18 becomes:

  ```ts
  /** Shown in place of the picker when the instance has no active meter. */
  export const NO_METERS =
  	"No active meters yet. Create one under Usage, then come back.";
  ```

  After it, add `export const ACTIVE_METERS: MeterListQueryInput = { active: true, limit: DOMAIN_LIST_LIMIT_MAX };` and `export const ALL_METERS: MeterListQueryInput = { limit: DOMAIN_LIST_LIMIT_MAX };`, and point `MeterPicker`'s C1 query (:43) at `ACTIVE_METERS`. Then add `distinctEventNames` (D2) and two components after :116:
  - **`EventNamePicker`** has `MeterPicker`'s props, except that `onValueChange: (eventName: string | null) => void`. Build it from `MeterPicker`'s body (:42-115) over `useMeterList(client, ACTIVE_METERS)`. Items are `distinctEventNames(rows)`. The input has `aria-label="Event name"`, `translate="no"`, placeholder `"Search event names"` (or `"Loading meters…"`), and empty text `"No active meter takes that event name."`. Each item's hint is its meters' names, `rows.filter(m => m.eventName === name).map(m => m.name).join(", ")`. It keeps the same error notice and `NO_METERS` notice.
  - **`EventNameFilter({ value, onValueChange })`** is a toolbar `Select` over `useMeterList(client, ALL_METERS)`. It follows the status select in `checkout-sessions/list.tsx:130-155`: `items={{ [ALL]: "All event names", ...Object.fromEntries(names.map((n) => [n, n])) }}` with `const ALL = "__all"` (as `webhooks/list.tsx:47`), and `SelectTrigger className="domain-filter" aria-label="Filter by event name"`. `names` is `distinctEventNames(rows, value)`, so an event name from the URL, such as one from "View all", shows in the trigger. It calls `onValueChange(next === ALL ? undefined : next)`.

  Run: PASS. Commit D3–D5: `feat(studio): read and write meters and usage events from the pages` — body: "The record sheet offers only customers with an external ID, because the SDK resolves an event's customer by it; the others stay visible, disabled, with the reason. Usage figures are not read until a customer is picked."

- [ ] **D6 Tab strip and meters list.** `meters/usage-tabs.tsx`, the webhooks head (`webhooks/list.tsx:329-366`) spread over two routes:

  ```tsx
  type UsageView = "meters" | "events";

  /**
   * Usage is two views, each its own route so a filtered link to either
   * survives a reload. Replaced, not pushed, as the webhooks views are: a tab
   * switch is not a back-button stop.
   */
  export const UsageHead = ({ view }: { view: UsageView }): ReactElement => {
  	const navigate = useNavigate();
  	return (
  		<>
  			<h1 className="domain-list__title">Usage</h1>
  			<Tabs
  				value={view}
  				onValueChange={(next: UsageView) => {
  					if (next === view) return;
  					void (next === "meters"
  						? navigate({
  								to: "/meters",
  								search: initialMetersSearch,
  								replace: true,
  							})
  						: navigate({
  								to: "/usage-events",
  								search: initialUsageEventsSearch,
  								replace: true,
  							}));
  				}}
  			>
  				<TabsList aria-label="Usage views">
  					<TabsTrigger value="meters">Meters</TabsTrigger>
  					<TabsTrigger value="events">Events</TabsTrigger>
  				</TabsList>
  			</Tabs>
  		</>
  	);
  };
  ```

  Build `meters/list.tsx`'s `MetersListPage` from `checkout-sessions/list.tsx:45-416` with `getRouteApi("/meters/")`, `useMeterList(client, query)` and `meterQueryFromSearch`.
  - **Head:** `<UsageHead view="meters" />` replaces the `<h1>` (:127).
  - **Tools:** first the status `Select` from `webhooks/list.tsx:96-125`, with labels `{ [ALL]: "All meters", [ACTIVE]: "Active meters", [INACTIVE]: "Inactive meters" }` and aria-label "Filter meters by status". Then a `domain-list__group` holding `<EventNameFilter value={search.event_name} onValueChange={(event_name) => setSearch({ event_name, ...firstPage })} />` and the refresh button. Last, "New meter" (:192-207, read-only label "New meter — unavailable, this connector is read-only").
  - **Hotkeys:** `useListHotkeys({ resource: "meters", hasRows, create: readOnly ? undefined : { label: "Create meter", run: () => setCreating(true) } })`.
  - **Columns:** `HEADERS = ["Name", "Slug", "Event name", "Aggregation", "Property", "Status", "Created"]`, one value per cell:
    - Name: `<Link to="/meters/$id" params={{ id }} state={{ from: "list" }} className="domain-rows__link" title={`Open ${meter.id}`}>` holding `<span className="domain-cell__clip">{meter.name}</span>`.
    - Slug and Event name: `<span translate="no">`.
    - Aggregation: `aggregationLabel(meter.aggregation)`.
    - Property: `meter.aggregationProperty` in `translate="no"`, or a `domain-cell--muted` "—".
    - Status: `<Badge variant="secondary" className="domain-status" data-tone={meter.active ? "positive" : "neutral"}>` with `{meter.active ? "Active" : "Inactive"}`, as `products/detail.tsx:552-558`.
    - Created: `formatDate` with `title={meter.createdAt}`.
  - **Rows:** the whole row opens the meter (:278-292).
  - **Empty copy:** each case is a whole sentence (:102-113):

    ```ts
    const state =
    	search.active === undefined
    		? null
    		: search.active
    			? "active"
    			: "inactive";
    const emptyTitle =
    	search.event_name !== undefined
    		? state === null
    			? `No meters count ${search.event_name}`
    			: `No ${state} meters count ${search.event_name}`
    		: state === null
    			? "No meters yet"
    			: `No ${state} meters`;
    const emptyBody = filtered
    	? "Clear the filters to see every meter."
    	: "Meters appear here once your app, the API or Studio creates one.";
    ```

  - **Pager:** aria-label "Meters per page".
  - **Sheet:** `<MeterCreateSheet open={creating} onOpenChange={setCreating} />`, added in D8.

- [ ] **D7 Meter detail, Rename, Retire/Reactivate.** In `meters/detail.tsx`, build `MeterDetailPage` from the frame in `products/detail.tsx:398-565`: `useBackToList`, a back link to `/meters` with `initialMetersSearch` labelled "Meters", the error panel, and the skeleton. `getRouteApi("/meters/$id")` and `useMeter(client, id)`.
  - **Heading:** `<h1 ref={heading} className="domain-detail__title" tabIndex={-1}>{meter.name}</h1>`. The meta row holds only `<IdChip id={meter.id} label="Copy meter id" />`, because Status and Created are in the card.
  - **Head actions:** outline `sm` buttons, disabled with a `writeLabel` in read-only mode (`products/detail.tsx:441-444,484-549`). "Rename" has the `Pencil` icon. Then `meter.active ? "Retire" : "Reactivate"`.
  - **Actions:** registered on the shape at `checkout-sessions/detail.tsx:322-341`:

    ```ts
    const EDIT_HOTKEY: RawHotkey = { key: "E" };
    // …
    const loaded =
    	detail.error === null && !handshake.readOnly ? detail.data : undefined;
    const active = loaded?.meter.active;
    // Retire and Reactivate have no key: each changes which events the SDK accepts.
    const actions = useMemo<StudioAction[]>(() => {
    	if (active === undefined) return [];
    	return [
    		{
    			id: "meter.rename",
    			label: "Rename meter",
    			group: "This page",
    			hotkey: EDIT_HOTKEY,
    			keywords: ["edit", "name"],
    			run: () => setRenaming(true),
    		},
    		active
    			? {
    					id: "meter.retire",
    					label: "Retire meter…",
    					group: "This page",
    					keywords: ["deactivate", "disable", "archive"],
    					run: () => setToggling(true),
    				}
    			: {
    					id: "meter.reactivate",
    					label: "Reactivate meter…",
    					group: "This page",
    					keywords: ["activate", "enable", "restore"],
    					run: () => setToggling(true),
    				},
    	];
    }, [active]);
    useRegisterActions(actions);
    ```

  - **Meter card:** "Meter", using the local `Field` from `checkout-sessions/detail.tsx:88-100`:
    - Slug and Event name: `domain-field__value--mono` values, `translate="no"`.
    - Aggregation: `aggregationLabel`.
    - Property: the property, or "—".
    - Filter: `filter === null ? "—" : <pre className="domain-metadata__json"><JsonCode value={JSON.stringify(filter, null, 2)} /></pre>`. It is read-only; `domain.css:794-804` scrolls it inside itself.
    - Status: the D6 badge.
    - Created and Updated: `formatDateTime` with `title`.
  - **Usage for a customer:** `MeterUsageCard({ meterId })`. Import `@senly/ui/field` as `Field as FormField`, `FieldControl`, `FieldError`, `FieldLabel`, because `Field` is taken locally.

    ```tsx
    const [customerId, setCustomerId] = useState<string | null>(null);
    const [period, setPeriod] = useState(() => currentMonthUtc(new Date()));
    const verdict = usagePeriodQuery(customerId, period.from, period.to);
    const usage = useMeterUsage(
    	client,
    	meterId,
    	verdict.state === "ready" ? verdict.query : null,
    );
    const errors = verdict.state === "invalid" ? verdict : {};
    ```

    Title `<h2 className="domain-card__title">Usage for a customer</h2>`. Then `<div className="usage-period">` holds three fields:
    - a `FormField name="usage-customer"` with `FieldLabel` "Customer" and `CustomerSelect name="usage-customer" label="Customer" placeholder="Search by name, email or phone" className="usage-period__customer"`;
    - a `FormField name="usage-from" invalid={errors.from !== undefined}` with `FieldLabel` "From (UTC)", `<FieldControl type="date" value={period.from} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} />` and a `FieldError`;
    - the same for "To (UTC)".

    Below the row:
    - No customer: `<p className="domain-panel__empty">Pick a customer to see their usage for this period.</p>`.
    - `usage.error`: `<DomainErrorPanel error={usage.error} onRetry={() => void usage.refetch()} />`.
    - Otherwise: `<div className="domain-fields" aria-busy={usage.isFetching}>` with `Field`s "Measured", "Credited" and "Billable". Each is `usage.data === undefined ? <Skeleton className="domain-line domain-line--id" /> : COUNT.format(usage.data.measured|credited|billable)` (`const COUNT = new Intl.NumberFormat()`). A period that fails validation keeps the last figures and shows the inline errors.

  - **Prices on this meter:** columns "Price", "Product", "Model", "Status", in a `domain-related-table` (`checkout-sessions/detail.tsx:224-277`).
    - Price: `<Link to="/prices/$id" params={{ id: price.id }} className="domain-row-link">{formatPriceAmount(price)}</Link>` (`products/detail.tsx:103`).
    - Product: `productName === null ? <span className="domain-cell--muted">Deleted product</span> : <Link to="/products/$id" …><span className="domain-cell__clip">{price.productName}</span></Link>`, as in `prices/list.tsx:441-459`.
    - Model: `PRICING_MODEL_LABELS[price.model]` (`products/detail.tsx:83`).
    - Status: `priceStatus(price)` in a `domain-status` badge with `statusTone` (`prices/detail.tsx:70`, `prices/list.tsx:466-473`).
    - Empty: "No price bills on this meter yet."
  - **Recent events:** a `domain-card__head` holds the title and `<Link to="/usage-events" search={{ ...initialUsageEventsSearch, event_name: meter.eventName }} className="domain-field__link" aria-label={`View all ${meter.eventName} events`}>View all</Link>`. The table columns are "Customer", "External ID", "Properties", "Timestamp", and the cells reuse D9's `UsageEventCustomer` and `formatProperties`. Event name is left out: every row has this meter's. Empty: "No usage events for this meter yet."
  - **Price detail link:** in `prices/detail.tsx:387-408`, replace the explorer link and its comment with `<Link to="/meters/$id" params={{ id: meter.id }} className="domain-row-link" title={`Open ${meter.id}`}>{meter.name}</Link>`. Drop `ExternalLink` from :15 and the `../database/search` import at :42; nothing else uses them.

  `meters/write.tsx`, part one:
  - **`MeterRenameSheet({ meter, open, onOpenChange })`** has the Sheet frame from `checkout-sessions/write.tsx:266-424` (`customer-sheet`, `DiscardGuard`, `SubmitButton`), with title "Rename meter" and description "Only the name changes. The event name and aggregation stay as they are." Add one local `TextField`, copied from `discounts/write.tsx:129-179` with its `mono` flag, labelled "Name". Seed it with `meter.name` when `open` turns true (`useEffect([open])`). It is dirty when `name.trim() !== meter.name`. On submit, `validateMeterRename(meter.name, name)` gives one of three results:
    - `invalid`: set the error and focus `[name="name"]`.
    - `unchanged`: close.
    - `ready`: `useUpdateMeter(client, meter.id).mutate(input, { onSuccess: (next) => { toast({ title: "Meter renamed", description: next.name }); onOpenChange(false); } })`.

    Submit "Rename meter".

  - **`MeterActiveDialog({ meter, landing, open, onOpenChange })`** is `CheckoutSessionExpireDialog` (`checkout-sessions/write.tsx:428-509`), with the same opener and `returnFocus`. The layout effect that records the opener also reads `setRetiring(meter.active)`, so the copy does not flip when the refetched meter arrives during the close. Submit calls `update.mutate({ active: !retiring }, { onSuccess: (next) => { toast({ title: next.active ? "Meter reactivated" : "Meter retired", description: next.name }); moved.current = true; onOpenChange(false); } })`. There is no stale branch.
    - Retire: title "Retire this meter?", description "It stops accepting new usage events. You can reactivate it later.", buttons "Cancel" and destructive "Retire meter".
    - Reactivate: title "Reactivate this meter?", description "It accepts new usage events again.", buttons "Cancel" and default-variant "Reactivate meter".

- [ ] **D8 New meter sheet.** `MeterCreateSheet({ open, onOpenChange })` in `meters/write.tsx` uses the same Sheet frame. Title "New meter", description "Creates a usage meter. Its event name and aggregation can't change later." (ruling 1). Fields, top to bottom, in one `customer-sheet__grid`:
  - Name: `withMeterName`.
  - Slug (`mono`): `withMeterSlug`, with hint "Filled in from the name until you edit it."
  - Event name (`mono`): placeholder "api.call", hint "The event name your app sends with each usage event."
  - Aggregation: a `Select` in a `Field` as `discounts/write.tsx:320-338`, with `items={AGGREGATION_LABELS}` and `meterAggregationSchema.safeParse(next)` guarding `onValueChange`.
  - Property (`mono`): rendered only when `values.aggregation !== "COUNT"`. Placeholder "quantity", hint "The numeric event property the meter aggregates."

  Every change goes through `setValues`. On submit, `validateMeterCreate`; if invalid, set the errors and call `focusFirstInvalid(body, ["name", "slug", "eventName", "aggregationProperty"], errors)` (`invoices/write.tsx:94`). If ready, `useCreateMeter(client).mutate(input, { onSuccess: (meter) => { toast({ title: "Meter created", description: meter.name }); setValues(emptyMeterForm()); onOpenChange(false); void navigate({ to: "/meters/$id", params: { id: meter.id } }); } })`. Close and discard copy `:244-261`, using `meterCreateDirty`. Submit "Create meter". Commit D6–D8: `feat(studio): meters list and detail with rename, retire and create` — body: "Only a meter's name and active flag can change; the event name, aggregation and property decide how every price on it bills, so a change there means a new meter. Retire and Reactivate have a button and a palette entry but no key, because either one changes which events the SDK accepts."

- [ ] **D9 Events list and Record usage event sheet.** `usage-events/list.tsx` exports:

  ```ts
  /** One value for the cell: the bag as `key=value` pairs in stored order. */
  export const formatProperties = (
  	properties: Record<string, string | number>,
  ): string => {
  	const pairs = Object.entries(properties).map(
  		([key, value]) => `${key}=${value}`,
  	);
  	return pairs.length === 0 ? "—" : pairs.join(", ");
  };
  ```

  It also exports `UsageEventCustomer({ event })`. When `customerId === null` it renders a `domain-cell--muted` "—". Otherwise it renders `<Link to="/customers/$id" params={{ id: event.customerId }} className="domain-rows__link" title={event.customerName ?? event.customerId}>`, showing `customerName` in `domain-cell__clip` or `shortId(customerId)` in `translate="no"` (the markup of `checkout-sessions/list.tsx:293-310`).

  `UsageEventsListPage` is built from `checkout-sessions/list.tsx:45-416` with `getRouteApi("/usage-events")`, `useUsageEventList` and `usageEventQueryFromSearch`.
  - **Head:** `<UsageHead view="events" />`.
  - **Tools:** in order:
    - the `CustomerSelect` filter with its clear button (:156-178);
    - `EventNameFilter`;
    - two date filters, each `<InputGroup className="usage-date-filter"><InputGroupInput type="date" value={search.from ?? ""} aria-label="From date" onChange={(e) => setSearch({ from: e.target.value === "" ? undefined : e.target.value, ...firstPage })} /><InputGroupAddon><InputGroupText>From</InputGroupText></InputGroupAddon></InputGroup>`. The second is "To" / "To date". The addon is the visible label a date box needs, because it has no placeholder;
    - refresh;
    - "Record usage event" (`Plus` icon; read-only label "Record usage event — unavailable, this connector is read-only").
  - **Hotkeys:** `useListHotkeys({ resource: "usage_events", hasRows, create: readOnly ? undefined : { label: "Record usage event", run: () => setRecording(true) } })`.
  - **Columns:** `HEADERS = ["Event", "Customer", "External ID", "Event name", "Properties", "Timestamp"]`:
    - Event: `<span className="domain-row-link__id" translate="no" title={event.id}>{shortId(event.id)}</span>`.
    - Customer: `<UsageEventCustomer event={event} />`.
    - External ID and Event name: `translate="no"`.
    - Properties: `<span className="domain-cell__clip" translate="no" title={formatProperties(p)}>{formatProperties(p)}</span>`.
    - Timestamp: `formatDateTime` with `title`.
  - **Keys:** a usage event has no page, so the Customer cell carries the row's one `domain-rows__link`. J and K step through it, and Enter opens the customer. The row itself takes no click.
  - **Empty copy:**
    - Filtered: title "No usage events match these filters", body "Clear the filters to see every usage event.", and Clear filters, which resets `customer`, `event_name`, `from` and `to`.
    - Unfiltered: "No usage events yet", body "Usage events appear here as your app reports usage, or when you record one from Studio."
  - **Pager:** aria-label "Usage events per page".

  `UsageEventRecordSheet({ open, onOpenChange })` in `usage-events/write.tsx` is built on `CheckoutSessionCreateSheet` (`checkout-sessions/write.tsx:134-425`). It copies the idempotency key block (:166-180) word for word: minted on open, and minted again inside `change`. The sheet reads `const meters = useMeterList(client, ACTIVE_METERS).data?.data ?? []`, the same cache entry the picker reads. Title "Record usage event", description "Records a test event the way your app would, against an active meter." Fields:
  - **Customer:** `CustomerSelect name="customer" label="Customer" requireExternalId`.
  - **Event name:** `EventNamePicker name="eventName"`, with `onValueChange={(eventName) => change((c) => withEventName(c, eventName, meters))}`.
  - **Properties:** a `customer-sheet__section` titled "Properties". Its rows copy `MetadataEditor`'s markup (`customers/write.tsx:213-303`) with:
    - names `property.${row.id}.key` / `.value`;
    - aria-labels `Property key, ${named}`, `Property value for ${named}` and `Remove property ${named}`;
    - add button "Add property".

    `MetadataEditor` itself cannot be reused: its labels and "Add metadata" name metadata.

  - **Timestamp:** `type="datetime-local"`, with the hint "Leave empty to record it now." (the `TextField` shape of `discounts/write.tsx:455-464`).

  On invalid submit, `focusFirstInvalid` walks `["customer", "eventName", ...values.properties.map((row) => `property.${row.id}.key`), "timestamp"]` over `{ customer, eventName, ...Object.fromEntries(Object.entries(errors.properties ?? {}).map(([id, message]) => [`property.${id}.key`, message])), timestamp }`. On success: `toast({ title: "Usage event recorded", description: event.id })`, reset to `emptyUsageEventForm()` and close. The list stays where it is; the `domain.all` invalidation refetches it and any open usage figures. Submit "Record event". Commit: `feat(studio): usage events list and record sheet` — body: "The sheet mints its idempotency key on open and again on every edit, so a double submit records one event while an edited form never replays the previous one. A usage event has no page of its own, so the customer cell is the row's link."

- [ ] **D10 Nav, router, CSS.** Add to `router-phase3.test.ts`:

  ```ts
  describe("phase 5 usage wiring", () => {
  	it("makes the Usage item a live link on G then U", () => {
  		const usage = itemById("usage");
  		expect([usage.to, usage.goKey, usage.phase]).toEqual([
  			"/meters",
  			"U",
  			undefined,
  		]);
  		expect(routableNavItems()).toContain(usage);
  	});

  	it("lights the Usage row on a meter and on the Events tab", () => {
  		expect(activeNavTo("/meters/mtr_400d0000")).toBe("/meters");
  		expect(activeNavTo("/usage-events")).toBe("/meters");
  		expect(activeNavTo("/events")).toBe("/events");
  	});
  });
  ```

  And to `nav-title.test.ts`:

  ```ts
  it("names the Usage tabs by their own pages", () => {
  	expect(pageTitle("/meters")).toBe("Usage · Senly Studio");
  	expect(pageTitle("/meters/mtr_400d0000-0000-4000-8000-000000c65d40")).toBe(
  		"mtr_400d…5d40 · Usage · Senly Studio",
  	);
  	expect(pageTitle("/usage-events")).toBe("Usage events · Senly Studio");
  });
  ```

  Run `bunx vitest run --config ../../vitest.config.ts ui/tests/router-phase3.test.ts ui/tests/nav-title.test.ts`. Expect FAIL.

  **`nav.ts`.** `NavItem` gains `/** Sibling paths this row also owns, lit as its own: Usage's Events tab. */ alsoOwns?: readonly string[];`. :162 becomes `{ id: "usage", label: "Usage", icon: GaugeIcon, to: "/meters", goKey: "U", alsoOwns: ["/usage-events"] }`. `activeNavTo` (:253-266) keeps the longest prefix across each item's `to` and `alsoOwns`, and still returns the item's `to`:

  ```ts
  let active: string | undefined;
  let matched = 0;
  for (const item of routableNavItems()) {
  	const to = item.to;
  	if (to === undefined) continue;
  	for (const path of [to, ...(item.alsoOwns ?? [])]) {
  		const inside =
  			path === "/"
  				? pathname === "/"
  				: pathname === path || pathname.startsWith(`${path}/`);
  		if (inside && path.length > matched) {
  			active = to;
  			matched = path.length;
  		}
  	}
  }
  return active;
  ```

  Add one sentence to the doc comment: "`alsoOwns` lights an item on a sibling route, such as a tab that is its own page." In `pageTitle` (:283), the section branch also requires the path to sit under the item's own `to`: `to !== undefined && item !== undefined && (to === "/" || pathname === to || pathname.startsWith(`${to}/`))`. A sibling path falls through to the section-name fallback, which gives "Usage events".

  **`router.tsx`.** Add the imports `MeterDetailPage`, `MetersListPage` and `metersSearchSchema` after :26, and `UsageEventsListPage` and `usageEventsSearchSchema` after :41. After :231, add `metersRoute` (path `/meters`), `metersListRoute` (`/`, `validateSearch: (input) => metersSearchSchema.parse(input)`) and `meterDetailRoute` (`$id`), copied from :214-231. `usageEventsRoute` is one route like `logsRoute` (:328-334): path `/usage-events`, `validateSearch: (input) => usageEventsSearchSchema.parse(input)`, `component: UsageEventsListPage`. In the tree after :352, add `metersRoute.addChildren([metersListRoute, meterDetailRoute])` and `usageEventsRoute`.

  **`domain.css`.** Append after :1767, placement only (interface-craft §1):

  ```css
  /* The usage card's customer and period: one row that wraps, controls at their own width. */
  .usage-period {
  	display: flex;
  	flex-wrap: wrap;
  	align-items: flex-start;
  	gap: 8px 12px;
  }

  .usage-period > .senly-field {
  	flex: 0 1 auto;
  	min-width: 0;
  }

  .usage-period > .senly-field:first-child {
  	flex: 1 1 240px;
  }

  /* A date filter in the events toolbar keeps its label and date on one line. */
  .usage-date-filter {
  	flex: 0 0 auto;
  	width: auto;
  }

  @media (max-width: 40rem) {
  	.usage-period > .senly-field {
  		flex: 1 1 100%;
  	}

  	.usage-date-filter {
  		flex: 1 1 10rem;
  	}
  }
  ```

  Run: PASS. Then `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests`, `bun run check-types`, `bunx oxlint packages/studio packages/ui` and `bunx oxfmt <changed files>`. Commit: `feat(studio): open usage from the nav on G then U` — body: "Meters and Events are separate routes under one Usage row, so the row stays lit on the Events tab; the tab title still names the page actually open."

- [ ] **D11 Browser pass** (drive the running app; no new suite). Run `cd apps/studio-fixture && printf 'bun run up && bun run seed\n' | newgrp docker`. Start Studio from the root with `bun packages/studio/src/cli.ts ./apps/studio-fixture/src/senly.ts --dev-ui --no-open`, and run `bun run dev:ui` in `packages/studio`. Use `browser` in Eval. Every psql check below is `printf "docker exec senly-studio-fixture-pg psql -U postgres -d senly_studio -c \"<sql>\"\n" | newgrp docker`, where `<uuid>` is the public id without its `mtr_` or `cus_` prefix. Record:
  - **Numbers:** `document.documentElement.scrollWidth <= innerWidth` on `/meters`, `/meters/<id>`, `/usage-events` and each of the three sheets open, at 360 and 1440 (768 and 1024 too). At both widths:
    - the list toolbars' controls and the tab strip share a vertical centre within 1px (`getBoundingClientRect`);
    - `.usage-period`'s three fields stay inside the card's content box (right edge ≤ card right minus padding);
    - at 360 the figures grid is one column and nothing clips.

    Measure the Active/Inactive badge text and the date inputs' text against their rendered backgrounds in light and dark, and record the ratios and token values.

  - **Copy:** verbatim `"Retire this meter?"`, `"It stops accepting new usage events. You can reactivate it later."`, `"Needs an external ID"`, `"Usage event recorded"`, `"Record event"`, `"Create meter"` and `"View all"`. A DOM scan and `git grep "Create one through the API"` both find nothing.
  - **Keys:** G then U lands on `/meters`. On both lists, J, K and Enter work, and N opens the sheet. `E` on a detail opens Rename. ⌘K lists "Retire meter…" on an active meter and "Reactivate meter…" on an inactive one, and no single key opens either dialog. After confirming, `document.activeElement` is the `<h1>`.
  - **Search healing:** `/meters?active=maybe&limit=7` heals to the defaults. `/usage-events?from=2026-09-30&to=2026-09-01` drops `to`. "View all" on the API calls meter lands on `/usage-events?event_name=api.call`, and the filter shows it. `/meters/mtr_00000000-0000-4000-8000-000000000000` shows the error panel with "Back to meters".
  - **Create:** create "Test events", slug left derived, event `test.event`, Sum over `quantity`. Choosing Count hides Property. psql `select name, slug, event_name, aggregation, aggregation_property, active from meters where slug = 'test-events'` returns `Test events | test-events | test.event | SUM | quantity | t`.
  - **Rename and status:** after "Rename meter", `select name from meters where id = '<uuid>'` has the new name. After Retire, `select active …` is `f`, the list's Inactive filter shows the meter, and the price form's meter picker no longer offers it. After Reactivate, it is `t`.
  - **Record:** the customer list shows customers without an external ID as disabled with "Needs an external ID", and a click does not select them. Picking `api.call` prefills `quantity = 1`. Set it to 5 and double-click "Record event". `select count(*) from usage_events where created_at > now() - interval '1 minute'` is 1, and `select properties, timestamp from usage_events order by created_at desc limit 1` shows `{"quantity": 5}` at about now.
  - **Figures:** on the API calls meter, pick that customer. The default period is the current UTC month. Measured equals `select coalesce(sum((properties->>'quantity')::numeric), 0) from usage_events where customer_id = '<uuid>' and name = 'api.call' and timestamp >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`, and it rises by 5 without a reload after another record. Credited is 0, and Billable equals Measured. A To date before From shows "Choose a To date on or after the From date" and sends no request (check the network log).
  - **Price link:** the price detail's Meter field opens `/meters/<id>`.

  Run `bun run seed` afterwards. Report anything not exercised as not verified.

- [ ] **D12 Docs.** Fill `### D. Pages` under "As built" in `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, in the checkout spec's D format. Start with the branch and what shipped, then list the deviations with the code winning:
  - the tab strip is two routes under one nav row (`alsoOwns`), with the title "Usage events" on that tab;
  - the Customer cell is the events list's row link, because a usage event has no page;
  - an empty timestamp records at submit;
  - the price detail's Meter field now opens the meter page;
  - the picker's `NO_METERS` copy;
  - any break D11 found.

  In `docs/superpowers/specs/2026-09-08-senly-studio-design.md`:
  - The row-5 note (:1307) becomes "same — invoices, subscriptions, checkout and usage shipped (see each Phase 5 spec's As built)".
  - The paragraph at :1395-1401 gains "Usage shipped after it — meters list and detail with Rename, Retire and Reactivate, a New meter sheet, the usage events list, per-customer usage for a chosen period, and a sheet that records a test usage event — as designed in `docs/superpowers/specs/2026-09-29-studio-usage-phase5-design.md`, with two SDK fixes to meter events and the meter list filter, the fixture's usage data, the domain lane's meter routes and the pages. Benefits gets its own spec and stays a disabled nav entry carrying its phase number, as does **Phase 6**, the jobs page." That replaces "Usage and benefits get their own specs and stay disabled nav entries carrying their phase number, as does **Phase 6**, the jobs page."

  Commit: `docs(studio): record what the usage pages shipped`.

Verify: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests`, `bun run check-types`, `bunx oxlint packages/studio packages/ui`.
