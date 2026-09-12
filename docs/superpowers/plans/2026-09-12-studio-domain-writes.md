# Studio Domain Writes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Phase 2's write half — a customer can be created, updated and deleted from Studio, and every one of those writes runs the same endpoint the public API serves, so validation, the event, the audit row and the webhook fan-out all fire.

**Architecture:** The instance publishes the params-aware callable tree it already builds as `senly.$api`; the domain lane calls it and never touches SQL. Three new routes join the lane's GET table, the connector reads and caps the body, and a mutating request against a read-only connector is refused before any callable runs. Read-only becomes the default outside Development, and the connector journals every RPC — reads included — as `studio:dev`.

**Tech Stack:** TypeScript, zod, better-call endpoints, TanStack Query + Router, React 19, vitest, Docker (postgres:16-alpine + redis for the write tests).

**Spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md`

## Global Constraints

- Every domain mutation runs through an SDK callable. Never write a customer through `adapter` / `internalAdapter` from this lane: that path skips validation, the event, the audit row and the webhook fan-out, which is the entire reason the lane exists.
- `API behavior === Studio behavior`. Where the lane and the API could differ, the lane mirrors the API — including the verb: update is `PUT /customers/:id`, not PATCH.
- Wire errors stay one code, one status. The lane's vocabulary becomes `invalid_query` (400), `unknown_customer` (404), `domain_unavailable` (501), `read_only` (403), `invalid_input` (400), `write_failed` (500), `method_not_allowed` (405).
- A driver or callable message never crosses the wire. It goes to the connector's own output, where the developer who started it can read it, and the caller gets a fixed sentence — the discipline `lanes/domain/errors.ts` already applies to reads.
- Input schemas are derived from the SDK's own `customerCreateSchema` / `customerUpdateSchema`, never hand-written. If the lane's idea of a valid customer drifts from the SDK's, the callable rejects what the form accepted.
- `STUDIO_ACTOR = "studio:dev"` is the connector journal's actor and at most the free-form `actor_id` varchar. It is **never** `actor_type`: that column is the Postgres enum `audit_actor('PROVIDER','SYSTEM','API')` and adding a member is a migration this plan does not perform.
- Tests run from `packages/studio` with `bunx vitest run --config ../../vitest.config.ts tests` (the same command covers `ui/tests`), and from `packages/senly` with `bunx vitest run --config ../../vitest.config.ts tests`.
- `bunx oxfmt` and `bunx oxlint src` clean before each commit; commits are atomic and conventional, scoped `(studio)` or `(senly)`.
- `connector.ts`, `launch.ts` and `contract.ts` are each edited by more than one task. Line numbers in this plan are HEAD of 2026-09-12: re-read the file and anchor on the named construct before editing.

## Decisions taken before drafting

Four findings changed the shape of this plan. They are recorded here because an implementer who hits them mid-task will otherwise assume the plan is wrong.

**1. The instance surface cannot drive `:id` routes today.** `wrapEndpoints` (`packages/senly/src/init/base.ts:57-79`) flattens every callable to `(data?) => endpoint({ body: data })` and drops `params`, so `senly.customers.update(...)` throws on `ctx.params`. The params-aware callables exist — `toPaymentEndpoints` (`packages/senly/src/api/payment-endpoints.ts:110`) — and are what the API's own tests invoke, but they are not exported. Task 1 publishes the tree the instance already built as `$api` rather than re-exporting the builder, because Studio types the loaded instance structurally on purpose: its copy of `@senly/core` may be a different release than the app's, and rebuilding the tree from Studio's own core would graft one release's endpoints onto another release's context.

**2. `studio:dev` is not representable in the audit enum.** `audit_logs.actor_type` is a closed Postgres enum and every customer route hardcodes `AuditActor.API`. Actor attribution as the spec describes it (~line 942) therefore needs either a migration or caller-actor plumbing through `packages/senly` — real work outside this plan. What this plan delivers is the connector-side journal, where `studio:dev` is recorded faithfully. The gap is stated, not papered over.

**3. In-process calls lose HTTP statuses and the router's error mapping.** `toPaymentEndpoints` sets `asResponse: false`, so `ctx.json` returns the bare value and never sets a status — a create resolves 200, not 201, and the lane supplies the 201 itself. `router()`'s `onError` (`packages/senly/src/api/index.ts:767-843`), which maps pg `23505`/`23514`/`23502` onto 409/400, never runs in process. Harmless for customers, because `createCustomer` pre-checks and throws its own 409, but a genuine API-vs-Studio divergence for any future resource that does not. Flagged for core, not worked around in the lane.

**4. The SDK exports no schemas, so Task 2 adds a browser-safe `@senly/core/schemas` subpath.** `contract.ts` is imported by the UI bundle, so importing `.` would drag the whole SDK into the browser. The new subpath re-exports the version barrel only, and every module under it imports nothing but `zod` and the shared constants.

Out of scope, stated once: the spec's `schemaHash` drift guard on mutating requests (~line 150) does not exist anywhere in `packages/studio` today and is not designed here. Neither is the `--env` override (~line 938); only `NODE_ENV` classification is.

---

## Unverified assumptions

This plan was drafted against the repo, not against a running build, so a
handful of claims are marked `[UNCONFIRMED]` at the end of the task that
relies on them — Task 1 (line ~397) and Task 3 (line ~2341) carry all of
them. Each names its fallback. Read your task's block before you start: they
are the places where the plan could be wrong, and none of them is a design
question, only an unexecuted command.

## Notes on the fixed contract

Everything below is read off the repo at HEAD of 2026-09-12. Two items contradict the batch context and one is unverified.

**1. `asResponse: true` does not give the lane a `Response` for route failures — the mapping is `EndpointError` → `cause` → `statusCode`.** `createPaymentEndpoint`'s `runHandler` wraps _every_ handler failure in `EndpointError` (`packages/senly/src/api/index.ts:924-931`), which is not an `APIError`, so `isAPIErrorWithHeaders` (`payment-endpoints.ts:140`) is false and the `.catch` rethrows it — it escapes as a throw whatever `asResponse` says. Only better-call's pre-handler validation failure (`endpoint.mjs:25`, `new APIError(400, { code: "VALIDATION_ERROR" })`) comes back as `{ response, status }` and gets turned into a `Response`. The status-to-envelope normalisation lives in `router()`'s `onError` (`api/index.ts:767-843`), which in-process calls never reach. Consequences the plan above encodes: `apiStatus` walks the `cause` chain structurally, and the lane calls **without** `asResponse` (the resolved value is then the route's already-validated payload — no `Response`, no JSON round-trip). I have told `DraftCoreExport`, whose Task 1 draft recommends the opposite.

**2. Success statuses do not survive an in-process call, so the lane sets its own.** `toPaymentEndpoints` sets `internalContext.asResponse = false` (`payment-endpoints.ts:133`), and better-call's `ctx.json` returns the bare value without touching `responseStatus` when `asResponse` is false (`context.mjs:71-78`). So `ctx.json(customer, { status: 201 })` inside `createCustomer` yields `status: undefined` in-process and the callable resolves 200. The lane's 201 on `POST /customers` is therefore the _lane's_ choice, matching what the HTTP route answers — not something forwarded. Nothing in the lane may branch on the callable's status.

**3. `router()`'s `onError` is also where driver errors become 4xx, and in-process calls skip it — but customers are unaffected.** `createPersistenceApiError` (`api/index.ts:294-358`) maps pg `23505`/`23514`/`23502` onto 409/400 ApiErrors, and it only runs in the router. For customers this costs nothing: `createCustomer` catches its own unique conflict and throws `ApiError(…, "CUSTOMER_ALREADY_EXISTS", 409)` in the handler (`routes/customers/index.ts:447-452`), so the duplicate-email case maps correctly through the lane. It will matter for the next resource whose route does _not_ pre-check a constraint: studio would report `write_failed`/500 where the api answers 409. The fix belongs in core (normalise before the endpoint returns, or run the same normaliser in `toPaymentEndpoints`), not in the lane — a second copy of that mapping in studio is exactly the drift this phase exists to prevent. Flagging, not drafting around it.

**4. `customerCreateInputSchema` cannot come from `@senly/core` as it stands: the SDK exports no schemas.** `packages/senly/src/index.ts` exports `createSenly`, `createSenlyEndpoint`, `DEFAULT_VERSION`, `SenlyOptions`, the four namespace re-exports and `./plugins` — no api schemas — and the exports map has only `.`, `./redis`, `./storage`, `./plugins`, `./openapi`. Since `contract.ts` is imported by the browser bundle (`packages/studio/ui/src/lib/domain-client.ts` and four other UI modules import it by relative path), importing `.` would also drag the whole SDK into the UI. Hence the new `./schemas` subpath in Task 2 Step 3: `src/schemas/index.ts` re-exports only the version barrel, and every module under it imports nothing but `zod`, `@senly/shared` enums and the two pure-zod helpers `utils/metadata.ts` / `utils/public-id.ts`. The alternative — types from `@senly/core` and hand-written runtime zod in studio — is the drift the contract forbids.

**5. A write test needs Redis as well as Postgres.** `initSenly` throws `"Redis is required. Please provide a Redis client!"` before it builds anything (`packages/senly/src/init/base.ts:213-215`), so a booted instance — the only thing that has `$api` — needs both containers. Task 2's write describe is gated on `integrationUnavailableReason() ?? redisUnavailableReason()`. This is stated in the plan, but it is a real cost: on a machine without Docker the event-parity case does not run, and there is no weaker version of it worth writing.

**6. The `op` values and `matchDomainRoute`'s new signature are a breaking change to a function siblings may be reading.** `matchDomainRoute` returns `DomainMatch` instead of `DomainRoute | null`, because the connector cannot otherwise tell 404 from 405 (today the method gate runs before matching, so the question never arose). Its only callers are `connector.ts:344` and `tests/domain-lane.test.ts`; both are updated in Tasks 2-3. If Task 5's journal calls it, it needs the new shape.

**7. The missing `runWithAdapter` is benign for this phase, and the implementer should not "fix" it.** `senly.handler` wraps the router in `runWithAdapter(ctx.adapter, …)` (`init/base.ts:308-322`); an in-process callable has no such wrapper, so the adapter AsyncLocalStorage store is unset when the handler starts. Nothing breaks: `getCurrentAdapter(fallback)` returns the passed adapter when there is no store (`context/transaction.ts:25-36`), and `atomicStateChange` opens its own store through `runWithTransaction` (`atom/atomic-state-change.ts:28`, `transaction.ts:77-105`), so the customer write, its event row and its audit row still commit together. The one real difference is `pendingHooks` queued OUTSIDE a transaction by `queueAfterTransactionHook`, which only `plugins/lifecycle.ts` and `queue/workers/worker.ts` do — no customer route, and no plugin in the fixture. If a later phase writes through a resource with plugin lifecycle hooks, that is where to look.

`[UNCONFIRMED]` marks, all narrow:

- `[UNCONFIRMED]` **The studio UI production bundle resolving `@senly/core/schemas`.** The subpath is pure zod and `ui/vite.config.ts` builds with conditions `["module", "browser", "default"]`, which lands on `./dist/schemas/index.js` — but I did not run `bun run build:ui`, and I was told not to. The dev server uses `dev-source` → `src/schemas/index.ts`. If the production build complains, the fallback is a type-only import in `contract.ts` plus the runtime schemas in a server-side module, which costs the UI its client-side validation.
- `[UNCONFIRMED]` **`bun build`'s handling of the `@/core/...` alias in `src/schemas/index.ts`'s dependencies.** The existing entrypoints already import through that alias, so the build clearly resolves it; I did not run `bun run build` in `packages/senly` to prove it for this entry specifically.
- `[UNCONFIRMED]` **`process.env.SENLY_STUDIO = "1"` inside the write describe.** `packages/senly/tests/context/init-studio-mode.test.ts:68-89` saves and restores it around each case because vitest shares the process. The plan sets it in `beforeAll` without restoring; if `packages/studio`'s suite ever gains a case that asserts non-studio boot behaviour, that becomes cross-test pollution. Worth a `afterAll` restore if the implementer sees any other test read the variable.
- `[UNCONFIRMED]` **The exact `allow` header ordering `"GET, POST"`.** It is the order the routes appear in `domainRoutes`, which the assertion in Step 1 pins. If the implementer reorders the table, that assertion moves with it — it is pinning a real header value, not an incidental one, so it should be updated rather than loosened.
- `[UNCONFIRMED]` **Whether `fetch` surfaces the 400 for the oversize case before the socket closes.** The `content-length` pre-check makes the tested path deterministic (the connector answers before reading a byte), so this only matters for a chunked upload, which no test sends.

---

### Task 1: `senly.$api` — the params-aware callable tree on the instance

**Why this shape, and not a new export path**

The instance surface cannot drive a `:id` route today. `initSenly` builds the params-aware tree at `packages/senly/src/init/base.ts:274-276`:

```ts
const rateLimiters = createRateLimiters();
const { api } = getEndpoints<Options>(senlyContext, rateLimiters);
const wrappedApi = wrapEndpoints(api);
```

`api` is the return of `toPaymentEndpoints` (`packages/senly/src/api/index.ts:727-732`), whose leaves accept the full `UserInputContext` — `{ body, query, params, headers, asResponse }` (`packages/senly/src/api/payment-endpoints.ts:64-67, :114-116`). `wrapEndpoints` then flattens every leaf to `(data?) => endpoint({ body: data })`, or `{ query: data }` for GET/DELETE (`init/base.ts:67-73`), and **`params` has no path through that closure at all**. Only `...wrappedApi` is spread onto the returned object (`init/base.ts:327`), so `senly.customers.update(...)` reaches `PUT /customers/:id` with `ctx.params` undefined and the handler dies on `const { id } = ctx.params`.

So the whole problem is that the object the instance _already has in hand_ is thrown away one line after it is built. Option (a) — publish it — is the change:

- **It reuses the tree the instance built.** `$api: api` is the same object `wrapEndpoints` consumes. One `createEndpointTree` call, one `createRateLimiters()` facade, per instance. No second construction, no new build entrypoint (`packages/senly/package.json:86` enumerates `build:js` entrypoints explicitly, so a subpath export would mean editing the build too), no new `exports` key.
- **Option (b) is actively wrong here, not merely heavier.** `packages/studio/src/server/launch.ts:102-113` types the loaded instance _structurally_ on purpose, with the reason written down: "the app's copy of @senly/core may be a different release, and what matters is that the object structurally carries what generation reads." With (b), Studio would import `getEndpoints` from **its own** bundled `@senly/core` and apply it to the **app's** `$context` — grafting one release's endpoint tree, schemas and middleware onto another release's context, which is exactly the mismatch `launch.ts` exists to avoid. It would also need `createRateLimiters` made public, and would leave Studio's writes running through a tree the app never built. (a) has no version surface at all: Studio calls whatever the app's own core put on the instance.
- **`wrapEndpoints` does have the right objects at that point** — the check the lean asked for. `api`'s leaves are the wrapped callables, complete with `.path` and `.options` copied on (`payment-endpoints.ts:207-208`); that is why `wrapEndpoints` can read `endpoint.options?.method` at `init/base.ts:68`. Nothing needs to move or be rebuilt.
- **No type cycle is introduced.** `types/payment.ts:8` already does `import type { createEndpointTree } from "../api"`, and `../api` imports `./payment-endpoints` (`api/index.ts:27`). Adding `import type { WrappedPaymentEndpoints } from "../api/payment-endpoints"` to `types/payment.ts` adds no runtime edge (type-only) and no edge that is not already there.
- **No tree-shaking consequence.** The tree is already constructed unconditionally at `init/base.ts:275` and already retained through `wrappedApi`. Holding a second reference to a live object adds one property slot and zero reachable code.

Taking (a).

**Files:**

- Modify: `packages/senly/src/types/payment.ts` (imports, lines 8–12; `Payment` member list, lines 28–42)
- Modify: `packages/senly/src/init/base.ts` (returned object literal, lines 303–329 — add one property; nothing above line 303 changes)
- Test: `packages/senly/tests/init/instance-api-surface.integration.test.ts` (create)

Not touched by this task: every file under `packages/senly/src/api/routes/**`, `packages/senly/src/api/payment-endpoints.ts`, `packages/senly/src/api/middlewares/**`, `router`/`getRouterEndpoints` in `packages/senly/src/api/index.ts`, and `packages/senly/package.json` — no new `exports` key and no new `build:js` entrypoint, which is half the point of choosing (a). (Task 2 does add `"./schemas"` to that exports map and to the `build:js` list for the zod barrel Studio's contract imports; that edit is Task 2's alone, so the two tasks do not collide on the file.) If a diff in this task reaches any of these, it is wrong.

**Interfaces:**

- Consumes: `getEndpoints` (`packages/senly/src/api/index.ts:722`), already imported at `init/base.ts:9`; `WrappedPaymentEndpoints<E extends EndpointTree>` (`packages/senly/src/api/payment-endpoints.ts:41`), already exported; `createEndpointTree` (`packages/senly/src/api/index.ts:480`), already imported as a type at `types/payment.ts:8`.
- Produces: a new required member on `Payment<Options>`:

```ts
$api: WrappedPaymentEndpoints<ReturnType<typeof createEndpointTree>>;
```

Each leaf is `(context?: Partial<InputContext & EndpointContext>) => Promise<unknown>` carrying `path: string` and `options: EndpointOptions` (`payment-endpoints.ts:23-39`). For the three routes this phase needs:

```ts
senly.$api.customers.create({ body }); // POST   /customers
senly.$api.customers.update({ params: { id }, body }); // PUT    /customers/:id
senly.$api.customers.delete({ params: { id } }); // DELETE /customers/:id
```

The resolved value is the route's own already-validated payload — `result.response` at `payment-endpoints.ts:194`, i.e. the `CustomerResponse` object, no envelope and no `Response`.

**Do not call these with `asResponse: true`, and do not expect HTTP semantics from them.** Two things the transport owns do not cross into the in-process call, both verified in source:

- **No status.** `toPaymentEndpoints` forces `internalContext.asResponse = false` (`payment-endpoints.ts:133`), and better-call's `ctx.json` returns the bare value and never touches `responseStatus` when `asResponse` is false (`better-call/dist/context.mjs:70-71`, `:67-69`, `:79-81`). So the create route's `return ctx.json(result, { status: 201 })` (`api/routes/customers/index.ts:445`) drops the 201: `result.status` is `undefined` (`endpoint.mjs:38`) and an `asResponse: true` wrapper call would hand back a 200 (`payment-endpoints.ts:165-169`).
- **No error Response.** `createPaymentEndpoint`'s `runHandler` wraps _every_ handler failure in `EndpointError` (`api/index.ts:924-931`), which extends plain `Error` with a `cause` and carries no `statusCode` (`packages/errors/src/index.ts:226-229`). `isAPIErrorWithHeaders` is therefore false (`utils/is-api-error.ts:9-19`) and the wrapper's `.catch` rethrows (`payment-endpoints.ts:139-147`) — so a route-thrown failure such as the 409 `CUSTOMER_ALREADY_EXISTS` (`routes/customers/index.ts:447-452`) escapes as a **throw**, whatever `asResponse` says. Only failures better-call raises _before_ the handler (body-schema validation) come back as `{ response, status }` and get `toResponse`d. The status→envelope normalisation lives in `router()`'s `onError` (`api/index.ts:767-843`), which an in-process call never reaches.

So Task 2 calls without `asResponse` and maps failures structurally by walking the `.cause` chain for a numeric `statusCode` — which catches both `EndpointError → ApiError` and a bare better-call `APIError` without any cross-package `instanceof`. That mapping belongs to Task 2; Task 1 only guarantees the handler runs and the write commits. (Credit: `DraftLaneWrites` caught this while drafting Task 2; both halves were re-verified against source here.)

- Studio-side consumption (stated here so Task 2 matches, implemented there): `launch.ts`'s `VersionedInstance` gains an **optional** `$api?`, declared with Studio's own structural type, exactly as `$context?: Promise<ReferenceContext>` is declared at `launch.ts:112`. An app booted on a core release predating this task has no `$api`, and Task 2's lane must degrade on its own routes rather than fail the connector boot — the `launch.ts:184-192` pattern.

---

- [ ] **Step 1: Write the failing test**

Create `packages/senly/tests/init/instance-api-surface.integration.test.ts`. The harness is the one `packages/senly/tests/context/init-studio-mode.test.ts` uses for booting a real instance (Redis harness + `SENLY_STUDIO=1` + `NODE_ENV=development`, which is what skips `validateEnvironment` at `init/base.ts:245`), plus the Postgres harness every write-path integration suite uses (`packages/senly/tests/support/pg-harness.ts:35-48`). The test passes `version: DEFAULT_VERSION` explicitly; it is not strictly required — `createPaymentContext` normalizes `options.version` to `DEFAULT_VERSION` before it reaches the context (`src/context/create-payment-context.ts:171-179, :204`), which is what keeps `versionMiddleware`'s `ctx.context.options.version!` (`src/api/middlewares/version.ts:7-10`) safe — but pinning it keeps the asserted response shapes tied to one api version instead of to whatever the default becomes.

```ts
/**
 * The in-process callable surface Studio's domain lane drives.
 *
 * Two claims, both about `:id` routes:
 *  - `senly.$api` carries the params-aware callables, so `PUT /customers/:id`
 *    is reachable in process and its write lands in Postgres.
 *  - the flattened top-level surface (`senly.customers.*`, built by
 *    `wrapEndpoints`) does not, and cannot be made to — it forwards only
 *    `body`/`query`, which is the whole reason `$api` exists.
 *
 * Real Postgres and real Redis: the point is that the write commits through
 * the same handler the HTTP router serves, and a fake adapter cannot show that.
 */
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSenly } from "@/core/init";
import { resetRedis } from "@/core/redis";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const unavailable = integrationUnavailableReason() ?? redisUnavailableReason();
const describeIntegration = unavailable ? describe.skip : describe;

describeIntegration("instance in-process api surface", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;

	let database: TestDatabase;
	let redis: TestRedis;
	let client: Redis;
	let senly: Payment<SenlyOptions>;

	beforeAll(async () => {
		// The worker/scheduler boot gate and the environment validator both read
		// process.env live, so the sentinel must be set before createSenly runs.
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";

		database = await createTestDatabase();
		redis = await createTestRedis();
		client = new Redis({
			host: redis.host,
			port: redis.port,
			lazyConnect: true,
		});
		await client.connect();
		// init() installs a module-level Redis singleton; reset it so this suite
		// owns a clean boot regardless of execution order.
		resetRedis();

		senly = createSenly<SenlyOptions>({
			appName: "instance-api-surface-test",
			baseURL: "http://127.0.0.1:0",
			secret: "instance-api-surface-secret",
			version: DEFAULT_VERSION,
			// `database` accepts a DBAdapterInstance factory
			// (src/types/db/adapter/index.ts:118); the harness hands back an
			// adapter already bound to the disposable database.
			database: () => database.adapter,
			// SAFETY: bridge ioredis' overloaded method signatures onto the
			// adapter's structural client surface — init-studio-mode.test.ts and
			// the rate-limit suite do the same; the client is fully compatible.
			redis: ioRedisAdapter({ client: client as never }),
		});

		// Fail loudly here if the instance never boots, rather than inside a
		// route call where the failure reads as a route bug.
		await senly.$context;
	});

	afterAll(async () => {
		// BullMQ Queue instances hold ioredis connections; close them so the
		// suite exits cleanly even when an assertion fails.
		const queues = await senly?.$queues;
		await Promise.allSettled(
			Object.values(queues ?? {}).map((queue) => queue.close()),
		);
		resetRedis();
		client?.disconnect();
		await redis?.teardown();
		await database?.teardown();

		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
	});

	beforeEach(async () => {
		await database.reset();
	});

	// No `asResponse`: the wrapper forces better-call's own `asResponse` to
	// false (payment-endpoints.ts:133), so `ctx.json(result, { status: 201 })`
	// resolves to the bare payload and the 201 is not observable in process.
	// The payload is the route's validated CustomerResponse.
	const createThroughApi = async (email: string) => {
		const created = (await senly.$api.customers.create({
			body: { email, first_name: "Ada" },
		})) as { id: string; first_name: string; email: string };
		expect(created).toMatchObject({ email, first_name: "Ada" });
		expect(created.id).toMatch(/^cus_/);
		return created;
	};

	it("drives POST /customers and PUT /customers/:id in process", async () => {
		const created = await createThroughApi("studio-writes@example.com");

		const updated = (await senly.$api.customers.update({
			params: { id: created.id },
			body: { first_name: "Grace" },
		})) as { id: string; first_name: string };

		expect(updated).toMatchObject({ id: created.id, first_name: "Grace" });

		// The update committed, not just echoed: read it back through the
		// harness's own adapter, outside the instance.
		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Grace" });
	});

	it("exposes the routed path on each callable", async () => {
		expect(senly.$api.customers.create.path).toBe("/customers");
		expect(senly.$api.customers.update.path).toBe("/customers/:id");
		expect(senly.$api.customers.delete.path).toBe("/customers/:id");
	});

	it("cannot reach a :id route through the flattened top-level surface", async () => {
		const created = await createThroughApi("flattened@example.com");

		// `wrapEndpoints` replaces each endpoint with a bare closure that
		// forwards only `body`/`query` (src/init/base.ts:67-73), so the
		// top-level callable is a different function that carries no route
		// identity and can never populate `ctx.params`.
		expect(Object.hasOwn(senly.$api.customers.update, "path")).toBe(true);
		expect(Object.hasOwn(senly.customers.update, "path")).toBe(false);

		await expect(
			senly.customers.update({ first_name: "Hopper" }),
		).rejects.toThrow();

		// And nothing was written — the flattened surface is not a slower path
		// to the same result, it is no path at all.
		expect(
			await database.internalAdapter.findCustomerById(created.id),
		).toMatchObject({ id: created.id, first_name: "Ada" });
	});
});
```

Two notes for whoever runs this.

`senly.customers.update({ first_name: "Hopper" })` type-checks without any cast: `FlattenEndpoint` (`types/payment.ts:18-27`) gives that callable the parameter `z.infer<typeof customerUpdateSchema>`. The _cast-free negative we wanted_ — passing `params` to it — is not expressible, because `params` is an excess property on that type; that is precisely the defect, and it is asserted structurally (`Object.hasOwn(..., "path")`) plus behaviourally (rejects, and no row changed) rather than with a cast. Do not add `as never` to force a `params` call through; it would assert nothing a reader could trust.

If `createSenly<SenlyOptions>({...})` fights the options literal, mirror `init-studio-mode.test.ts:95-106` and use `createSenly({...} as never)` with `let senly: Payment<never>`. Prefer the explicit type argument: under `Options = never` the `$api` member's own type still resolves (it does not depend on `Options`), but `senly.customers.update` does, and the negative assertion needs it.

- [ ] **Step 2: Run it and watch it fail**

Run, from `packages/senly`:

```bash
bunx vitest run --config ../../vitest.config.ts tests/init/instance-api-surface.integration.test.ts
```

Expected: FAIL — `Property '$api' does not exist on type 'Payment<SenlyOptions>'` at type-check, and at runtime `senly.$api` is `undefined`, so `senly.$api.customers.create` throws `TypeError: Cannot read properties of undefined`. If instead the suite reports skipped, Docker or Redis is unavailable (`pg-harness.ts:94-95`, `redis-harness.ts`); the task is not verifiable in that environment — start Docker rather than weakening the test.

- [ ] **Step 3: Declare `$api` on `Payment`**

In `packages/senly/src/types/payment.ts`, add the import beside the existing `../api` type import (line 8) and the member beside the other `$`-prefixed members.

```ts
import type { createEndpointTree } from "../api";
import type { WrappedPaymentEndpoints } from "../api/payment-endpoints";
```

```ts
$schema: SchemaInput;
/**
 * The endpoint tree exactly as the HTTP router serves it: every route's
 * own middleware chain and schemas, over this instance's context — the
 * value `getEndpoints` builds and `wrapEndpoints` then flattens onto the
 * top level of this object.
 *
 * Use it when a call needs more than a body: the flattened top-level
 * callables (`senly.customers.update(...)`) forward only `body`/`query`
 * and therefore cannot address a `:id` route. These take the full input
 * context — `{ body, query, params, headers, asResponse }` — so
 * `senly.$api.customers.update({ params: { id }, body })` runs the same
 * handler `PUT /customers/:id` runs, in process.
 */
$api: WrappedPaymentEndpoints<ReturnType<typeof createEndpointTree>>;
logger: PublicLogger;
```

The generic instantiation is sound for free: `getEndpoints` already passes `createEndpointTree`'s return straight into `toPaymentEndpoints<E extends EndpointTree>` with no cast (`api/index.ts:726-730`), so `ReturnType<typeof createEndpointTree>` satisfies the same `EndpointTree` constraint `WrappedPaymentEndpoints` imposes.

- [ ] **Step 4: Assign it in `initSenly`**

In `packages/senly/src/init/base.ts`. Siblings are editing other files in this phase but not this one; still, re-read the returned object literal before editing — anchor on the `$schema,` line inside the `return {` at the end of `initSenly`, not on a line number.

`api` is already destructured at line 275 and already consumed at line 276; the edit is one property, next to the other `$` members:

```ts
		$queues: senlyContext.then((ctx) => ctx.internalQueues),
		$schema,
		// The same tree `wrapEndpoints` flattens below — published so a caller
		// holding this instance can address a `:id` route. Building a second
		// tree instead would mean a second rate-limiter facade and a surface
		// that can drift from the one the router serves.
		$api: api,
		logger,
		...wrappedApi,
		...pluginNamespaces,
	} as unknown as Payment<Options>;
```

`$api` must stay **above** `...wrappedApi` only as a matter of reading order — there is no key collision, because `wrappedApi`'s keys are the tree's top-level namespaces (`agents`, `customers`, `checkout`, `products`, … — `api/index.ts:481-697`) and none begins with `$`.

One honesty note to carry into review: `getEndpoints` returns `api as typeof endpoints` (`api/index.ts:732`), i.e. the value is already declared as the _unwrapped_ tree there, and the whole `initSenly` return is `as unknown as Payment<Options>` (`init/base.ts:329`), so nothing type-checks `$api: api` against the member declared in Step 3. Do **not** "fix" that cast in this task — `wrapEndpoints`' parameter is `Record<string, EndpointLike>` whose leaf is `(data?: unknown) => Promise<unknown>`, and under `strictFunctionTypes` the honestly-typed `WrappedPaymentEndpoint` leaf (`(context?: UserInputContext) => …`) is not assignable to it, so re-typing `getEndpoints` cascades into `wrapEndpoints`. The test in Step 1 is what keeps the declared type and the runtime value honest; that is why it drives a real route rather than only asserting the property exists.

- [ ] **Step 5: Run the test and watch it pass**

Run: same command as Step 2. Expected: 3 passed.

- [ ] **Step 6: Verify — one handler, two transports**

Everything Phase 2 rests on is the claim that a Studio write behaves exactly like the API write. This step is how an implementer _checks_ that instead of trusting it. It changes no files; record the four findings in the PR description.

1. **One definition site for the handlers.** `createEndpointTree` (`api/index.ts:480`) is where `customers` is assembled (`api/index.ts:510-516`) from `createCustomer` / `updateCustomer` / `deleteCustomer` (`api/routes/customers/index.ts:223`, `:594`, `:923`). Both surfaces come from it: `getEndpoints` calls it at `api/index.ts:726` (what `$api` publishes), and `getRouterEndpoints` calls it at `api/index.ts:744` (what `router` mounts, `api/index.ts:748-752`). Confirm there is no third construction and no route module imported anywhere else:

```bash
cd packages/senly && grep -rn "createEndpointTree" src
```

Expect four hits: the definition (`api/index.ts:480`), `getEndpoints` (`:726`), `getRouterEndpoints` (`:744`), and the route-signature collector in `context/init.ts:129`.

2. **The two surfaces are separate endpoint _objects_, not separate behaviour — say it precisely.** The HTTP handler calls `router(ctx)` per request (`init/base.ts:318`), and `getRouterEndpoints` builds a fresh tree with its own `createRateLimiters()` (`api/index.ts:744`), so the wrapped objects are not `===` the ones on `$api`. Nothing behavioural follows from that: `createRateLimiters` returns stateless middleware facades over `RateLimitStore`, whose only operation is `redis.consume("rl:" + key, …)` (`src/redis/rate-limit.ts:5-15`, `src/redis/store.ts:3-8`). Every bucket lives in Redis under one keyspace, so both surfaces consume the same limits. What is shared is the route definition, the `use` chain, the schemas, and the `PaymentContext` — not a JS object identity.

3. **The effects live in the handler, not in the transport.** Events and audit rows are written inside the route body, on both paths: `atomicStateChange` at `api/routes/customers/index.ts:375` (create), `:795` (update), `:1041` (delete), and `runPostCommitEffects` at `:423`, `:848`, `:1090`. Read `toPaymentEndpoints` (`api/payment-endpoints.ts:97-214`) and confirm it only injects context, isolates request state and formats the result — it emits nothing and skips nothing. So an `$api` write produces the same `events` row, the same `audit_logs` row and the same post-commit dispatch an HTTP write produces. Check it against the database the Step 1 test used:

```bash
# with the suite paused, or re-run the create through $api against a harness db
psql "$CONNECTION_STRING" -c "select action, actor_type, object_type from audit_logs order by created_at"
psql "$CONNECTION_STRING" -c "select type, object_type from events order by created_at"
```

Expect `CREATE`/`UPDATE` rows with `actor_type = 'API'` and `customer.created`/`customer.updated` events — identical to what the HTTP route writes. `actor_type` is `'API'` for in-process writes too, because the route hardcodes `AuditActor.API` (`:405`, `:814`, `:1071`) and there is no caller-actor plumbing; that is the constraint behind this phase's decision to journal `studio:dev` in the connector's own journal rather than migrate the `audit_actor` enum. Do not change it here.

4. **The deltas an in-process call does carry.** Each is something the _transport_ owns, not the handler — write them down so nobody later reads them as bugs, and so Task 2 owns the third one deliberately:
   - `toPaymentEndpoints` builds its `internalContext` with no `request` (`api/payment-endpoints.ts:120-129`), so `ctx.request` is `undefined` and the audit row's `ip_address` / `user_agent` are `undefined` (`api/routes/customers/index.ts:410-414`, `:822-826`). `runPostCommitEffects` declares `request?: Request` (`api/utils/post-commit-effects.ts:11-14`), so this is supported.
   - The HTTP edge wraps the handler in `runWithAdapter` (`init/base.ts:319`); `$api` calls do not. Nothing in the write path requires it: `getCurrentAdapter` falls back to its argument when there is no store (`context/transaction.ts:25-36`), `queueAfterTransactionHook` runs the hook immediately when there is none (`:132-147`), and the transactional path establishes its own store with its own drained `pendingHooks` inside `runWithTransaction` (`:95-113`). The Step 1 test is the empirical half of this: the update commits and reads back.
   - **The HTTP status and the error envelope are not the handler's, and do not cross.** `toPaymentEndpoints` sets `internalContext.asResponse = false` (`api/payment-endpoints.ts:133`), so better-call's `ctx.json` returns the bare payload and never records a status (`better-call/dist/context.mjs:70-71`, `:67-69`) — the create route's `ctx.json(result, { status: 201 })` (`api/routes/customers/index.ts:445`) resolves as a payload with `result.status === undefined` (`better-call/dist/endpoint.mjs:38`). And `runHandler` wraps every handler failure in `EndpointError` (`api/index.ts:924-931`), which is a plain `Error` with a `cause` (`packages/errors/src/index.ts:226-229`), so `isAPIErrorWithHeaders` is false (`utils/is-api-error.ts:9-19`) and the wrapper rethrows it (`api/payment-endpoints.ts:139-147`) instead of shaping a response. The `status`/`code` envelope callers see over HTTP is produced by `router()`'s `onError` (`api/index.ts:767-843`), which no in-process call passes through. So: **same handler, same writes, same domain error object — no HTTP status, no envelope.** The phase's property is that the _behaviour_ is identical, not that the transport is; Task 2 re-derives status from the thrown error's `.cause` chain.

- [ ] **Step 7: Commit**

```bash
git add packages/senly/src/types/payment.ts packages/senly/src/init/base.ts packages/senly/tests/init/instance-api-surface.integration.test.ts
git commit -m "feat(senly): expose the params-aware endpoint tree as \$api"
```

---

#### `[UNCONFIRMED]` in this task

- Confirmed since drafting: `TestRedis` is `{ connection, host, port, teardown }` (`tests/support/redis-harness.ts:17-24`) and `redisUnavailableReason()` is exported at `:39`; `findCustomerById(customerId): Promise<CustomerResponse | null>` (`src/db/adapters/internal-adapter.ts:2049-2051`) returns the mapped row directly, so the `toMatchObject` assertions stand as written. Neither is `[UNCONFIRMED]`.
- `[UNCONFIRMED]` `createSenly<SenlyOptions>({...})` accepting the options literal without a cast. `Options & {}` at `src/init/index.ts:9` and `database?: … | DBAdapterInstance` at `src/types/init.ts:96-114` both look satisfied, and `DBAdapterInstance = (options: SenlyOptions) => DBAdapter<Options>` (`src/types/db/adapter/index.ts:118-120`) accepts `() => database.adapter`, but the literal was not compiled. Step 1 states the fallback.
- `[UNCONFIRMED]` That a create through `$api` enqueues nothing that needs a running worker. `runPostCommitEffects` dispatches webhook deliveries for the event, and with no webhook endpoints registered there should be none; the studio-mode boot creates queues but no workers (`tests/context/init-studio-mode.test.ts:91-114`), so an enqueue would still succeed. Not executed.
- `[UNCONFIRMED]` Exact failure text of `senly.customers.update({...})`. The route reads `ctx.params` with params absent, so it rejects; the message comes from better-call's validation or a `TypeError`, and the test deliberately asserts `.rejects.toThrow()` plus an unchanged row rather than pinning wording.

### Task 2: The write half of the domain lane

**Files:**

- Modify: `packages/senly/package.json` (`exports` map :32-79, `build:js` script :88) — add the `./schemas` subpath
- Modify: `packages/studio/src/lanes/domain/contract.ts` (error-code block :34-46; append the write contract after :245)
- Modify: `packages/studio/src/lanes/domain/errors.ts` (:18-56 — the status table and `toDomainError`)
- Modify: `packages/studio/src/lanes/domain/read.ts` (header :1-19; `SdkCustomer` :61-71)
- Create: `packages/studio/src/lanes/domain/actor.ts`
- Create: `packages/studio/src/lanes/domain/write.ts`
- Modify: `packages/studio/src/lanes/domain/index.ts` (imports :16-33, re-exports :35-59, `DomainLane`/`DomainRoute` :61-87, `createDomainLane` :89-167, `domainRoutes` :199-244, `matchDomainRoute` :261-275)
- Modify: `packages/studio/src/server/launch.ts` (`VersionedInstance` :107-113, `createDomainLane` call :184-192)
- Test: `packages/studio/tests/domain-lane.test.ts`

**Interfaces:**

- Consumes (Task 1): `senly.$api` — the params-aware callable tree, reached structurally, never by importing `Payment`. Call shapes: `create({ body })`, `update({ params: { id }, body })`, `delete({ params: { id } })`.
- Consumes (SDK): `customerCreateSchema`, `customerUpdateSchema` from the new `@senly/core/schemas` subpath.
- Produces:
  - `customerCreateInputSchema`, `customerUpdateInputSchema`, `customerDeletedSchema` + `CustomerCreateInput`, `CustomerUpdateInput`, `CustomerDeleted` (contract)
  - `domainErrorCodeSchema` gains `read_only`, `invalid_input`, `write_failed`; `DOMAIN_ERROR_STATUS` gains `403`, `400`, `500`
  - `domainOpSchema`, `type DomainOp = "overview.read" | "customers.list" | "customers.get" | "customers.create" | "customers.update" | "customers.delete"`
  - `STUDIO_ACTOR = "studio:dev"` (`lanes/domain/actor.ts`)
  - `type DomainWriteCallable`, `type DomainWriteCallables`, `createCustomer(api, input)`, `updateCustomer(api, customerId, input)`, `deleteCustomer(api, customerId)` (`lanes/domain/write.ts`)
  - `toDomainError(cause, fallback?: "domain_unavailable" | "write_failed")`
  - `DomainLane` gains `createCustomer(input: unknown): Promise<CustomerSummary>`, `updateCustomer(customerId: string, input: unknown): Promise<CustomerSummary>`, `deleteCustomer(customerId: string): Promise<CustomerDeleted>`
  - `DomainRoute` gains required `op: DomainOp`, widened `method`, and `handle(url: URL, body?: unknown)`
  - `matchDomainRoute(routes, url, method): DomainMatch` (was `DomainRoute | null`) — consumed by Task 3
  - `createDomainLane({ ctxPromise, api, now? })`

**Notes for the implementer before you start:**

- `read.ts`'s header (:11-14) currently says _"Writes are not this lane's business at all."_ That sentence becomes false in this task. Step 13 rewrites it; do not leave it.
- `index.ts` and `connector.ts` are edited by sibling tasks in this phase. Re-read both immediately before editing and anchor on the named construct, not on the line numbers above.
- The whole point of routing writes through `senly.$api` is that the callable runs the _same_ endpoint the HTTP router serves, so validation, the event, the audit row and the webhook fan-out all fire. Never write a customer through `adapter`/`internalAdapter` from this lane; that path skips all four.

- [ ] **Step 1: Write the failing contract test**

Append to `packages/studio/tests/domain-lane.test.ts`. This describe needs no Docker — it is the part of this task a machine without a container runtime still proves.

```ts
describe("domain lane write contract", () => {
	it("takes its idea of a valid customer from the sdk's own schema", () => {
		// A phone number the API refuses must not pass the form: if the lane
		// keeps its own copy of this rule, studio accepts payloads the
		// instance then rejects, and the user sees a 400 from nowhere.
		expect(
			customerCreateInputSchema.safeParse({
				email: "ada@example.com",
				first_name: "Ada",
				phone_number: "0700000001",
			}).success,
		).toBe(false);

		expect(
			customerCreateInputSchema.safeParse({
				email: "ada@example.com",
				first_name: "Ada",
				phone_number: "+254700000001",
			}).success,
		).toBe(true);

		// Studio never pins the row's uuid: that is a machine-to-machine
		// affordance with no field behind it, and a pinned id can collide.
		expect(
			customerCreateInputSchema.parse({
				id: "01923f3a-7c2e-7000-8000-000000000001",
				email: "ada@example.com",
				first_name: "Ada",
			}),
		).not.toHaveProperty("id");
	});

	it("refuses an update that changes nothing", () => {
		expect(customerUpdateInputSchema.safeParse({}).success).toBe(false);
		expect(
			customerUpdateInputSchema.safeParse({ email: "new@example.com" }).success,
		).toBe(true);
	});

	it("answers every error code with exactly one status", () => {
		expect(DOMAIN_ERROR_STATUS.read_only).toBe(403);
		expect(DOMAIN_ERROR_STATUS.invalid_input).toBe(400);
		expect(DOMAIN_ERROR_STATUS.write_failed).toBe(500);
		// A code the schema names but the table cannot answer would reach the
		// connector as `undefined` and serialize as a 200.
		for (const code of domainErrorCodeSchema.options) {
			expect(DOMAIN_ERROR_STATUS[code]).toBeGreaterThan(0);
		}
	});
});
```

Extend the file's existing import of `../src/lanes/domain/contract` (:33-39) with the new names:

```ts
import {
	CUSTOMERS_LIMIT_DEFAULT,
	customerCreateInputSchema,
	customerUpdateInputSchema,
	DOMAIN_LANE_BASE,
	domainErrorCodeSchema,
	encodeCustomerListQuery,
} from "../src/lanes/domain/contract";
```

and add `DOMAIN_ERROR_STATUS` to the existing `../src/lanes/domain/errors` import (:40).

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: FAIL — `customerCreateInputSchema` is not exported from `../src/lanes/domain/contract`.

- [ ] **Step 3: Implement the contract**

First give `@senly/core` a browser-safe schemas entrypoint. `packages/senly/src/schemas/index.ts` already exists and re-exports the version barrel; every module under it imports only `zod`, `@senly/shared` enums and the two pure-zod helpers `utils/metadata.ts` and `utils/public-id.ts`, so it carries no node API into the studio UI bundle. Add the subpath to `packages/senly/package.json` `exports`, after the `./plugins` entry:

```json
    "./schemas": {
      "dev-source": {
        "types": "./src/schemas/index.ts",
        "default": "./dist/schemas/index.js"
      },
      "types": "./dist/schemas/index.d.ts",
      "import": "./dist/schemas/index.js",
      "default": "./dist/schemas/index.js"
    },
```

and add its source to the `build:js` entry list so `dist/schemas/index.js` exists:

```json
    "build:js": "bun build ./src/index.ts ./src/plugins/builtin.ts ./src/redis/index.ts ./src/storage/index.ts ./src/api/openapi/generate.ts ./src/schemas/index.ts --outdir ./dist --root ./src --target node --format esm --sourcemap=linked --packages external",
```

Now `packages/studio/src/lanes/domain/contract.ts`. Add the import above the existing `import * as z from "zod";` (:18):

```ts
import {
	customerCreateSchema,
	customerUpdateSchema,
} from "@senly/core/schemas";
import * as z from "zod";
```

Replace the error-code block (:34-46) with:

```ts
/**
 * Errors the lane reports with a stable code so the UI can explain them:
 * - `unknown_customer`: no such customer on this instance (or it is deleted).
 * - `domain_unavailable`: the instance's `$context` never booted — or it
 *   exposes no callable surface to write through — so the request is not
 *   possible at all. Nothing the caller can fix.
 * - `invalid_query`: the request's query string did not parse.
 * - `read_only`: this connector is running read-only, so no mutation of any
 *   kind reaches the instance. A property of the connector, not the payload.
 * - `invalid_input`: the request body was refused — by the lane, against the
 *   SDK's own schema, or by the callable itself. The message says which field.
 * - `write_failed`: the callable was reached and the write did not happen for
 *   a reason the caller cannot act on. The real message is in the connector's
 *   output, never on the wire.
 */
export const domainErrorCodeSchema = z.enum([
	"unknown_customer",
	"domain_unavailable",
	"invalid_query",
	"read_only",
	"invalid_input",
	"write_failed",
]);
export type DomainErrorCode = z.infer<typeof domainErrorCodeSchema>;
```

Append the write contract at the end of the file (after `decodeCustomerListQuery`, :245):

```ts
/**
 * What a create form may send.
 *
 * Derived from the SDK's own `customerCreateSchema`, never re-typed: the
 * callable this lane invokes parses that very schema, so a copy here would
 * only be somewhere for studio's idea of a valid customer to drift from the
 * instance's — accepting a phone number, name length or email the API then
 * refuses.
 *
 * `id` is dropped. The SDK lets an advanced caller pin the uuidv7 it will
 * store, which is a machine-to-machine affordance with no form field behind
 * it; a studio user who pinned one could collide with a row that already
 * exists.
 */
export const customerCreateInputSchema = customerCreateSchema.omit({
	id: true,
});
export type CustomerCreateInput = z.infer<typeof customerCreateInputSchema>;

/**
 * What an edit form may send: the SDK's mutable-field schema unchanged,
 * including its "at least one field must be provided" refinement and its
 * nullable `external_id` (null unlinks the customer from the external system).
 * Aliased rather than narrowed — the day the SDK tightens one of these rules,
 * the lane and the form follow it without an edit here.
 */
export const customerUpdateInputSchema = customerUpdateSchema;
export type CustomerUpdateInput = z.infer<typeof customerUpdateInputSchema>;

/**
 * What a delete answers. The SDK's own delete response also carries
 * `object: "customer"`, which tells the UI nothing it does not already know
 * from the route it called.
 */
export const customerDeletedSchema = z.object({
	id: z.string(),
	deleted: z.literal(true),
});
export type CustomerDeleted = z.infer<typeof customerDeletedSchema>;

/**
 * What a route does, as one dotted name. The connector journals this, so it
 * has to survive a path change: `customers.update` stays true whether the row
 * is addressed by path segment or by query.
 */
export const domainOpSchema = z.enum([
	"overview.read",
	"customers.list",
	"customers.get",
	"customers.create",
	"customers.update",
	"customers.delete",
]);
export type DomainOp = z.infer<typeof domainOpSchema>;
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: the three new cases pass. `DOMAIN_ERROR_STATUS[code]` is still `undefined` for the three new codes, so the third case fails until Step 8 — if you prefer a green step boundary, move `it("answers every error code with exactly one status")` into Step 6's describe. Either way it must be green before Step 10.

- [ ] **Step 5: Commit**

```bash
git add packages/senly/package.json packages/studio/src/lanes/domain/contract.ts packages/studio/tests/domain-lane.test.ts
git commit -m "feat(studio): take the domain lane's write contract from the sdk's schemas"
```

- [ ] **Step 6: Write the failing error-translation test**

Append to `packages/studio/tests/domain-lane.test.ts`. Also Docker-free.

```ts
describe("domain lane write failures", () => {
	/** An `ApiError` as the SDK throws it: the status is a plain property. */
	const apiError = (statusCode: number, message: string): Error =>
		Object.assign(new Error(message), { statusCode });

	/** The endpoint factory wraps every handler failure one link deep. */
	const wrapped = (cause: Error): Error =>
		Object.assign(new Error(cause.message), {
			name: "ENDPOINT_ERROR",
			cause,
		});

	it("passes the api's own verdict through as a code the form can act on", () => {
		expect(
			toDomainError(
				wrapped(apiError(404, "No customer found with id: 'cus_x'")),
				"write_failed",
			).code,
		).toBe("unknown_customer");

		// The duplicate-email case: the route answers 409 and the sentence it
		// answers with is the one the public API hands any caller, so it is
		// safe here — and it is the only thing that tells the form what to fix.
		const conflict = toDomainError(
			wrapped(apiError(409, "Customer with this email already exists")),
			"write_failed",
		);
		expect(conflict.code).toBe("invalid_input");
		expect(conflict.message).toBe("Customer with this email already exists");

		// A body better-call refused before the handler arrives unwrapped.
		expect(
			toDomainError(
				apiError(400, "[body.email] Must be valid email"),
				"write_failed",
			).code,
		).toBe("invalid_input");
	});

	it("never lets a failed write describe itself on the wire", () => {
		const failure = toDomainError(
			new Error(
				'insert into "customers" ("id","email") values ($1,$2) — null value in column "first_name"\n    at Parser.parseErrorMessage',
			),
			"write_failed",
		);
		expect(failure.code).toBe("write_failed");
		expect(failure.message).not.toMatch(/insert into/i);
		expect(failure.message).not.toMatch(/Parser/);
	});

	it("still reports a read against a dead context as unavailable", () => {
		// The default fallback is unchanged: a read must not start reporting
		// itself as a failed write.
		expect(toDomainError(new Error("connection refused")).code).toBe(
			"domain_unavailable",
		);
		expect(toDomainError(new Error("Customer not found")).code).toBe(
			"unknown_customer",
		);
	});
});
```

Add `toDomainError` to the existing `../src/lanes/domain/errors` import at :40.

- [ ] **Step 7: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: FAIL — `toDomainError` takes one argument and maps the 409 to `domain_unavailable`.

- [ ] **Step 8: Implement the error translation**

Replace `packages/studio/src/lanes/domain/errors.ts` from the status table (:18) to the end of the file:

```ts
/** HTTP status per lane error code. */
export const DOMAIN_ERROR_STATUS: Record<DomainErrorCode, number> = {
	unknown_customer: 404,
	// The connector could not reach the instance's context at all: nothing the
	// caller can fix by changing the request.
	domain_unavailable: 501,
	invalid_query: 400,
	// The connector itself refuses mutations. Not a verdict on the payload,
	// which is why it is not 400: the same body succeeds on a writable one.
	read_only: 403,
	invalid_input: 400,
	// The callable ran and the write did not happen. The caller cannot fix it
	// from here, so it is the connector's fault until proven otherwise.
	write_failed: 500,
};

/**
 * The code `toDomainError` falls back to when nothing recognises the failure,
 * and the sentence each puts on the wire in place of the real one.
 */
const FALLBACK: Record<"domain_unavailable" | "write_failed", string> = {
	domain_unavailable:
		"the connector could not complete this read against the instance; the driver's message is in the connector's output.",
	write_failed:
		"the connector could not complete this write against the instance; the failure is in the connector's output.",
};

/**
 * The http status an SDK callable rejected with, or null when the rejection is
 * not an api failure at all.
 *
 * Two shapes reach here and both are unwrapped structurally rather than with
 * `instanceof`: studio's `@senly/core` copy is not necessarily the app's, and
 * a class-identity comparison across the two silently never matches. A route
 * that threw its own `ApiError` arrives wrapped — the endpoint factory wraps
 * every handler failure in an `EndpointError` and keeps the original on
 * `cause` — while a body better-call refused before the handler arrives as its
 * own `APIError`, unwrapped. So the chain is walked.
 */
const apiStatus = (cause: unknown): number | null => {
	let current: unknown = cause;
	// Two links is all the SDK produces; the bound is here so a self-
	// referencing `cause` cannot spin the connector.
	for (let depth = 0; depth < 4; depth += 1) {
		if (current === null || typeof current !== "object") return null;
		const candidate = current as { statusCode?: unknown; cause?: unknown };
		if (typeof candidate.statusCode === "number") return candidate.statusCode;
		current = candidate.cause;
	}
	return null;
};

/**
 * Translate a rejection — from an adapter on a read, or from an SDK callable
 * on a write — into a lane error.
 *
 * Three sources, three treatments:
 *
 * 1. A callable that answered 4xx has made a judgement about THIS request, and
 *    it is a judgement the public API hands to any untrusted caller over http.
 *    So the sentence crosses the wire unchanged: it is the only thing that
 *    tells a form which field to fix, and it leaks nothing the API does not.
 *    404 keeps the code the reads already use.
 * 2. The internal adapter signals "not found" by throwing a plain `Error`
 *    (`"Customer not found"`), so that one message maps back to the same code.
 * 3. Anything else is a driver or a stack — on a read the whole SELECT, on a
 *    write whatever the transaction blew up on. Keeping that off the wire is
 *    this module's entire job: the caller gets `fallback`'s fixed sentence and
 *    the detail goes to the connector's own output, where the developer
 *    running it can see it.
 */
export const toDomainError = (
	cause: unknown,
	fallback: "domain_unavailable" | "write_failed" = "domain_unavailable",
): StudioDomainError => {
	if (cause instanceof StudioDomainError) return cause;

	// First line only: an adapter error carries hints and a stack after it, and
	// none of that belongs in a log line either.
	const raw =
		cause instanceof Error ? cause.message : String(cause ?? "unknown error");
	const message = raw.split("\n")[0]?.trim() ?? "unknown error";

	const status = apiStatus(cause);
	if (status !== null && status >= 400 && status < 500) {
		return new StudioDomainError(
			status === 404 ? "unknown_customer" : "invalid_input",
			message,
		);
	}

	if (/not found$/i.test(message)) {
		return new StudioDomainError("unknown_customer", message);
	}

	console.error(`studio domain lane: ${message}`);
	return new StudioDomainError(fallback, FALLBACK[fallback]);
};
```

- [ ] **Step 9: Run the tests to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: the write-contract and write-failure describes pass; the real-PostgreSQL describe passes or skips as before.

- [ ] **Step 10: Commit**

```bash
git add packages/studio/src/lanes/domain/errors.ts packages/studio/tests/domain-lane.test.ts
git commit -m "feat(studio): map callable rejections onto domain lane write codes"
```

- [ ] **Step 11: Write the failing tests for the write module and its routes**

Two describes. The first is Docker-free and covers what the lane decides before and around the callable; the second needs the real thing.

**Where each case lives, and what happens without Docker.** A write cannot be faked into the existing real-PostgreSQL describe: that describe owns an `adapter`/`internalAdapter` pair, and the write path needs a booted `PaymentContext` behind `senly.$api` — which needs Postgres _and_ Redis, because `initSenly` throws `"Redis is required"` before it builds anything (`packages/senly/src/init/base.ts:213-215`). So the real writes get their own describe with both harnesses, skipped when Docker is absent. On a machine with no Docker the following still run and still fail on a regression: the write-contract describe (Step 1), the write-failure describe (Step 6), the stubbed-callable describe below, and the existing no-context describe. What does _not_ run there is every assertion about a real customer row, and — the one this phase exists for — the event-parity case. There is no weaker stand-in for it: a stub cannot emit an event, and asserting that the lane "called the callable" would be asserting the wiring, not the property.

Add these imports to `packages/studio/tests/domain-lane.test.ts`:

```ts
import { createSenly } from "@senly/core";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Redis } from "ioredis";

import type { SenlyRuntimeEvent } from "@/core/runtime/events";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import type { DomainContext, DomainWriteCallables } from "../src/lanes/domain";
```

First describe — the lane's own decisions, with a callable tree that records what it was handed:

```ts
describe("domain lane writes without an instance", () => {
	/** A callable tree that answers plausibly and remembers every call. */
	const recorder = () => {
		const calls: Array<{ op: string; context: unknown }> = [];
		const customer = {
			id: "cus_0199a0a0-0000-7000-8000-000000000001",
			email: "ada@example.com",
			phone_number: null,
			first_name: "Ada",
			last_name: null,
			external_id: null,
			created_at: 1_700_000_000,
		};
		const api: DomainWriteCallables = {
			customers: {
				create: async (context) => {
					calls.push({ op: "create", context });
					return customer;
				},
				update: async (context) => {
					calls.push({ op: "update", context });
					return customer;
				},
				delete: async (context) => {
					calls.push({ op: "delete", context });
					return { id: customer.id, object: "customer", deleted: true };
				},
			},
		};
		return { api, calls };
	};

	const laneWith = (api: DomainWriteCallables | null): DomainLane =>
		createDomainLane({
			// Writes never touch the context, so a lane built for these cases
			// hands over one that would reject if a read reached it.
			ctxPromise: Promise.reject(new Error("no context in this test")),
			api,
		});

	it("refuses a payload the sdk's schema refuses, before the instance is touched", async () => {
		const { api, calls } = recorder();
		const failure = await rejection(() =>
			laneWith(api).createCustomer({
				email: "not-an-email",
				first_name: "Ada",
			}),
		);

		expect(failure.code).toBe("invalid_input");
		// The form has to know WHICH field to mark.
		expect(failure.message).toMatch(/^email: /);
		// And nothing was attempted: a rejected payload leaves no half-write.
		expect(calls).toHaveLength(0);
	});

	it("names the field on an update that changes nothing", async () => {
		const { api } = recorder();
		const failure = await rejection(() =>
			laneWith(api).updateCustomer("cus_x", {}),
		);
		expect(failure.code).toBe("invalid_input");
		expect(failure.message).toMatch(/at least one field/i);
	});

	it("passes the id as a path parameter, not as a body field", async () => {
		const { api, calls } = recorder();
		const id = "cus_0199a0a0-0000-7000-8000-000000000002";
		await laneWith(api).updateCustomer(id, { last_name: "Lovelace" });
		await laneWith(api).deleteCustomer(id);

		// `PUT /customers/:id` and `DELETE /customers/:id` read `ctx.params`;
		// a callable invoked without them throws inside the route.
		expect(calls).toEqual([
			{
				op: "update",
				context: { params: { id }, body: { last_name: "Lovelace" } },
			},
			{ op: "delete", context: { params: { id } } },
		]);
	});

	it("degrades to domain_unavailable when the instance exposes no callables", async () => {
		const failure = await rejection(() =>
			laneWith(null).createCustomer({
				email: "ada@example.com",
				first_name: "Ada",
			}),
		);
		expect(failure.code).toBe("domain_unavailable");
		expect(failure.message).toMatch(/\$api/);
	});

	it("mounts a route per write, each carrying its op", async () => {
		const routes = domainRoutes(laneWith(recorder().api));
		expect(
			routes.map((route) => `${route.method} ${route.path} ${route.op}`),
		).toEqual([
			`GET ${DOMAIN_LANE_BASE}/overview overview.read`,
			`GET ${DOMAIN_LANE_BASE}/customers customers.list`,
			`GET ${DOMAIN_LANE_BASE}/customers/:id customers.get`,
			`POST ${DOMAIN_LANE_BASE}/customers customers.create`,
			`PUT ${DOMAIN_LANE_BASE}/customers/:id customers.update`,
			`DELETE ${DOMAIN_LANE_BASE}/customers/:id customers.delete`,
		]);

		// A path that exists under another verb is not the same answer as a
		// path that does not exist — the connector has to tell them apart.
		const list = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers`);
		expect(matchDomainRoute(routes, list, "POST")).toMatchObject({
			ok: true,
			route: { op: "customers.create" },
		});
		expect(matchDomainRoute(routes, list, "PATCH")).toEqual({
			ok: false,
			reason: "method_not_allowed",
			allow: ["GET", "POST"],
		});
		expect(
			matchDomainRoute(
				routes,
				new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/a/b`),
				"GET",
			),
		).toEqual({ ok: false, reason: "unknown_route" });
	});

	it("answers a create route with 201 and a delete route with the deleted row", async () => {
		const routes = domainRoutes(laneWith(recorder().api));
		const url = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers`);
		const created = matchDomainRoute(routes, url, "POST");
		if (!created.ok) throw new Error("expected the create route to match");

		expect(
			await created.route.handle(url, {
				email: "ada@example.com",
				first_name: "Ada",
			}),
		).toEqual({
			status: 201,
			body: {
				id: "cus_0199a0a0-0000-7000-8000-000000000001",
				email: "ada@example.com",
				phoneNumber: null,
				firstName: "Ada",
				lastName: null,
				externalId: null,
				createdAt: new Date(1_700_000_000 * 1000).toISOString(),
			},
		});

		const detail = new URL(
			`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/cus_0199a0a0-0000-7000-8000-000000000001`,
		);
		const removed = matchDomainRoute(routes, detail, "DELETE");
		if (!removed.ok) throw new Error("expected the delete route to match");
		expect(await removed.route.handle(detail)).toEqual({
			status: 200,
			body: {
				id: "cus_0199a0a0-0000-7000-8000-000000000001",
				deleted: true,
			},
		});
	});
});
```

Second describe — the real instance. Both harnesses, so the gate is both reasons:

```ts
const writeSkip = integrationUnavailableReason() ?? redisUnavailableReason();

describe.skipIf(writeSkip !== null)(
	"studio domain lane writes (real PostgreSQL + Redis)",
	() => {
		let kit: TestDatabase;
		let cache: TestRedis;
		let client: Redis;
		/**
		 * The app's own instance, booted exactly as a user's would be — this
		 * suite is worthless against a hand-built context, because what it
		 * asserts is that studio's writes and the api's writes are the same
		 * code path.
		 */
		let senly: {
			$context: Promise<DomainContext & { runtimeEvents: RuntimeEvents }>;
			$api: DomainWriteCallables;
			$queues: Promise<Record<string, { close(): Promise<void> }> | undefined>;
			handler(request: Request): Promise<Response>;
		};
		let runtimeEvents: RuntimeEvents;
		let lane: DomainLane;

		/** Collect every runtime event emitted while a call runs. */
		const capture = () => {
			const collected: SenlyRuntimeEvent[] = [];
			const unsubscribe = runtimeEvents.subscribe((event) =>
				collected.push(event),
			);
			return {
				stop: () => {
					unsubscribe();
					return collected;
				},
			};
		};

		beforeAll(async () => {
			kit = await createTestDatabase();
			cache = await createTestRedis();

			// The same two switches launchStudio sets before importing the
			// app module: studio mode skips schedulers and env validation.
			process.env.SENLY_STUDIO = "1";
			process.env.NODE_ENV = "development";
			client = new Redis({ host: cache.host, port: cache.port });

			// SAFETY: the instance's public type is `Payment`, which studio
			// deliberately never imports (the app's @senly/core need not be
			// studio's). The suite reaches the same four members the lane and
			// the connector reach, structurally.
			senly = createSenly({
				appName: "studio-writes-test",
				baseURL: "http://127.0.0.1:4983",
				secret: "studio-writes-test-secret",
				database: kit.pool,
				// SAFETY: bridge ioredis' overloaded signatures onto the
				// adapter's structural client surface, as the core suites do.
				redis: ioRedisAdapter({ client: client as never }),
			} as never) as never;

			const ctx = await senly.$context;
			runtimeEvents = ctx.runtimeEvents;
			lane = createDomainLane({
				ctxPromise: Promise.resolve(ctx),
				api: senly.$api,
			});
		}, 240_000);

		afterAll(async () => {
			// BullMQ queues hold ioredis connections; close them or the suite
			// hangs after the last assertion.
			const queues = await senly?.$queues;
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			client?.disconnect();
			await cache?.teardown();
			await kit?.teardown();
		});

		it("creates a customer and answers the list row", async () => {
			const created = await lane.createCustomer({
				email: "wanjiru@example.com",
				first_name: "Wanjiru",
				last_name: "Kamau",
				phone_number: "+254711000001",
			});

			expect(created).toEqual({
				id: expect.stringMatching(/^cus_[0-9a-f-]{36}$/i),
				email: "wanjiru@example.com",
				phoneNumber: "+254711000001",
				firstName: "Wanjiru",
				lastName: "Kamau",
				externalId: null,
				createdAt: expect.any(String),
			});

			// It is a real row, not an echo of the payload.
			const detail = await lane.getCustomer(created.id);
			expect(detail.customer.email).toBe("wanjiru@example.com");
		});

		it("updates a customer and reports the row as it now stands", async () => {
			const created = await lane.createCustomer({
				email: "otieno@example.com",
				first_name: "Otieno",
			});

			const updated = await lane.updateCustomer(created.id, {
				last_name: "Ochieng",
				external_id: "crm_otieno",
			});
			expect(updated).toMatchObject({
				id: created.id,
				lastName: "Ochieng",
				externalId: "crm_otieno",
			});

			expect((await lane.getCustomer(created.id)).customer.lastName).toBe(
				"Ochieng",
			);
		});

		it("deletes a customer, and the read half stops finding it", async () => {
			const created = await lane.createCustomer({
				email: "gone@example.com",
				first_name: "Gone",
			});

			expect(await lane.deleteCustomer(created.id)).toEqual({
				id: created.id,
				deleted: true,
			});

			expect((await rejection(() => lane.getCustomer(created.id))).code).toBe(
				"unknown_customer",
			);
			// Deleting it again is the caller's stale tab, not a server fault.
			expect(
				(await rejection(() => lane.deleteCustomer(created.id))).code,
			).toBe("unknown_customer");
		});

		it("refuses a duplicate email with the api's own sentence", async () => {
			await lane.createCustomer({
				email: "taken@example.com",
				first_name: "First",
			});
			const failure = await rejection(() =>
				lane.createCustomer({
					email: "taken@example.com",
					first_name: "Second",
				}),
			);

			// The route answers 409; the lane reports it as something the form
			// can act on rather than as a broken connector.
			expect(failure.code).toBe("invalid_input");
			expect(failure.message).toMatch(/already exists/i);
		});

		it("emits the same event from the lane as the api does over http", async () => {
			const laneRun = capture();
			const created = await lane.createCustomer({
				email: "parity-lane@example.com",
				first_name: "Parity",
			});
			const fromLane = laneRun.stop();

			const apiRun = capture();
			const response = await senly.handler(
				new Request("http://127.0.0.1:4983/customers", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						email: "parity-api@example.com",
						first_name: "Parity",
					}),
				}),
			);
			const fromApi = apiRun.stop();
			expect(response.status).toBe(201);
			const overHttp = (await response.json()) as { id: string };

			// One runtime event each, of the same type: the webhook fan-out and
			// every runtime subscriber see a studio write exactly as they see
			// an api write.
			expect(fromLane.map((event) => event.type)).toEqual(["customer.created"]);
			expect(fromApi.map((event) => event.type)).toEqual(["customer.created"]);

			// And the payloads are built by the same builder — same keys, not
			// just the same name. The ONE thing that legitimately differs is
			// the request metadata: an in-process call has no `Request`, so
			// method/user-agent/ip are null where the http call reports them.
			const keys = (event: SenlyRuntimeEvent) =>
				Object.keys(event.data as Record<string, unknown>).sort();
			expect(keys(fromLane[0]!)).toEqual(keys(fromApi[0]!));

			// The durable half: the `events` row a webhook delivery is built
			// from, written inside the same transaction as the customer.
			const events = await kit.pool.query<{
				type: string;
				object_type: string;
				api_version: string;
				has_request_id: boolean;
			}>(
				`select "type", "object_type", "api_version", "request_id" is not null as has_request_id
				   from "events"
				  where "object_id" = any($1::text[])
				  order by "created_at"`,
				[[created.id, overHttp.id]],
			);
			expect(events.rows).toHaveLength(2);
			expect(events.rows[0]).toEqual(events.rows[1]);
			expect(events.rows[0]).toMatchObject({
				type: "customer.created",
				object_type: "customer",
				has_request_id: true,
			});

			// And the audit row. Both say `API`, because the lane IS the api
			// path — `studio:dev` is the connector's journal's word, and
			// `actor_type` is a closed Postgres enum (see actor.ts).
			const audit = await kit.pool.query<{
				actor_type: string;
				action: string;
			}>(
				`select "actor_type", "action" from "audit_logs"
				  where "object_id" = any($1::text[])`,
				[[created.id, overHttp.id]],
			);
			expect(audit.rows).toEqual([
				{ actor_type: "API", action: "CREATE" },
				{ actor_type: "API", action: "CREATE" },
			]);
		});
	},
);
```

Declare the one local type the suite needs beside the harness imports:

```ts
/** The slice of the booted context this suite subscribes to. */
type RuntimeEvents = {
	subscribe(listener: (event: SenlyRuntimeEvent) => void): () => void;
};
```

- [ ] **Step 12: Run them and watch them fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: FAIL — `createDomainLane` has no `api` input, `lane.createCustomer` is not a function, `DomainWriteCallables` is not exported, and `matchDomainRoute` still returns `DomainRoute | null` (which also breaks the existing `routeFor` helper and the two `toBeNull()` assertions at :618-626 — Step 13 updates them).

- [ ] **Step 13: Implement the write module, the actor and the routes**

Create `packages/studio/src/lanes/domain/actor.ts`:

```ts
/**
 * Who studio says it is when it writes.
 *
 * This string belongs in the connector's own journal, and at most in an audit
 * row's free-form `actor_id` varchar. It is NOT an `audit_logs.actor_type`:
 * that column is the closed Postgres enum
 * `audit_actor('PROVIDER','SYSTEM','API')` (see
 * `packages/senly/src/schema-registry/versions/2026-08-27/tables/audit-logs.ts`),
 * and adding a member to it is a schema migration this phase does not make.
 * Every write studio runs is audited as `API`, which is honest: it runs the
 * api's own endpoint.
 */
export const STUDIO_ACTOR = "studio:dev";
```

Create `packages/studio/src/lanes/domain/write.ts`:

```ts
/**
 * The domain lane's writes.
 *
 * Every mutation runs the instance's OWN endpoint — `senly.$api.customers.*`,
 * the params-aware callable tree the http router serves — so a customer
 * created from studio is validated, evented, audited and webhook-fanned
 * exactly as one created from the api. The lane never writes through the
 * adapter: that path skips all four, and the whole reason this lane exists is
 * that studio must not be able to disagree with the api.
 *
 * What this module owns is the two edges around that call. On the way in, the
 * payload is parsed against the SDK's own schema so a bad field is named here
 * rather than reported as a failed write. On the way out, a rejection becomes
 * a `StudioDomainError` — the callable's stack never reaches the wire.
 */
import type * as z from "zod";

import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
} from "./contract";
import type { CustomerDeleted, CustomerSummary } from "./contract";
import { StudioDomainError, toDomainError } from "./errors";
import { toCustomerSummary } from "./read";
import type { SdkCustomer } from "./read";

/**
 * One callable as studio invokes it: better-call's `UserInputContext` narrowed
 * to the two members a customer write supplies. Structural, so an app whose
 * `@senly/core` is a different release than studio's still type-checks.
 */
export type DomainWriteCallable = (context: {
	body?: unknown;
	params?: Record<string, string>;
}) => Promise<unknown>;

/** The slice of `senly.$api` this lane reaches. */
export type DomainWriteCallables = {
	customers: {
		create: DomainWriteCallable;
		update: DomainWriteCallable;
		delete: DomainWriteCallable;
	};
};

/**
 * A payload the SDK's schema refused, reported the way the lane already
 * reports a refused query: the first issue, with the field in front of it.
 */
const invalidInput = (error: z.ZodError): StudioDomainError => {
	const issue = error.issues[0];
	return new StudioDomainError(
		"invalid_input",
		issue === undefined
			? "the customer payload could not be parsed."
			: `${issue.path.join(".") || "body"}: ${issue.message}`,
	);
};

const hasId = (value: unknown): value is { id: string } =>
	typeof value === "object" &&
	value !== null &&
	"id" in value &&
	typeof (value as { id: unknown }).id === "string";

/**
 * The callable answers the value its route already validated against
 * `customerResponseSchema`, so the fields the summary reads are present. The
 * guard is for the one case that is not a customer at all — a route answering
 * something else entirely after an upgrade — which must not reach the wire as
 * a half-filled row.
 */
const customerFrom = (value: unknown): SdkCustomer => {
	if (!hasId(value)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a customer write with something that is not a customer.",
		);
	}
	// SAFETY: validated by the route against the version's customer response
	// schema before it was returned; `id` is checked above.
	return value as unknown as SdkCustomer;
};

const deletedFrom = (value: unknown): CustomerDeleted => {
	if (!hasId(value)) {
		throw new StudioDomainError(
			"write_failed",
			"the instance answered a customer delete without an id.",
		);
	}
	return { id: value.id, deleted: true };
};

/**
 * Create a customer. Answers the list row rather than the detail: a customer
 * one call old has no subscriptions, invoices or intents, and a detail shape
 * would have to invent three empty lists to say so.
 */
export const createCustomer = async (
	api: DomainWriteCallables,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerCreateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(await api.customers.create({ body: parsed.data })),
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};

/**
 * Update a customer. The id is not pre-validated here: `PUT /customers/:id`
 * answers 404 for an id that resolves to nothing, and one verdict from one
 * place is what keeps studio and the api saying the same thing.
 */
export const updateCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
	input: unknown,
): Promise<CustomerSummary> => {
	const parsed = customerUpdateInputSchema.safeParse(input);
	if (!parsed.success) throw invalidInput(parsed.error);

	try {
		return toCustomerSummary(
			customerFrom(
				await api.customers.update({
					params: { id: customerId },
					body: parsed.data,
				}),
			),
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};

/** Delete a customer. The route refuses one with active subscriptions. */
export const deleteCustomer = async (
	api: DomainWriteCallables,
	customerId: string,
): Promise<CustomerDeleted> => {
	try {
		return deletedFrom(
			await api.customers.delete({ params: { id: customerId } }),
		);
	} catch (error) {
		throw toDomainError(error, "write_failed");
	}
};
```

In `packages/studio/src/lanes/domain/read.ts`, replace rule 2 of the header (:11-14) — it is now false — and export the customer shape the write module hands back:

```ts
 * 2. Writes do not go through the adapter either, and for a stronger reason:
 *    a mutation has to fire validation, the event, the audit row and the
 *    webhook fan-out, and only the SDK's own endpoint does all four. They live
 *    in `write.ts`, which invokes `senly.$api.customers.*` — the same endpoint
 *    the http router serves — and never touches the members declared here.
```

and make the customer shape shared (`type SdkCustomer` at :62 becomes `export type SdkCustomer`).

Now `packages/studio/src/lanes/domain/index.ts`. Add to the imports (:16-33):

```ts
import type {
	CustomerDeleted,
	CustomerDetail,
	CustomerList,
	CustomerListQueryInput,
	CustomerSummary,
	DomainOp,
	DomainOverview,
} from "./contract";
import { createCustomer, deleteCustomer, updateCustomer } from "./write";
import type { DomainWriteCallables } from "./write";
```

Add to the re-exports (:35-59):

```ts
export type { DomainWriteCallable, DomainWriteCallables } from "./write";
export { STUDIO_ACTOR } from "./actor";
export type {
	CustomerCreateInput,
	CustomerDeleted,
	CustomerUpdateInput,
	DomainOp,
} from "./contract";
export {
	customerCreateInputSchema,
	customerDeletedSchema,
	customerUpdateInputSchema,
	domainOpSchema,
} from "./contract";
```

Extend `DomainLane` (:61-72) with the three writes:

```ts
	/**
	 * Validates the payload against the SDK's own create schema before the
	 * instance is touched, then runs `POST /customers` through the callable.
	 * Answers the list row: a customer one call old has nothing related to it.
	 */
	createCustomer(input: unknown): Promise<CustomerSummary>;
	/** Rejects with `unknown_customer` when the id resolves to nothing. */
	updateCustomer(customerId: string, input: unknown): Promise<CustomerSummary>;
	/** Rejects with `invalid_input` when the customer still has subscriptions. */
	deleteCustomer(customerId: string): Promise<CustomerDeleted>;
```

Replace `DomainRoute` (:77-87) and add the match result beside it:

```ts
/** One entry of the table the connector mounts. */
export type DomainRoute = {
	method: "GET" | "POST" | "PUT" | "DELETE";
	/**
	 * What this route does, for the connector's journal. A name, not a path:
	 * it stays true if the url ever changes.
	 */
	op: DomainOp;
	/**
	 * The pathname this route answers. A `:id` segment is a placeholder, not a
	 * literal — {@link matchDomainRoute} is what resolves it.
	 */
	path: string;
	/**
	 * `body` is the parsed request body, and only the mutating routes read it;
	 * the connector owns reading and parsing it, because only the connector
	 * has the request. Answers every failure itself: this never rejects.
	 */
	handle(url: URL, body?: unknown): Promise<DomainRouteResult>;
};

/**
 * What {@link matchDomainRoute} decides. A path that exists under another verb
 * is a different answer from a path that does not exist: the first is a bug in
 * the caller's request, the second is a bug in its url.
 */
export type DomainMatch =
	| { ok: true; route: DomainRoute }
	| { ok: false; reason: "unknown_route" }
	| { ok: false; reason: "method_not_allowed"; allow: string[] };
```

In `createDomainLane` (:89-167), take the callables and answer the three methods. Add to the input:

```ts
/**
 * The instance's params-aware callable tree (`senly.$api`), or null when
 * the app's `@senly/core` predates it. Not a promise: unlike `$context`,
 * it exists the moment the module resolves. A lane without it reads
 * normally and reports `domain_unavailable` on a write, rather than
 * failing the boot of a connector whose reads are all fine.
 */
api: DomainWriteCallables | null;
```

and, beside `run`:

```ts
const callables = (): DomainWriteCallables => {
	if (input.api === null) {
		throw new StudioDomainError(
			"domain_unavailable",
			"this instance exposes no `$api`, so studio has no way to run a write through the sdk; upgrade the app's @senly/core to a release that exposes it.",
		);
	}
	return input.api;
};
```

and to the returned object, after `getCustomer`:

```ts
		createCustomer: async (payload) => createCustomer(callables(), payload),
		updateCustomer: async (customerId, payload) =>
			updateCustomer(callables(), customerId, payload),
		deleteCustomer: async (customerId) =>
			deleteCustomer(callables(), customerId),
```

Give `answer` a status (:184-192) so a create can say 201, as the api does:

```ts
const answer = async (
	read: () => Promise<unknown>,
	status = 200,
): Promise<DomainRouteResult> => {
	try {
		return { status, body: await read() };
	} catch (error) {
		return failure(error);
	}
};
```

Add `op` to the three existing routes (`overview.read`, `customers.list`, `customers.get`) and append the three writes to `domainRoutes` (:199-244):

```ts
	{
		method: "POST",
		op: "customers.create",
		path: CUSTOMERS_PATH,
		// 201, because that is what `POST /customers` answers. The lane's
		// reason for existing is that studio and the api agree.
		handle: (_url, body) => answer(() => lane.createCustomer(body), 201),
	},
	{
		method: "PUT",
		op: "customers.update",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url, body) => {
			const id = customerIdFrom(url.pathname);
			if (id === null) {
				return Promise.resolve(
					failure(
						new StudioDomainError(
							"invalid_query",
							"a customer id is required in the path.",
						),
					),
				);
			}
			return answer(() => lane.updateCustomer(id, body));
		},
	},
	{
		method: "DELETE",
		op: "customers.delete",
		path: CUSTOMER_DETAIL_PATH,
		handle: (url) => {
			const id = customerIdFrom(url.pathname);
			if (id === null) {
				return Promise.resolve(
					failure(
						new StudioDomainError(
							"invalid_query",
							"a customer id is required in the path.",
						),
					),
				);
			}
			return answer(() => lane.deleteCustomer(id));
		},
	},
```

Replace `matchDomainRoute` (:256-275) with the method-aware form:

```ts
const pathMatches = (route: DomainRoute, url: URL): boolean =>
	route.path === url.pathname ||
	(route.path === CUSTOMER_DETAIL_PATH &&
		customerIdFrom(url.pathname) !== null);

/**
 * Resolve a request against a route table, honouring the `:id` placeholder.
 * The connector calls this instead of comparing paths itself, so the lane owns
 * the shape of its own urls — and, now that one path answers three verbs, the
 * verdict tells the connector which of 404 and 405 it owes the caller.
 */
export const matchDomainRoute = (
	routes: DomainRoute[],
	url: URL,
	method: string,
): DomainMatch => {
	const onPath = routes.filter((route) => pathMatches(route, url));
	if (onPath.length === 0) return { ok: false, reason: "unknown_route" };

	const route = onPath.find((candidate) => candidate.method === method);
	if (route !== undefined) return { ok: true, route };

	return {
		ok: false,
		reason: "method_not_allowed",
		allow: onPath.map((candidate) => candidate.method),
	};
};
```

Finally update the existing callers in `packages/studio/tests/domain-lane.test.ts`. The `routeFor` helper (:110-118):

```ts
const routeFor = (routes: DomainRoute[], path: string, query = "") => {
	const url = new URL(
		`http://127.0.0.1${path}${query === "" ? "" : `?${query}`}`,
	);
	const match = matchDomainRoute(routes, url, "GET");
	if (!match.ok) throw new Error(`no domain route matched ${url.pathname}`);
	return { route: match.route, url };
};
```

the two no-match assertions (:617-626):

```ts
// Nothing beyond the lane's urls is claimed by the table.
expect(
	matchDomainRoute(
		routes,
		new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/customers/a/b`),
		"GET",
	),
).toEqual({ ok: false, reason: "unknown_route" });
expect(
	matchDomainRoute(routes, new URL("http://127.0.0.1/api/studio/other"), "GET"),
).toEqual({ ok: false, reason: "unknown_route" });
```

and the no-context describe's route lookup (:664-670):

```ts
const routes = domainRoutes(lane);
const url = new URL(`http://127.0.0.1${DOMAIN_LANE_BASE}/overview`);
const match = matchDomainRoute(routes, url, "GET");
expect(match.ok && (await match.route.handle(url))).toMatchObject({
	status: 501,
	body: { code: "domain_unavailable" },
});
```

That describe also builds a lane without `api`; give it `api: null` so the input type is satisfied (:640-644).

- [ ] **Step 14: Run the tests to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/domain-lane.test.ts`
Expected: every describe passes. Without Docker, the two real-container describes report as skipped and the four in-process describes pass. With Docker, the write describe takes a minute or so on first run while both images pull.

- [ ] **Step 15: Commit**

```bash
git add packages/studio/src/lanes/domain/actor.ts packages/studio/src/lanes/domain/write.ts packages/studio/src/lanes/domain/read.ts packages/studio/src/lanes/domain/index.ts packages/studio/tests/domain-lane.test.ts
git commit -m "feat(studio): write customers through the instance's own callables"
```

- [ ] **Step 16: Hand the lane the instance's callables**

`packages/studio/src/server/launch.ts`. Re-read it first — Task 4 edits the same function. Extend `VersionedInstance` (:107-113):

```ts
type VersionedInstance = ResolvedInstance["instance"] & {
	$schema?: {
		schemaVersion?: string;
		tables?: ReadonlyArray<{ name: string }>;
	};
	$context?: Promise<ReferenceContext>;
	/**
	 * The params-aware callable tree. Optional for the same reason the two
	 * above are: the app's @senly/core may predate it, and an instance without
	 * it must still get a connector whose reads all work.
	 */
	$api?: DomainWriteCallables;
};
```

with `import type { DomainWriteCallables } from "../lanes/domain";` added to the lane imports, and pass it at the `createDomainLane` call (:184-192):

```ts
const domainLane = createDomainLane({
	ctxPromise:
		instance.$context ??
		Promise.reject(
			new StudioInstanceError(
				`"${resolved.path}" exports a senly instance without a \`$context\`, so its senly objects cannot be read.`,
			),
		),
	api: instance.$api ?? null,
});
```

No test: asserting that this field reaches that field is asserting the wiring. What it enables is proved end-to-end by Task 3's http create against a real instance.

- [ ] **Step 17: Run the studio suite and commit**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests`
Expected: green (containers permitting) — in particular `tests/launch.test.ts` is unaffected.

```bash
git add packages/studio/src/server/launch.ts
git commit -m "feat(studio): pass the instance's callable tree to the domain lane"
```

---

### Task 3: Connector dispatch and the read-only gate

**Files:**

- Modify: `packages/studio/src/server/connector.ts` (`CORS_HEADERS` :48-53, `serveDomain` :289-360, new body reader beside it)
- Test: `packages/studio/tests/connector.test.ts` (helper `bootConnector` :23-48; new describe)
- Test: `packages/studio/tests/domain-lane.test.ts` (one case inside the real-instance write describe from Task 2)

**Interfaces:**

- Consumes: `matchDomainRoute(routes, url, method): DomainMatch`, `DomainRoute.handle(url, body?)`, `DOMAIN_ERROR_STATUS` (Task 2); `ctx.handshake.readOnly` (`HandshakeInfo`, resolved by Task 4 — this task reads it, it does not compute it).
- Produces: `DOMAIN_BODY_LIMIT_BYTES = 64 * 1024`; `serveDomain` answering `POST`/`PUT`/`DELETE`; `403 read_only` before any body is read; `405 { code: "method_not_allowed" }` with an `allow` header; `404 { code: "unknown_route" }` unchanged.

**What this replaces.** Today `serveDomain` runs: guard → null-lane 501 → method gate → `matchDomainRoute` → `route.handle(url)`, and the request body is never read. The method gate (`connector.ts:331-341`) is, verbatim:

```ts
if (request.method !== "GET") {
	respond(
		response,
		405,
		JSON.stringify({
			code: "invalid_query",
			message: `the domain lane is read-only; ${request.method ?? "that method"} is not allowed.`,
		}),
		headers,
	);
	return;
}
```

Two things about it change. It stops being a blanket refusal of every non-GET, and it stops answering `invalid_query` — a code the lane's own table maps to 400, which would make one code mean two statuses. 405 becomes `method_not_allowed`, the code `serveReference` already uses for exactly this case, and it is only reachable when the path really exists under another verb.

- [ ] **Step 1: Write the failing connector-dispatch test**

`packages/studio/tests/connector.test.ts`. These cases need no instance and no Docker: a `DomainRoute[]` is a plain array of objects, so a stub table proves everything the connector itself owns — the gate order, the body read, the cap, the verbs.

Extend the `bootConnector` helper (:23-48) with a route table:

```ts
const bootConnector = async (
	readOnly = false,
	appName = "connector-test",
	domain?: DomainRoute[],
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: "0.0.0",
		apiVersion: "2026-08-27",
		appName,
		nodeEnv: "development",
		readOnly,
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake,
			domain,
			// `/` serves the shell bundle wherever one is built, so these
			// cases aim at a root that never exists: what they are about is
			// the banner page the connector falls back to.
			shellRoot: join(tmpdir(), "senly-studio-absent-ui-bundle"),
		}),
	);
	servers.push(server.stop);
	return { url: server.url, token };
};
```

and append:

```ts
describe("studio connector domain dispatch", () => {
	/** A route table that records what the connector handed it. */
	const stubRoutes = () => {
		const seen: Array<{ op: string; body: unknown }> = [];
		const routes: DomainRoute[] = [
			{
				method: "GET",
				op: "customers.list",
				path: `${DOMAIN_LANE_BASE}/customers`,
				handle: async () => {
					seen.push({ op: "customers.list", body: undefined });
					return { status: 200, body: { data: [], hasMore: false } };
				},
			},
			{
				method: "POST",
				op: "customers.create",
				path: `${DOMAIN_LANE_BASE}/customers`,
				handle: async (_url, body) => {
					seen.push({ op: "customers.create", body });
					return { status: 201, body: { id: "cus_1" } };
				},
			},
		];
		return { routes, seen };
	};

	const post = (url: string, token: string, body: string): Promise<Response> =>
		fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body,
		});

	it("hands the parsed body to the matched route", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "dispatch", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({ email: "ada@example.com", first_name: "Ada" }),
		);

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ id: "cus_1" });
		expect(seen).toEqual([
			{
				op: "customers.create",
				body: { email: "ada@example.com", first_name: "Ada" },
			},
		]);
	});

	it("refuses a mutation on a read-only connector before reading anything", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(true, "read-only", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({ email: "ada@example.com", first_name: "Ada" }),
		);

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ code: "read_only" });
		// Nothing ran: not the route, and not a partial write behind it.
		expect(seen).toEqual([]);

		// Reads are unaffected — read-only is not "closed".
		const read = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			headers: { "x-studio-token": token },
		});
		expect(read.status).toBe(200);
	});

	it("names an unparseable body rather than reporting a broken instance", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "bad-json", routes);

		const response = await post(url, token, "{not json");

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ code: "invalid_input" });
		expect(seen).toEqual([]);
	});

	it("refuses a body past the cap without buffering it", async () => {
		const { routes, seen } = stubRoutes();
		const { url, token } = await bootConnector(false, "huge", routes);

		const response = await post(
			url,
			token,
			JSON.stringify({
				email: "ada@example.com",
				first_name: "Ada",
				metadata: { note: "x".repeat(128 * 1024) },
			}),
		);

		expect(response.status).toBe(400);
		const body = (await response.json()) as { code: string; message: string };
		expect(body.code).toBe("invalid_input");
		expect(body.message).toMatch(/65536 bytes/);
		expect(seen).toEqual([]);
	});

	it("tells a wrong verb apart from a wrong url", async () => {
		const { routes } = stubRoutes();
		const { url, token } = await bootConnector(false, "verbs", routes);

		const wrongVerb = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "PATCH",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: "{}",
		});
		expect(wrongVerb.status).toBe(405);
		expect(wrongVerb.headers.get("allow")).toBe("GET, POST");
		expect(await wrongVerb.json()).toMatchObject({
			code: "method_not_allowed",
		});

		const wrongUrl = await fetch(`${url}${DOMAIN_LANE_BASE}/nothing`, {
			method: "POST",
			headers: { "x-studio-token": token, "content-type": "application/json" },
			body: "{}",
		});
		expect(wrongUrl.status).toBe(404);
		expect(await wrongUrl.json()).toMatchObject({ code: "unknown_route" });
	});

	it("advertises the mutating verbs to a hosted-origin preflight", async () => {
		const { routes } = stubRoutes();
		const { url } = await bootConnector(false, "preflight", routes);

		const preflight = await fetch(`${url}${DOMAIN_LANE_BASE}/customers`, {
			method: "OPTIONS",
			headers: {
				origin: "https://studio.senly.app",
				"access-control-request-method": "PUT",
				"access-control-request-headers": "x-studio-token, content-type",
			},
		});
		// A browser that is not told PUT is allowed never sends the PUT.
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"PUT",
		);
		expect(preflight.headers.get("access-control-allow-methods")).toContain(
			"DELETE",
		);
	});
});
```

with the imports the file needs:

```ts
import type { DomainRoute } from "../src/lanes/domain";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain";
```

- [ ] **Step 2: Write the failing end-to-end case**

One case, inside the real-instance write describe Task 2 added to `packages/studio/tests/domain-lane.test.ts`. This is the only place the whole stack is real: http in, callable out, row in Postgres.

```ts
it("creates a customer over the connector's http surface", async () => {
	const token = generatePairingToken();
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "studio-writes-test",
				nodeEnv: "development",
				readOnly: false,
			}),
			domain: domainRoutes(lane),
		}),
	);

	try {
		const response = await fetch(`${server.url}${DOMAIN_LANE_BASE}/customers`, {
			method: "POST",
			headers: {
				"x-studio-token": token,
				"content-type": "application/json",
			},
			body: JSON.stringify({
				email: "over-http@example.com",
				first_name: "Http",
			}),
		});

		expect(response.status).toBe(201);
		const created = (await response.json()) as CustomerSummary;
		expect(created).toMatchObject({
			email: "over-http@example.com",
			firstName: "Http",
		});

		// The row is really there, read back through the lane's own
		// read half rather than through the answer we just got.
		expect((await lane.getCustomer(created.id)).customer.email).toBe(
			"over-http@example.com",
		);
	} finally {
		await server.stop();
	}
});
```

with, at the top of the test file:

```ts
import type { CustomerSummary } from "../src/lanes/domain/contract";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";
```

- [ ] **Step 3: Run both files and watch them fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/connector.test.ts tests/domain-lane.test.ts`
Expected: FAIL — every mutating request is answered `405 {"code":"invalid_query","message":"the domain lane is read-only; POST is not allowed."}` by the gate quoted above.

- [ ] **Step 4: Implement the dispatch**

`packages/studio/src/server/connector.ts`. Re-read it first; siblings edit this file in this phase.

Widen the advertised methods (:48-53) — a browser that is not told `PUT` is allowed never sends the `PUT`:

```ts
const CORS_HEADERS = {
	"access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
	"access-control-allow-headers": "content-type, x-studio-token",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;
```

Add the body reader above `serveDomain`:

```ts
/**
 * How much request body the domain lane accepts.
 *
 * A customer payload is a few hundred bytes; the only field with no natural
 * bound is `metadata`, and 64 KiB of it is already far past anything a form
 * produces. The cap is not a security boundary — the connector is loopback and
 * token-guarded — it is what stops a stuck or malformed client from making the
 * connector buffer without end.
 */
const DOMAIN_BODY_LIMIT_BYTES = 64 * 1024;

const MUTATING_METHODS = new Set(["POST", "PUT", "DELETE"]);

type BodyRead = { ok: true; text: string } | { ok: false; message: string };

/**
 * Read a request body, refusing anything past {@link DOMAIN_BODY_LIMIT_BYTES}.
 *
 * `content-length` is checked first so the ordinary oversize case costs zero
 * bytes read; the streaming count is still enforced, because a chunked upload
 * declares no length. On refusal the stream is paused rather than destroyed —
 * the caller answers first and destroys the socket once the response has
 * flushed, or the client reads a connection reset instead of the reason.
 */
const readBody = (request: IncomingMessage): Promise<BodyRead> => {
	const tooLarge = `the request body is larger than the ${DOMAIN_BODY_LIMIT_BYTES} bytes the domain lane accepts.`;
	const declared = Number(headerGet(request.headers, "content-length") ?? "");
	if (Number.isFinite(declared) && declared > DOMAIN_BODY_LIMIT_BYTES) {
		return Promise.resolve({ ok: false, message: tooLarge });
	}

	return new Promise<BodyRead>((resolve) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;
		const settle = (result: BodyRead): void => {
			if (settled) return;
			settled = true;
			resolve(result);
		};

		request.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > DOMAIN_BODY_LIMIT_BYTES) {
				request.pause();
				settle({ ok: false, message: tooLarge });
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () =>
			settle({ ok: true, text: Buffer.concat(chunks).toString("utf8") }),
		);
		request.on("error", () =>
			settle({ ok: false, message: "the request body could not be read." }),
		);
	});
};
```

Replace `serveDomain`'s body from the method gate (:331) to the end (:360), and update its doc comment (:284-288):

```ts
/**
 * Answer a domain-lane request. The lane's route table owns path matching,
 * query parsing, payload validation and error mapping, so this owns the four
 * things only the connector can: the guard, the read-only refusal, reading the
 * request body, and serializing what the route returns.
 */
```

```ts
const method = request.method ?? "GET";
const mutating = MUTATING_METHODS.has(method);

// Before the body is read and before any callable runs: a read-only
// connector's answer does not depend on what was sent, and a payload it
// will not act on is not worth buffering.
if (mutating && ctx.handshake.readOnly) {
	respond(
		response,
		DOMAIN_ERROR_STATUS.read_only,
		JSON.stringify({
			code: "read_only",
			message: `this connector is running read-only, so ${method} ${url.pathname} was not run against the instance.`,
		}),
		headers,
	);
	return;
}

const match = matchDomainRoute(routes, url, method);
if (!match.ok) {
	if (match.reason === "method_not_allowed") {
		// The path exists; the verb does not. Distinct from the 404 below,
		// and the `allow` header is what says so without a doc.
		respond(
			response,
			405,
			JSON.stringify({
				code: "method_not_allowed",
				message: `${method} is not allowed on ${url.pathname}; this path answers ${match.allow.join(", ")}.`,
			}),
			{ ...headers, allow: match.allow.join(", ") },
		);
		return;
	}

	respond(
		response,
		404,
		JSON.stringify({
			code: "unknown_route",
			message: `no domain route answers ${url.pathname}.`,
		}),
		headers,
	);
	return;
}

let payload: unknown;
if (mutating) {
	const body = await readBody(request);
	if (!body.ok) {
		// `connection: close` plus a destroy after the flush: the refusal
		// has to reach the client, and the rest of the upload must not.
		respond(
			response,
			DOMAIN_ERROR_STATUS.invalid_input,
			JSON.stringify({ code: "invalid_input", message: body.message }),
			{ ...headers, connection: "close" },
		);
		response.on("finish", () => request.destroy());
		return;
	}

	if (body.text.trim() !== "") {
		try {
			payload = JSON.parse(body.text);
		} catch {
			// The parser's own message quotes the offending bytes back;
			// what the caller needs is which of the two mistakes they made.
			respond(
				response,
				DOMAIN_ERROR_STATUS.invalid_input,
				JSON.stringify({
					code: "invalid_input",
					message: "the request body is not valid json.",
				}),
				headers,
			);
			return;
		}
	}
	// An empty body stays `undefined`: DELETE sends none, and for the
	// other two the route's own schema is what refuses it, with the field
	// names a form can use.
}

const result = await match.route.handle(url, payload);
respond(response, result.status, JSON.stringify(result.body), headers);
```

An oversize body is answered **400 `invalid_input`, not 413**. The status a lane code carries is fixed by `DOMAIN_ERROR_STATUS`, and the UI explains a failure by its code; a 413 wearing `invalid_input` would make one code mean two statuses, and a second code that means "too big" buys nothing a message cannot say. It is a request the caller can fix by sending less, which is what 400 means here.

- [ ] **Step 5: Run both files to verify they pass**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/connector.test.ts tests/domain-lane.test.ts`
Expected: the six dispatch cases pass with no containers; the http create passes with Docker and skips without it.

- [ ] **Step 6: Run the studio suite**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests`
Expected: green. `database-routes.test.ts` and `reference-routes.test.ts` exercise their own lanes' method gates, which this task does not touch.

- [ ] **Step 7: Commit**

```bash
git add packages/studio/src/server/connector.ts packages/studio/tests/connector.test.ts packages/studio/tests/domain-lane.test.ts
git commit -m "feat(studio): dispatch domain writes and gate them on read-only"
```

---

### Task 4: Read-only by default outside Development

**Why this task exists:** the spec's staged-hardening bullet says `--read-only`
"is the default outside Development from Phase 2"
(`docs/superpowers/specs/2026-09-08-senly-studio-design.md:924-925`), and Phase 2's
write half is exactly when that stops being free. Today the value is whatever
the flag said: `parseStudioFlags` sets `flags.readOnly = true` only for an
explicit `--read-only` (`packages/studio/src/server/launch.ts:61-62`, default
`false` at `:34`), and `launchStudio` forwards that raw flag verbatim to
`buildHandshake` (`:154`) and `createDatabaseLane` (`:163`). Nothing derives it
from the environment.

Presentation already exists and is **not** touched here: the server-rendered
banner appends `" · READ-ONLY"` when `handshake.readOnly`
(`packages/studio/src/server/shell.ts:37`) and the shell renders
`<Badge variant="secondary">read-only</Badge>`
(`packages/studio/ui/src/routes/shell/root-layout.tsx:374-376`). This task
changes what that boolean _means_, not who draws it.

**The resolution rule**, as one pure function so it is unit-testable without
booting a connector: `resolveReadOnly({ flag, environment })` — an explicit
`--read-only` always wins; otherwise the connector is writable only in
Development. It lives in `launch.ts` beside `parseStudioFlags`, the only other
flag logic in the package.

That needs an environment value that can say "I do not know". Today
`buildHandshake` collapses every unrecognised `NODE_ENV` to `"development"`
(`packages/studio/src/server/handshake.ts:25-30`), which is precisely the
wrong default for a write gate: `NODE_ENV=staging`, `NODE_ENV=prodution` or a
CI-injected label would unlock writes. So classification is extracted into
`resolveEnvironment(nodeEnv)` returning `StudioEnvironment | "unknown"`, and
`buildHandshake` keeps owning the wire value by mapping `"unknown"` to the
strictest environment the wire enum has (`"production"`) — the UI's zod schema
pins that enum (`packages/studio/ui/src/lib/connector.ts:13-15`), so no new
member is introduced and no UI change is needed. An **absent** `NODE_ENV`
stays Development: that is node's own convention and the case a developer
running `senly-studio ./src/app.ts` is actually in.

The consumer of the resolved value is already wired: the connector holds
`ctx.handshake` on its `HandleContext`
(`packages/studio/src/server/connector.ts:143`), so Task 3's mutation gate
reads `ctx.handshake.readOnly` and gets the resolved value for free. This task
adds no new `startStudioConnector` option and no new error code.

Out of scope, stated once: the spec's `--env development|test|staging|production`
override (`:938`) is not implemented here — only `NODE_ENV` classification is.

**Files:**

- Modify: `packages/studio/src/server/handshake.ts:1-32` (add `resolveEnvironment`, route `buildHandshake` through it)
- Modify: `packages/studio/src/server/launch.ts:1-10` (import), `:125-164` (resolve once, feed handshake + database lane)
- Test: Create `packages/studio/tests/handshake.test.ts`
- Test: Modify `packages/studio/tests/launch.test.ts:1-12` (imports), insert a `describe` after `:84`, add one case inside `describe("launchStudio")` before its closing `:166`

**Interfaces:**

- Consumes: `StudioFlags.readOnly` (`launch.ts:19`), `buildHandshake(input: { connectorVersion: string; apiVersion: string; appName: string; nodeEnv: string | undefined; readOnly: boolean }): HandshakeInfo` (`handshake.ts:14-32`, signature unchanged), `createDatabaseLane({ database, schemaIR, readOnly })` (`launch.ts:160-164`)
- Produces: `resolveEnvironment(nodeEnv: string | undefined): StudioEnvironment | "unknown"` (`src/server/handshake.ts`), `resolveReadOnly(input: { flag: boolean; environment: StudioEnvironment | "unknown" }): boolean` (`src/server/launch.ts`), and the guarantee that `HandshakeInfo.readOnly` is the _resolved_ value everywhere it is read

- [ ] **Step 1: Write the failing environment-classification test**

Create `packages/studio/tests/handshake.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { buildHandshake, resolveEnvironment } from "../src/server/handshake";

describe("resolveEnvironment", () => {
	it("recognises the three environments node actually sets", () => {
		expect(resolveEnvironment("development")).toBe("development");
		expect(resolveEnvironment("test")).toBe("test");
		expect(resolveEnvironment("production")).toBe("production");
	});

	it("treats an absent or blank NODE_ENV as development", () => {
		expect(resolveEnvironment(undefined)).toBe("development");
		expect(resolveEnvironment("")).toBe("development");
		expect(resolveEnvironment("  ")).toBe("development");
	});

	it("refuses to guess at anything else", () => {
		expect(resolveEnvironment("staging")).toBe("unknown");
		expect(resolveEnvironment("prodution")).toBe("unknown");
		expect(resolveEnvironment("Development")).toBe("unknown");
	});
});

describe("buildHandshake", () => {
	it("reports an unclassifiable environment as the strictest one", () => {
		const handshake = buildHandshake({
			connectorVersion: "0.0.0",
			apiVersion: "2026-08-27",
			appName: "handshake-test",
			nodeEnv: "staging",
			readOnly: true,
		});
		expect(handshake.environment).toBe("production");
	});

	it("passes the three known environments through", () => {
		const of = (nodeEnv: string | undefined) =>
			buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "handshake-test",
				nodeEnv,
				readOnly: false,
			}).environment;
		expect(of("development")).toBe("development");
		expect(of("test")).toBe("test");
		expect(of("production")).toBe("production");
		expect(of(undefined)).toBe("development");
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/handshake.test.ts`
Expected: FAIL — `resolveEnvironment` is not exported from `../src/server/handshake`, and `buildHandshake({ nodeEnv: "staging" })` returns `"development"`.

- [ ] **Step 3: Implement the classifier**

Replace `packages/studio/src/server/handshake.ts:14-32` (the current
`buildHandshake`, whose inline ternary at `:25-30` is what collapses an
unknown `NODE_ENV` into development) with:

```ts
/**
 * Classify NODE_ENV. Anything unrecognised — `staging`, a typo, a label some
 * CI injected — resolves to "unknown", NOT to development: the read-only
 * default keys off this value, and a misspelled environment must never be
 * the thing that unlocks writes. Fail closed.
 *
 * An absent or blank NODE_ENV is development: that is node's own convention,
 * and it is the case a developer running `senly-studio ./src/app.ts` in their
 * own app is actually in.
 */
export const resolveEnvironment = (
	nodeEnv: string | undefined,
): StudioEnvironment | "unknown" => {
	const value = nodeEnv?.trim() ?? "";
	if (value === "") return "development";
	if (value === "development" || value === "test" || value === "production")
		return value;
	return "unknown";
};

export const buildHandshake = (input: {
	connectorVersion: string;
	apiVersion: string;
	appName: string;
	nodeEnv: string | undefined;
	readOnly: boolean;
}): HandshakeInfo => {
	const resolved = resolveEnvironment(input.nodeEnv);
	return {
		connectorVersion: input.connectorVersion,
		protocolVersion: PROTOCOL_VERSION,
		apiVersion: input.apiVersion,
		appName: input.appName,
		// The wire enum has no "unknown" member and the shell's zod schema
		// pins it (ui/src/lib/connector.ts:13-15), so an environment we
		// cannot classify is reported as the strictest one we have rather
		// than the friendliest one — consistent with the read-only value
		// resolved beside it.
		environment: resolved === "unknown" ? "production" : resolved,
		readOnly: input.readOnly,
	};
};
```

- [ ] **Step 4: Run it green**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/handshake.test.ts`
Expected: 5 passed.

- [ ] **Step 5: Write the failing resolution test**

In `packages/studio/tests/launch.test.ts`, extend the import at `:8-12` to
`import { launchStudio, parseStudioFlags, resolveReadOnly, StudioFlagError } from "../src/server/launch";`
and insert after the `describe("parseStudioFlags")` block that ends at `:85`:

```ts
describe("resolveReadOnly", () => {
	it("honours an explicit --read-only even in development", () => {
		expect(resolveReadOnly({ flag: true, environment: "development" })).toBe(
			true,
		);
	});

	it("leaves development writable when the flag is absent", () => {
		expect(resolveReadOnly({ flag: false, environment: "development" })).toBe(
			false,
		);
	});

	it("is read-only in production without the flag", () => {
		expect(resolveReadOnly({ flag: false, environment: "production" })).toBe(
			true,
		);
	});

	it("is read-only in test without the flag", () => {
		expect(resolveReadOnly({ flag: false, environment: "test" })).toBe(true);
	});

	it("is read-only when the environment cannot be classified", () => {
		// NODE_ENV=staging must not read as development: an environment we
		// cannot name is not one we hand writes to.
		expect(resolveReadOnly({ flag: false, environment: "unknown" })).toBe(true);
	});
});
```

Then add this case inside `describe("launchStudio")`, after the case that ends
at `:145` and before the block's closing `:166`:

```ts
it("defaults to read-only outside development", async () => {
	// 24984 sits outside the 4983-4993 studio range, like its neighbour
	// above, so no sibling suite can hold it.
	const dir = await makeDir();
	await writeFile(
		join(dir, "app.ts"),
		'export const senly = { options: { appName: "readonly-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
	);
	const priorStudioEnv = process.env.SENLY_STUDIO;
	const session = await launchStudio({
		// No --read-only anywhere on the command line.
		flags: parseStudioFlags(["app.ts"]),
		cwd: dir,
		env: { NODE_ENV: "production" },
		pickPort: async () => 24984,
		openBrowser: async () => {},
	});
	try {
		expect(session.handshake.readOnly).toBe(true);
		expect(session.handshake.environment).toBe("production");
		// The banner the connector serves reads off the same value.
		const page = await (await fetch(session.url)).text();
		expect(page).toContain("READ-ONLY");
	} finally {
		await session.stop();
		if (priorStudioEnv === undefined) {
			delete process.env.SENLY_STUDIO;
		} else {
			process.env.SENLY_STUDIO = priorStudioEnv;
		}
	}
});
```

- [ ] **Step 6: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/launch.test.ts`
Expected: FAIL — `resolveReadOnly` is not exported from `../src/server/launch`, and the new `launchStudio` case reports `readOnly: false` under `NODE_ENV=production`.

- [ ] **Step 7: Implement the rule and thread the resolved value**

In `packages/studio/src/server/launch.ts`, change the connector import at `:6-7`
to pull the classifier in as well:

```ts
import {
	buildHandshake,
	resolveEnvironment,
	startStudioConnector,
} from "./connector";
import type { HandshakeInfo, StudioEnvironment } from "./connector";
```

and re-export both from `connector.ts` beside the existing pair at `:45-46`:

```ts
export { buildHandshake, resolveEnvironment } from "./handshake";
export type { HandshakeInfo, StudioEnvironment } from "./handshake";
```

Add `resolveReadOnly` immediately after `parseStudioFlags` ends at `:83`:

```ts
/**
 * `--read-only` is the default outside Development
 * (spec, "Hosted-UI hardening, staged"). An explicit `--read-only` always
 * wins; otherwise the connector is writable only in Development.
 *
 * `"unknown"` is deliberately not Development, so an environment we could
 * not classify resolves read-only. The alternative — treating an
 * unrecognised NODE_ENV as development — means one typo in a deploy script
 * hands a hosted UI write access to a live ledger.
 */
export const resolveReadOnly = (input: {
	flag: boolean;
	environment: StudioEnvironment | "unknown";
}): boolean => input.flag || input.environment !== "development";
```

Then replace `launch.ts:149-164` — the `buildHandshake` call that passes
`readOnly: input.flags.readOnly` at `:154` and the `createDatabaseLane` call
that passes it again at `:163` — with a single resolution feeding both:

```ts
// Resolved once, here: the handshake is what every consumer reads the
// value from (the shell badge, the banner, and the connector's own
// mutation gate via `ctx.handshake.readOnly`), so the raw flag must not
// reach any of them.
const environment = resolveEnvironment(input.env.NODE_ENV);
const readOnly = resolveReadOnly({
	flag: input.flags.readOnly,
	environment,
});
const handshake = buildHandshake({
	connectorVersion: CONNECTOR_VERSION,
	apiVersion,
	appName: instance.options.appName ?? "Senly",
	nodeEnv: input.env.NODE_ENV,
	readOnly,
});

// `options.database` is the caller's original driver object, preserved
// verbatim by createPaymentContext — the only raw-read handle a booted
// instance leaves behind.
const database = createDatabaseLane({
	database: instance.options.database,
	schemaIR: instance.$schema,
	readOnly,
});
```

- [ ] **Step 8: Run the affected suites green**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/launch.test.ts tests/handshake.test.ts tests/connector.test.ts tests/shell-bundle.test.ts`
Expected: all passed. The four existing `buildHandshake` callers in the suites
(`connector.test.ts:28-34`, `database-routes.test.ts:121-127`,
`reference-routes.test.ts:82-88`, `shell-bundle.test.ts:53-59`) all pass
`nodeEnv: "development"`, so none of them change behaviour; `shell-bundle.test.ts:247`
still asserts the `DEVELOPMENT` banner.

- [ ] **Step 9: Commit**

```bash
git add packages/studio/src/server/handshake.ts packages/studio/src/server/connector.ts packages/studio/src/server/launch.ts packages/studio/tests/handshake.test.ts packages/studio/tests/launch.test.ts
git commit -m "feat(studio): make read-only the default outside development"
```

---

### Task 5: Append-only RPC audit journal

**Why this task exists:** the spec's staged-hardening bullet promises a
"connector-side append-only audit log of every RPC (lane, op, actor)"
(`docs/superpowers/specs/2026-09-08-senly-studio-design.md:923`). The
connector currently records nothing: `handle`
(`packages/studio/src/server/connector.ts:169-282`) dispatches to
`serveDomain`/`serveDatabase`/`serveReference` and each one calls `respond`
and forgets.

**Where the hook goes, and why it is not per-lane.** One listener in `handle`,
immediately after the URL is parsed (`connector.ts:186`), before any lane
branch. A lane that has to remember to journal is a hole the first time
someone adds a route — and Phase 2 is adding routes. Classification
(`lane` + `op`) happens from the URL and method up front; the entry is written
on the response's `finish` event, which is where the real status code is
known, so `outcome` is observed rather than predicted. The OPTIONS preflight
returns at `:178-184`, above the hook: a CORS preflight is not an RPC.

**Where the journal is written.** `<root>/.senly/studio/rpc-audit.jsonl`,
where `root` is the cwd the CLI was launched from. This matches the precedent
in `docs/superpowers/plans/2026-09-11-studio-repair-agent.md:233-234`
(`reportDir = join(root, ".senly", "reports", id)`) — the same `.senly/`
directory, one subdirectory per concern, JSON on disk. Newline-delimited JSON
rather than one file per entry: an audit trail's whole job is to be
`grep`-able and `tail`-able in order, and `appendFile` with `O_APPEND` is the
only write mode that is append-only by construction.

**What one entry contains.** ISO timestamp, lane, op, actor, outcome, status,
HTTP method and path:

```json
{
	"at": "2026-09-12T09:14:02.113Z",
	"lane": "domain",
	"op": "customers.create",
	"actor": "studio:dev",
	"outcome": "ok",
	"status": 201,
	"method": "POST",
	"path": "/api/studio/domain/customers"
}
```

`path` is `url.pathname`, never `url.href`: the guard authorizes against the
full URL, so a query string is a place a token could appear, and an audit log
that leaks the session token is a liability rather than a control.

The actor is `STUDIO_ACTOR` (`"studio:dev"`, from
`packages/studio/src/lanes/domain/actor.ts`, Task 2) on **every** entry,
reads included. The actor answers "who was the connector acting as", not
"did this mutate". One caveat to record here so nobody later "fixes" it:
`audit_logs.actor_type` is the Postgres enum `audit_actor('PROVIDER','SYSTEM','API')`
and every customer route hardcodes `AuditActor.API`, so `studio:dev` is not
representable in `actor_type` without a migration — it belongs in this
journal and in the free-form `actor_id` varchar, never as a new enum member.

**What happens when the write fails.** Nothing, as far as the request is
concerned. `record` is fire-and-forget: it appends to a serialized promise
chain and swallows the failure, reporting once per run through `onError`
(default: one `console.warn`). A read-only checkout, a full disk or a
`.senly` path that is a file must not turn a working connector into a broken
one, and must not turn one broken write into a log-spam loop. The journal is
evidence, not a dependency.

**Volume.** "Every RPC" means reads too, so one page of the customers list is
one line and a browsing session is a few hundred lines an hour. It stays
bounded two ways: only `/api/studio/**` lane traffic is journaled (the shell
bundle, its hashed assets and the reference SPA are static files and would
otherwise bury the trail), and the file rotates once to
`rpc-audit.jsonl.1` past `JOURNAL_MAX_BYTES` (8 MiB), capping a checkout at
16 MiB. Rotation is not a rewrite: no entry is ever edited or removed in
place.

A path inside a lane prefix that matches no route journals with `op: "unknown"`
rather than being dropped — a 404 storm against the domain lane is exactly
the thing you want a record of. A path outside every lane prefix is not an
RPC and is not journaled.

Not in this plan: the spec's `schemaHash` drift guard on mutating requests
(`:150`). `schemaHash` does not exist anywhere in `packages/studio` today, so
there is nothing to compare against; it is out of scope here. Also worth
noting for the spec owner: the As-built block at `:251` still says the domain
route table is GET-only, and `:923-924` still schedules this audit log for
Phase 3 — both describe the world before this plan.

**Files:**

- Create: `packages/studio/src/server/journal.ts`
- Modify: `packages/studio/src/server/connector.ts` — imports (`:8-46`), `startStudioConnector` options + `ctx` (`:55-95`), `stop` (`:129-137`), `HandleContext` (`:139-148`), new `classifyRpc` helper after `respond` (`:167`), the hook in `handle` (`:186`)
- Modify: `packages/studio/src/server/launch.ts:194-201` (construct the journal, pass it to the connector)
- Test: Create `packages/studio/tests/rpc-journal.test.ts`

Line numbers are against HEAD as of 2026-09-12. Tasks 1-3 also edit
`connector.ts`; re-read the file before this task's Step 3 and anchor on the
named constructs (`startStudioConnector`, `HandleContext`, `handle`,
`serveDomain`) rather than the numbers.

**Interfaces:**

- Consumes: `STUDIO_ACTOR: string` (`src/lanes/domain/actor.ts`, Task 2), `DomainRoute { method: string; path: string; op: string; handle(...): Promise<DomainRouteResult> }` — the `op` field added in Task 1 (`overview.read`, `customers.list`, `customers.get`, `customers.create`, `customers.update`, `customers.delete`), `matchDomainRoute(routes: DomainRoute[], url: URL): DomainRoute | null` (`src/lanes/domain/index.ts`), `DOMAIN_LANE_BASE`, `DATABASE_LANE_BASE`, `REFERENCE_LANE_BASE`
- Consumes (ordering): Task 3's non-GET dispatch in `serveDomain`. This task lands after Tasks 1-3, and the POST case in Step 1 asserts a `201`, which requires a mutation route to actually be reachable over HTTP. The classifier itself does not depend on it — it narrows the route table by method on its own, so a `405` would still journal `customers.create` with `outcome: "error"`. Nothing else here assumes a handler arity: the fake routes in the test use zero-argument `handle`, which stays assignable whatever shape Task 3 gives it.
- Produces: `journalPath(root: string): string`, `JOURNAL_MAX_BYTES: number`, `type RpcLane = "handshake" | "domain" | "database" | "reference"`, `type RpcJournalEntry = { at: string; lane: RpcLane; op: string; actor: string; outcome: "ok" | "error"; status: number; method: string; path: string }`, `type RpcJournal = { record(entry: RpcJournalEntry): void; flush(): Promise<void> }`, `createRpcJournal(options: { root: string; maxBytes?: number; onError?: (error: unknown) => void }): RpcJournal`, and a new `journal?: RpcJournal | undefined` option on `startStudioConnector`

- [ ] **Step 1: Write the failing journal-module test**

Create `packages/studio/tests/rpc-journal.test.ts`:

```ts
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { STUDIO_ACTOR } from "../src/lanes/domain/actor";
import { DOMAIN_LANE_BASE } from "../src/lanes/domain";
import type { DomainRoute } from "../src/lanes/domain";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { createRpcJournal, journalPath } from "../src/server/journal";
import type { RpcJournalEntry } from "../src/server/journal";
import { generatePairingToken } from "../src/server/security";
import { bootOnFreePort } from "./support/free-port";

const sandboxes: string[] = [];

const makeRoot = async (): Promise<string> => {
	const root = join(
		tmpdir(),
		`senly-studio-journal-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(root, { recursive: true });
	sandboxes.push(root);
	return root;
};

afterEach(async () => {
	await Promise.all(
		sandboxes
			.splice(0)
			.map((root) =>
				rm(root, { recursive: true, force: true }).catch(() => {}),
			),
	);
});

// Two routes on one path, so the journal has to pick the op by method and
// not merely by pathname.
const ROUTES: DomainRoute[] = [
	{
		method: "GET",
		path: `${DOMAIN_LANE_BASE}/customers`,
		op: "customers.list",
		handle: async () => ({ status: 200, body: { data: [], hasMore: false } }),
	},
	{
		method: "POST",
		path: `${DOMAIN_LANE_BASE}/customers`,
		op: "customers.create",
		handle: async () => ({
			status: 201,
			body: { id: "cus_00000000-0000-4000-8000-000000000000" },
		}),
	},
];

const entries = async (
	root: string,
	expected: number,
): Promise<RpcJournalEntry[]> => {
	// The journal is written from the response's `finish` listener, which can
	// land a tick after fetch resolves; poll rather than sleep a fixed time.
	for (let attempt = 0; attempt < 40; attempt++) {
		const text = await readFile(journalPath(root), "utf8").catch(() => "");
		const lines = text.split("\n").filter((line) => line !== "");
		if (lines.length >= expected)
			return lines.map((line) => JSON.parse(line) as RpcJournalEntry);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`the journal never reached ${expected} entries`);
};

const bootJournalled = async (
	root: string,
): Promise<{
	url: string;
	token: string;
	failures: unknown[];
	stop(): Promise<void>;
}> => {
	const token = generatePairingToken();
	const failures: unknown[] = [];
	const journal = createRpcJournal({
		root,
		onError: (error) => {
			failures.push(error);
		},
	});
	const server = await bootOnFreePort((port) =>
		startStudioConnector({
			port,
			token,
			handshake: buildHandshake({
				connectorVersion: "0.0.0",
				apiVersion: "2026-08-27",
				appName: "journal-test",
				nodeEnv: "development",
				readOnly: false,
			}),
			domain: ROUTES,
			journal,
		}),
	);
	return { url: server.url, token, failures, stop: server.stop };
};

describe("studio rpc journal", () => {
	it("appends one entry per rpc, naming lane, op and actor", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers?limit=5`,
				{ headers: { "x-studio-token": connector.token } },
			);
			expect(answered.status).toBe(200);

			const journaled = await entries(root, 1);
			expect(journaled).toHaveLength(1);
			expect(journaled[0]).toMatchObject({
				lane: "domain",
				op: "customers.list",
				actor: STUDIO_ACTOR,
				outcome: "ok",
				status: 200,
				method: "GET",
				// The query string never lands in the journal: it is a place a
				// token can appear.
				path: `${DOMAIN_LANE_BASE}/customers`,
			});
			expect(journaled[0]?.at).toMatch(
				/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
			);
		} finally {
			await connector.stop();
		}
	});

	it("records studio:dev as the actor on a domain write", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers`,
				{
					method: "POST",
					headers: {
						"x-studio-token": connector.token,
						"content-type": "application/json",
					},
					body: JSON.stringify({ email: "ada@example.com" }),
				},
			);
			expect(answered.status).toBe(201);

			const journaled = await entries(root, 1);
			expect(journaled[0]).toMatchObject({
				lane: "domain",
				op: "customers.create",
				actor: "studio:dev",
				outcome: "ok",
				status: 201,
				method: "POST",
			});
		} finally {
			await connector.stop();
		}
	});

	it("appends across requests instead of rewriting, and records a miss", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			await fetch(`${connector.url}${DOMAIN_LANE_BASE}/customers`, {
				headers: { "x-studio-token": connector.token },
			});
			await entries(root, 1);
			const afterFirst = await readFile(journalPath(root), "utf8");

			const missed = await fetch(`${connector.url}${DOMAIN_LANE_BASE}/nope`, {
				headers: { "x-studio-token": connector.token },
			});
			expect(missed.status).toBe(404);

			const journaled = await entries(root, 2);
			expect(journaled).toHaveLength(2);
			// The first entry is byte-identical: the second request appended.
			expect(
				(await readFile(journalPath(root), "utf8")).startsWith(afterFirst),
			).toBe(true);
			expect(journaled[0]?.op).toBe("customers.list");
			// A path inside the lane that matches no route is still evidence.
			expect(journaled[1]).toMatchObject({
				lane: "domain",
				op: "unknown",
				outcome: "error",
				status: 404,
			});
		} finally {
			await connector.stop();
		}
	});

	it("never journals the shell or its assets", async () => {
		const root = await makeRoot();
		const connector = await bootJournalled(root);
		try {
			const page = await fetch(connector.url);
			expect(page.status).toBe(200);
			// Give the finish listener the same window the other cases get.
			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(await stat(journalPath(root)).catch(() => null)).toBeNull();
		} finally {
			await connector.stop();
		}
	});

	it("keeps serving when the journal cannot be written", async () => {
		const root = await makeRoot();
		// `.senly` is a file, so creating `.senly/studio` fails with ENOTDIR.
		await writeFile(join(root, ".senly"), "not a directory\n");
		const connector = await bootJournalled(root);
		try {
			const answered = await fetch(
				`${connector.url}${DOMAIN_LANE_BASE}/customers`,
				{ headers: { "x-studio-token": connector.token } },
			);
			expect(answered.status).toBe(200);
			expect(await answered.json()).toEqual({ data: [], hasMore: false });

			await new Promise((resolve) => setTimeout(resolve, 100));
			expect(connector.failures.length).toBeGreaterThan(0);
		} finally {
			await connector.stop();
		}
	});

	it("rotates once past its size cap without rewriting entries", async () => {
		const root = await makeRoot();
		const first: RpcJournalEntry = {
			at: "2026-09-12T00:00:00.000Z",
			lane: "domain",
			op: "customers.list",
			actor: STUDIO_ACTOR,
			outcome: "ok",
			status: 200,
			method: "GET",
			path: `${DOMAIN_LANE_BASE}/customers`,
		};
		// One entry fits, two do not — measured, not guessed.
		const width = Buffer.byteLength(`${JSON.stringify(first)}\n`);
		const journal = createRpcJournal({ root, maxBytes: width + 1 });
		journal.record(first);
		journal.record({ ...first, op: "customers.get", status: 200 });
		await journal.flush();

		const live = await readFile(journalPath(root), "utf8");
		const rotated = await readFile(`${journalPath(root)}.1`, "utf8");
		expect(live.trim().split("\n")).toHaveLength(1);
		expect(JSON.parse(live.trim()).op).toBe("customers.get");
		expect(JSON.parse(rotated.trim()).op).toBe("customers.list");
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/rpc-journal.test.ts`
Expected: FAIL — cannot resolve `../src/server/journal`.

- [ ] **Step 3: Implement the journal module**

Create `packages/studio/src/server/journal.ts`:

```ts
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * The connector's append-only record of every rpc it answered: which lane,
 * which op, which actor, what came back. Newline-delimited json, because an
 * audit trail's whole job is to be readable in order with `tail` and `grep`,
 * and because `appendFile` is append-only by construction — no entry is ever
 * rewritten in place.
 *
 * The journal is evidence, not a dependency. Every failure mode here ends in
 * "keep serving the request".
 */

/** Rotate once past this; a checkout holds at most two generations. */
export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;

export type RpcLane = "handshake" | "domain" | "database" | "reference";

export type RpcJournalEntry = {
	/** ISO 8601, stamped when the response finished. */
	at: string;
	lane: RpcLane;
	/** Dotted op name, e.g. `customers.create`; `unknown` for an unmatched path. */
	op: string;
	actor: string;
	outcome: "ok" | "error";
	status: number;
	method: string;
	/** `url.pathname` only — a query string can carry a token. */
	path: string;
};

export type RpcJournal = {
	/** Fire-and-forget: never throws, never rejects, never blocks a response. */
	record(entry: RpcJournalEntry): void;
	/** Settle the pending appends. Called on connector shutdown and in tests. */
	flush(): Promise<void>;
};

export const journalPath = (root: string): string =>
	join(root, ".senly", "studio", "rpc-audit.jsonl");

export const createRpcJournal = (options: {
	root: string;
	maxBytes?: number;
	onError?: (error: unknown) => void;
}): RpcJournal => {
	const path = journalPath(options.root);
	const maxBytes = options.maxBytes ?? JOURNAL_MAX_BYTES;
	const report =
		options.onError ??
		((error: unknown) => {
			console.warn(
				`studio rpc journal: ${error instanceof Error ? error.message : String(error)}`,
			);
		});

	// Measured once from disk, then tracked in memory: the size check must not
	// cost a stat per request.
	let bytes: number | null = null;
	// Appends are serialized through one chain, so two concurrent requests
	// cannot interleave halves of a line.
	let chain: Promise<void> = Promise.resolve();
	let reported = false;

	const append = async (line: string): Promise<void> => {
		if (bytes === null) {
			await mkdir(dirname(path), { recursive: true });
			bytes = await stat(path).then(
				(info) => info.size,
				() => 0,
			);
		}
		const width = Buffer.byteLength(line);
		if (bytes > 0 && bytes + width > maxBytes) {
			await rename(path, `${path}.1`);
			bytes = 0;
		}
		await appendFile(path, line);
		bytes += width;
	};

	return {
		record: (entry) => {
			const line = `${JSON.stringify(entry)}\n`;
			chain = chain
				.then(() => append(line))
				.catch((error: unknown) => {
					// A read-only checkout or a full disk must not take the
					// connector down with it, and one broken write must not
					// turn into a log-spam loop: report once per run, then
					// stay quiet and keep trying.
					bytes = null;
					if (reported) return;
					reported = true;
					report(error);
				});
		},
		flush: () => chain,
	};
};
```

- [ ] **Step 4: Run it and watch the module tests pass and the connector tests fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/rpc-journal.test.ts`
Expected: FAIL — "rotates once past its size cap" passes; every case that boots
a connector fails, because `startStudioConnector` has no `journal` option and
nothing is ever recorded (`the journal never reached 1 entries`).

- [ ] **Step 5: Wire the journal into the connector's single dispatch point**

In `packages/studio/src/server/connector.ts`, add to the import block
(beside the domain imports at `:22-24`):

```ts
import { STUDIO_ACTOR } from "../lanes/domain/actor";
import type { RpcJournal, RpcLane } from "./journal";
```

Add the option after `domain?: DomainRoute[] | undefined` at `:77-78`:

```ts
	/**
	 * Append-only record of every rpc this connector answers. Absent in the
	 * suites that boot a bare connector; `launchStudio` always supplies one.
	 */
	journal?: RpcJournal | undefined;
```

Add it to the `ctx` literal after `domain:` at `:88`:

```ts
		journal: options.journal ?? null,
```

Flush it on shutdown, in `stop` at `:131-135`, after the lane closes:

```ts
		stop: async () => {
			await closeServer();
			// The lane owns the driver handle it opened for this run.
			await options.database?.close();
			// Let the last entries land before the process can exit.
			await options.journal?.flush();
		},
```

Add the field to `HandleContext` after `domain` at `:145`:

```ts
journal: RpcJournal | null;
```

Add `classifyRpc` after `respond` ends at `:167`:

```ts
/**
 * Name the rpc a request is asking for, before anything dispatches.
 *
 * `null` means "not an rpc": the shell html, its hashed assets and the
 * reference spa are static files, and journaling them would bury the audit
 * trail in noise. A path INSIDE a lane prefix that matches no route is still
 * an rpc — it journals with op `unknown`, because a 404 storm against the
 * domain lane is exactly the thing you want a record of.
 */
const classifyRpc = (
	method: string,
	url: URL,
	routes: DomainRoute[] | null,
): { lane: RpcLane; op: string } | null => {
	if (url.pathname === "/api/studio/handshake")
		return { lane: "handshake", op: "handshake.get" };
	if (
		url.pathname === DOMAIN_LANE_BASE ||
		url.pathname.startsWith(`${DOMAIN_LANE_BASE}/`)
	) {
		// The journal must name the op the request actually asked for, so it
		// narrows the table to the request's method itself rather than
		// assuming the matcher does.
		const matched =
			routes === null
				? null
				: matchDomainRoute(
						routes.filter((route) => route.method === method),
						url,
					);
		return { lane: "domain", op: matched?.op ?? "unknown" };
	}
	if (url.pathname.startsWith(`${DATABASE_LANE_BASE}/`))
		return {
			lane: "database",
			op: `database.${url.pathname.slice(DATABASE_LANE_BASE.length + 1)}`,
		};
	if (url.pathname.startsWith(`${REFERENCE_LANE_BASE}/`))
		return {
			lane: "reference",
			op: `reference.${url.pathname.slice(REFERENCE_LANE_BASE.length + 1)}`,
		};
	return null;
};
```

Then add the hook in `handle`, directly after the URL is built at `:186` and
above the `/` comment at `:188-189` — one place, so no lane can forget:

```ts
const rpc = classifyRpc(request.method ?? "GET", url, ctx.domain);
const journal = ctx.journal;
if (rpc !== null && journal !== null) {
	// Recorded on `finish`, not here: the status code is the outcome, and
	// it is not known until the lane has answered. The OPTIONS preflight
	// returned above — a preflight is not an rpc.
	response.on("finish", () => {
		journal.record({
			at: new Date().toISOString(),
			lane: rpc.lane,
			op: rpc.op,
			actor: STUDIO_ACTOR,
			outcome: response.statusCode < 400 ? "ok" : "error",
			status: response.statusCode,
			method: request.method ?? "GET",
			path: url.pathname,
		});
	});
}
```

- [ ] **Step 6: Run the journal suite green**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/rpc-journal.test.ts`
Expected: 6 passed.

- [ ] **Step 7: Commit the journal**

```bash
git add packages/studio/src/server/journal.ts packages/studio/src/server/connector.ts packages/studio/tests/rpc-journal.test.ts
git commit -m "feat(studio): journal every connector rpc append-only"
```

- [ ] **Step 8: Write the failing launch test**

A journal nobody constructs is a journal that never runs. Add this case
inside `describe("launchStudio")` in `packages/studio/tests/launch.test.ts`,
after the read-only case added in Task 4, and extend that file's
`node:fs/promises` import at `:1` to include `readFile`:

```ts
it("journals the rpcs a launched connector answers", async () => {
	// 24985: outside the 4983-4993 studio range, like its neighbours.
	const dir = await makeDir();
	await writeFile(
		join(dir, "app.ts"),
		'export const senly = { options: { appName: "journal-launch-test", version: "2026-08-27", database: {} }, handler: () => {} };\n',
	);
	const priorStudioEnv = process.env.SENLY_STUDIO;
	const session = await launchStudio({
		flags: parseStudioFlags(["app.ts"]),
		cwd: dir,
		env: {},
		pickPort: async () => 24985,
		openBrowser: async () => {},
	});
	const token = new URLSearchParams(
		session.pairingUrl.slice(session.pairingUrl.indexOf("#") + 1),
	).get("token");
	try {
		const served = await fetch(`${session.url}/api/studio/handshake`, {
			headers: { "x-studio-token": token ?? "" },
		});
		expect(served.status).toBe(200);
	} finally {
		// `stop` flushes the journal, so the file is complete after it.
		await session.stop();
		if (priorStudioEnv === undefined) {
			delete process.env.SENLY_STUDIO;
		} else {
			process.env.SENLY_STUDIO = priorStudioEnv;
		}
	}

	const journaled = (
		await readFile(join(dir, ".senly", "studio", "rpc-audit.jsonl"), "utf8")
	)
		.split("\n")
		.filter((line) => line !== "")
		// SAFETY: the journal writes one entry per line.
		.map(
			(line) => JSON.parse(line) as { lane: string; op: string; actor: string },
		);
	expect(journaled).toHaveLength(1);
	expect(journaled[0]).toMatchObject({
		lane: "handshake",
		op: "handshake.get",
		actor: "studio:dev",
	});
});
```

- [ ] **Step 9: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/launch.test.ts`
Expected: FAIL — `ENOENT: .senly/studio/rpc-audit.jsonl`; `launchStudio` never builds a journal.

- [ ] **Step 10: Construct the journal in launchStudio**

In `packages/studio/src/server/launch.ts`, add the import beside the other
server imports at `:6-10`:

```ts
import { createRpcJournal } from "./journal";
```

and replace the `startStudioConnector` call at `:194-201`:

```ts
// Rooted at the cwd the cli was launched from, next to the repair
// journal's `.senly/reports`: the record belongs to the checkout being
// inspected, not to the studio package.
const journal = createRpcJournal({ root: input.cwd });

const server = await startStudioConnector({
	port,
	token,
	handshake,
	database,
	reference,
	domain: domainRoutes(domainLane),
	journal,
});
```

- [ ] **Step 11: Run the affected suites green**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/launch.test.ts tests/rpc-journal.test.ts tests/connector.test.ts tests/database-routes.test.ts tests/reference-routes.test.ts`
Expected: all passed. The suites that boot a bare connector pass no `journal`,
so `ctx.journal` is `null` and the hook is inert for them.

- [ ] **Step 12: Commit the wiring**

```bash
git add packages/studio/src/server/launch.ts packages/studio/tests/launch.test.ts
git commit -m "feat(studio): journal rpcs for every launched connector"
```

### Task 6: The mutating domain client and its mutation hooks

**Files:**

- Modify: `packages/studio/ui/src/lib/domain-client.ts` — doc block 22-34, `DomainClient` type 47-56, `laneError` 62-85, `request` 87-138, returned object 140-159
- Create: `packages/studio/ui/src/lib/domain-errors.ts` — the lane's copy maps, moved out of `routes/customers/errors.tsx` so the shell can reach them
- Modify: `packages/studio/ui/src/routes/customers/errors.tsx` — lines 1-61: `LaneCopy`, `LANE_COPY`, `CONNECTOR_COPY` and `explain` move to `lib/domain-errors.ts`; the file keeps only `DomainErrorPanel`
- Modify: `packages/studio/ui/src/lib/queries.ts` — imports 1-21, `useCustomer` 184-193, three new hooks appended
- Modify: `packages/studio/ui/src/app.tsx` — lines 1-19
- Test: `packages/studio/ui/tests/domain-writes.test.ts`

**Interfaces:**

- Consumes, from `packages/studio/src/lanes/domain/contract.ts` as Tasks 2-3 leave it:
  `customerCreateInputSchema` / `CustomerCreateInput` (the SDK's `customerCreateSchema.omit({ id: true })`) and `customerUpdateInputSchema` / `CustomerUpdateInput` (the SDK's `customerUpdateSchema` verbatim, refine included), both re-derived from the new browser-safe `@senly/core/schemas` subpath — so their fields are the SDK's **snake_case** names and the form's idea of valid is the callable's, byte for byte; `customerSummarySchema` / `CustomerSummary` (existing, line 83) as the create **and** update response; `customerDeletedSchema` / `CustomerDeleted` = `{ id: string; deleted: true }`; `DOMAIN_LANE_BASE`; `domainErrorSchema`; `DomainErrorCode` extended to `"unknown_customer" | "domain_unavailable" | "invalid_query" | "read_only" | "invalid_input" | "write_failed"`.
- Routes: `POST ${DOMAIN_LANE_BASE}/customers` answering **201**, `PUT ${DOMAIN_LANE_BASE}/customers/:id` and `DELETE` on the same path answering 200. Nothing here keys on `status === 200`: the client branches on `response.ok`, which is why a 201 needs no special case.
- Two connector-level codes the lane does not own: `method_not_allowed` (405, with an `allow` header) and `unknown_route` (404). Neither is in `domainErrorCodeSchema`, so `domainErrorSchema.safeParse` misses them and the client raises `ConnectorError("protocol", …)`. That is the right answer — a wrong verb or a path that does not exist is a bug in this build, not a situation the reader can act on, and the shell's protocol copy already says "likely a version mismatch".
- Produces:
  - `DomainClient.createCustomer(input: CustomerCreateInput, signal?: AbortSignal): Promise<CustomerSummary>`
  - `DomainClient.updateCustomer(id: string, input: CustomerUpdateInput, signal?: AbortSignal): Promise<CustomerSummary>`
  - `DomainClient.deleteCustomer(id: string, signal?: AbortSignal): Promise<CustomerDeleted>`
  - `explainDomainError(error: Error): LaneCopy` and `type LaneCopy = { title: string; body: string }` in `lib/domain-errors.ts`
  - `useCreateCustomer(client: DomainClient): UseMutationResult<CustomerSummary, Error, CustomerCreateInput>`
  - `useUpdateCustomer(client: DomainClient, id: string): UseMutationResult<CustomerSummary, Error, CustomerUpdateInput>`
  - `useDeleteCustomer(client: DomainClient): UseMutationResult<CustomerDeleted, Error, string>`
  - `useCustomer(client: DomainClient, id: string, enabled?: boolean)` — one added parameter, default `true`

**The four decisions this task makes, and why:**

1. **Every mutation invalidates exactly one key: `studioQueryKeys.domain.all(client.id)`.** Its own doc comment (`queries.ts:51`) already says it is the root that "drops counters and customers", and the file header (`queries.ts:23-26`) says the roots exist so "a mutation can drop every variant of a resource at once". A create moves the overview's `customers` counter and every cached page of the list; a rename changes the row behind the open detail page as well as the detail itself; a delete removes a row from pages the reader may step back to. Narrower keys would leave one of those three stale, and the only cost of the root is one aggregate read the dashboard already polls every 30 s.

2. **Nothing is written through into the cache; the detail entry is invalidated.** The lane answers a write with a `CustomerSummary`, while `studioQueryKeys.domain.customer` holds a `CustomerDetail` — the summary _plus_ `metadata` and three related lists. A merge would have to invent the parts the response does not carry, and `metadata` is a field `customerUpdateSchema` lets an update change (`customer.schema.ts:71`), so the merge would show a value the write just replaced. A refetch is one cheap read and it is honest.

3. **A failed mutation surfaces as a toast, from one place.** `DomainLaneError` stays the only error channel — the client throws it, the hooks do not catch it, and `MutationCache.onError` in `app.tsx` turns it into a toast through the same `explainDomainError` the `DomainErrorPanel` uses. `app.tsx` is the right place because a failed write has nowhere on the page to live (the dialog that raised it is closing, or the row it belonged to is gone), so the handler belongs once at the cache rather than copy-pasted into three hooks; reads keep their in-page `DomainErrorPanel`, which is a different surface for a different situation.

4. **The client's blanket 403 branch has to go.** `domain-client.ts:121-127` turns _every_ 403 into `ConnectorError("forbidden", "The connector rejected this page's origin.")`. The lane's new `read_only` is a 403 too, so as written it would tell the reader their origin is blocked when the connector is merely read-only. The discriminator is the body, not the status: the connector's origin guard answers `{ error: reason }`, the lane answers `{ code, message }`. So the envelope is parsed first and the origin copy becomes the fallback for a 403 that is not a lane error.

- [ ] **Step 1: Write the failing test**

`packages/studio/ui/tests/domain-writes.test.ts`, beside the existing pure-function tests and in their style — no DOM, no renderer, one stubbed `fetch`:

```ts
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectorClient } from "../src/lib/connector";
import { ConnectorError } from "../src/lib/connector";
import { createDomainClient, DomainLaneError } from "../src/lib/domain-client";
import { explainDomainError } from "../src/lib/domain-errors";

const PAIRING = { token: "tok-abcdef0123456789", port: 4983 };

const CONNECTOR: ConnectorClient = {
	id: "4983:tok-abcd",
	baseUrl: "http://127.0.0.1:4983",
	target: "http://127.0.0.1:4983",
	handshake: () => Promise.reject(new Error("the writes never handshake")),
};

const ID = "cus_40010000-000d-4000-8000-0000000f424d";

const CUSTOMER = {
	id: ID,
	email: "ruth.tumbo37@mailbox.test",
	phoneNumber: null,
	firstName: "Ruth",
	lastName: "Tumbo",
	externalId: null,
	createdAt: "2026-09-01T09:00:00.000Z",
};

const answer = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** Stands in for the network and keeps the one request the call made. */
const stubFetch = (response: Response) => {
	const calls: [string, RequestInit][] = [];
	vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
		calls.push([url, init]);
		return Promise.resolve(response.clone());
	});
	return calls;
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("domain client writes", () => {
	it("posts a create to the customers route and parses its 201", async () => {
		// 201, not 200 — the client branches on `response.ok`, and this is the
		// case that proves it, because keying on 200 would break create alone.
		const calls = stubFetch(answer(CUSTOMER, 201));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.createCustomer({ first_name: "Ruth", email: "ruth@mailbox.test" }),
		).resolves.toMatchObject({ id: ID, firstName: "Ruth" });

		const [url, init] = calls[0];
		expect(url).toBe("http://127.0.0.1:4983/api/studio/domain/customers");
		expect(init.method).toBe("POST");
		expect(init.headers).toMatchObject({
			"x-studio-token": PAIRING.token,
			"content-type": "application/json",
		});
		expect(JSON.parse(String(init.body))).toEqual({
			first_name: "Ruth",
			email: "ruth@mailbox.test",
		});
	});

	it("sends an update as PUT to the customer's own path", async () => {
		// PUT, not PATCH: the lane mirrors the verb of the callable it delegates
		// to (`PUT /customers/:id`), so studio and the API cannot disagree.
		const calls = stubFetch(answer({ ...CUSTOMER, firstName: "Ruthie" }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(
			client.updateCustomer(ID, { first_name: "Ruthie" }),
		).resolves.toMatchObject({ firstName: "Ruthie" });

		const [url, init] = calls[0];
		expect(url).toBe(`http://127.0.0.1:4983/api/studio/domain/customers/${ID}`);
		expect(init.method).toBe("PUT");
		expect(JSON.parse(String(init.body))).toEqual({ first_name: "Ruthie" });
	});

	it("sends a delete with no body and no content type", async () => {
		const calls = stubFetch(answer({ id: ID, deleted: true }));
		const client = createDomainClient(CONNECTOR, PAIRING);

		await expect(client.deleteCustomer(ID)).resolves.toEqual({
			id: ID,
			deleted: true,
		});

		const [, init] = calls[0];
		expect(init.method).toBe("DELETE");
		expect(init.body).toBeUndefined();
		expect(init.headers).toEqual({ "x-studio-token": PAIRING.token });
	});

	it("turns a refused write into a DomainLaneError carrying the wire code", async () => {
		stubFetch(
			answer(
				{ code: "read_only", message: "this connector is read-only." },
				403,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.createCustomer({ first_name: "Ruth", email: "ruth@mailbox.test" })
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(DomainLaneError);
		expect(error).toMatchObject({ code: "read_only", status: 403 });
	});

	it("keeps a refused origin a connector error, not a lane error", async () => {
		// The origin guard answers `{ error }`, the lane answers `{ code,
		// message }`. The envelope is what tells them apart — both are 403.
		stubFetch(answer({ error: "origin not allowed" }, 403));
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.deleteCustomer(ID)
			.catch((thrown: unknown) => thrown);

		expect(error).toBeInstanceOf(ConnectorError);
		expect(error).toMatchObject({ kind: "forbidden" });
	});

	it("keeps a rejected body distinct from a read-only connector", async () => {
		stubFetch(
			answer(
				{ code: "invalid_input", message: "email: Must be valid email" },
				400,
			),
		);
		const client = createDomainClient(CONNECTOR, PAIRING);

		const error = await client
			.createCustomer({ first_name: "Ruth", email: "nope" })
			.catch((thrown: unknown) => thrown);

		expect(error).toMatchObject({ code: "invalid_input", status: 400 });
		expect(explainDomainError(error as Error).title).not.toBe(
			explainDomainError(new DomainLaneError("read_only", "read-only.", 403))
				.title,
		);
	});
});

describe("explainDomainError", () => {
	it("shows whatever actionable sentence the lane sent with invalid_input", () => {
		// Two sources, one code: the lane's own "<field>: <zod message>" when
		// the payload never reached the instance, and the API's own 4xx
		// sentence when it did — which is how a duplicate email arrives.
		expect(
			explainDomainError(
				new DomainLaneError("invalid_input", "email: Must be valid email", 400),
			).body,
		).toBe("email: Must be valid email");
		expect(
			explainDomainError(
				new DomainLaneError(
					"invalid_input",
					"Customer with this email already exists",
					400,
				),
			).body,
		).toBe("Customer with this email already exists");
	});

	it("never repeats a failed write's own message back to the reader", () => {
		// Same discipline the lane's reads already keep: the driver's sentence
		// goes to the connector's output, not to the screen.
		expect(
			explainDomainError(
				new DomainLaneError(
					"write_failed",
					'duplicate key value violates unique constraint "customer_email_idx"',
					500,
				),
			).body,
		).not.toContain("customer_email_idx");
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/domain-writes.test.ts`
Expected: FAIL — `createDomainClient` has no `createCustomer`, and `../src/lib/domain-errors` does not resolve.

- [ ] **Step 3: Move the lane's copy into `lib/domain-errors.ts` and name the three new codes**

Create `packages/studio/ui/src/lib/domain-errors.ts` with `LaneCopy`, both copy maps and the explainer that `routes/customers/errors.tsx:9-61` holds today, plus an entry for each new code. `LANE_COPY` is a `Record<DomainErrorCode, LaneCopy>`, so the compiler refuses to build until all six are written — that is the point of keeping it exhaustive:

```ts
import type { DomainErrorCode } from "../../../src/lanes/domain/contract";
import { ConnectorError } from "./connector";
import { DomainLaneError } from "./domain-client";

/**
 * What each failure the domain lane can name means, in a sentence the reader
 * can act on. This lives in `lib` rather than beside the customers screens
 * because two surfaces need it now: the in-page `DomainErrorPanel` for a read
 * that failed, and the shell's toast for a write that failed.
 */
export type LaneCopy = { title: string; body: string };

const LANE_COPY: Record<DomainErrorCode, LaneCopy> = {
	unknown_customer: {
		title: "No such customer",
		body: "This instance has no customer with that id. It may have been deleted, or the id may belong to another environment.",
	},
	domain_unavailable: {
		title: "The domain lane cannot read this instance",
		body: "The connector reached the app but could not read its Senly context. Check that the instance finished booting, then try again.",
	},
	invalid_query: {
		title: "That request does not make sense",
		body: "The lane rejected these parameters. Clearing the filter and starting from the first page usually fixes a hand-edited URL.",
	},
	read_only: {
		title: "This connector is read-only",
		body: "It was started with --read-only, so the lane answers reads and refuses every write. Restart it without the flag to make changes from Studio.",
	},
	// The lane's message policy decides which of these two the reader sees.
	// `invalid_input` always carries an actionable sentence — the lane's own
	// "<field>: <zod message>" when the payload never reached the instance, or
	// the API's own 4xx sentence when it did, which is how a duplicate email
	// arrives here reading "Customer with this email already exists". So this
	// body is a fallback that a well-behaved lane never shows.
	invalid_input: {
		title: "The lane rejected these values",
		body: "One of the fields is not something the API accepts.",
	},
	// `write_failed` is the opposite case: the instance was reached, the write
	// was refused, and the reason is not the reader's to fix. Its message is a
	// fixed sentence server-side, so there is nothing to render but this.
	write_failed: {
		title: "The write did not go through",
		body: "The instance refused this change and nothing was saved. The connector's own output carries the reason.",
	},
};

const CONNECTOR_COPY: Record<string, LaneCopy> = {
	unreachable: {
		title: "The connector stopped answering",
		body: "Nothing is listening where the pairing points. Restart the app with SENLY_STUDIO=1 and open the pairing link it prints.",
	},
	unauthorized: {
		title: "The pairing token is stale",
		body: "The connector rotates its token every run. Open the pairing link the current run printed.",
	},
	forbidden: {
		title: "This origin is not allowed",
		body: "The connector refused this page's origin. Open Studio from the URL the connector printed.",
	},
	protocol: {
		title: "Unexpected connector response",
		body: "The connector answered with something the domain lane does not understand. It is likely a version mismatch between the app's Senly and this Studio build.",
	},
};

export const explainDomainError = (error: Error): LaneCopy => {
	if (error instanceof DomainLaneError) {
		const copy = LANE_COPY[error.code];
		// A rejected body is the one case where the lane's own message beats
		// the generic sentence: it names the field, which is the whole of what
		// the reader has to fix. Every other code's message is either a fixed
		// sentence or detail that belongs in the connector's output.
		return error.code === "invalid_input"
			? { title: copy.title, body: error.message }
			: copy;
	}
	if (error instanceof ConnectorError) {
		return (
			CONNECTOR_COPY[error.kind] ?? {
				title: "The connector failed",
				body: error.message,
			}
		);
	}
	return { title: "Something went wrong", body: error.message };
};
```

Then cut `routes/customers/errors.tsx:9-61` and replace the removed imports with the one that is left. The file's head becomes:

```tsx
import { Button } from "@senly/ui/button";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
```

and `DomainErrorPanel`'s first line becomes `const copy = explainDomainError(error);`. Nothing else in that component changes.

- [ ] **Step 4: Give the client its writes**

In `packages/studio/ui/src/lib/domain-client.ts`, first correct the class doc — lines 32-33 currently read "Reads only. Domain writes belong to the SDK's callables, never to a lane that would bypass validation, events, webhooks and the ledger." That sentence is still true about the _mechanism_ and false about this file:

```ts
 * Reads go straight to the lane. Writes go to the lane's write routes, which
 * do not touch the adapter either: they call the SDK's own callables, so
 * validation, events, webhook fan-out and ledger writes all fire exactly as
 * they do for an API request.
```

Extend the type (after line 55):

```ts
	createCustomer(
		input: CustomerCreateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	updateCustomer(
		id: string,
		input: CustomerUpdateInput,
		signal?: AbortSignal,
	): Promise<CustomerSummary>;
	deleteCustomer(
		id: string,
		signal?: AbortSignal,
	): Promise<CustomerDeleted>;
```

Move the origin-refusal branch into `laneError` and delete lines 121-127:

```ts
const laneError = async (response: Response, path: string): Promise<never> => {
	let body: unknown = null;
	try {
		body = await response.json();
	} catch {
		// A non-JSON error body is a protocol failure, handled below.
	}
	const parsed = domainErrorSchema.safeParse(body);
	if (parsed.success) {
		throw new DomainLaneError(
			parsed.data.code,
			parsed.data.message,
			response.status,
		);
	}
	// The connector's origin guard answers `{ error }` and the lane answers
	// `{ code, message }` — and both can be a 403, because a read-only lane
	// refuses a write with one. The envelope decides, not the status.
	if (response.status === 403) {
		throw new ConnectorError(
			"forbidden",
			"The connector rejected this page's origin.",
			403,
		);
	}
	throw new ConnectorError(
		"protocol",
		`Connector returned ${response.status} for ${path}.`,
		response.status,
	);
};
```

Teach `request` a method and a body — one optional argument, so every read call site stays as it is:

```ts
	/** A write's verb and payload. Absent for the reads, which stay GETs. */
	type Write = { method: "POST" | "PUT" | "DELETE"; body?: unknown };

	const request = async <T>(
		path: string,
		schema: z.ZodType<T>,
		signal: AbortSignal | undefined,
		write?: Write,
	): Promise<T> => {
		const headers: Record<string, string> = {
			"x-studio-token": pairing.token,
		};
		// Only a request that carries one: a DELETE with a content-type header
		// and no body is a request the connector has to guess about.
		if (write?.body !== undefined) headers["content-type"] = "application/json";

		let response: Response;
		try {
			response = await fetch(`${client.baseUrl}${path}`, {
				method: write?.method ?? "GET",
				headers,
				body:
					write?.body === undefined ? undefined : JSON.stringify(write.body),
				signal,
			});
		} catch (error) {
			…unchanged…
		}
		…unchanged, minus the 403 branch…
	};
```

And the three calls, beside the reads in the returned object:

```ts
		createCustomer: (input, signal) =>
			request(`${DOMAIN_LANE_BASE}/customers`, customerSummarySchema, signal, {
				method: "POST",
				body: input,
			}),
		updateCustomer: (id, input, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerSummarySchema,
				signal,
				{ method: "PUT", body: input },
			),
		deleteCustomer: (id, signal) =>
			request(
				`${DOMAIN_LANE_BASE}/customers/${encodeURIComponent(id)}`,
				customerDeletedSchema,
				signal,
				{ method: "DELETE" },
			),
```

with `customerSummarySchema` and `customerDeletedSchema` added to the value import at lines 3-10, and `CustomerCreateInput`, `CustomerDeleted`, `CustomerSummary`, `CustomerUpdateInput` to the type import at lines 11-17.

- [ ] **Step 5: Run the tests to verify they pass**

Run: same command as Step 2. Expected: 8 passed.

- [ ] **Step 6: Add the mutation hooks**

Appended to `packages/studio/ui/src/lib/queries.ts`, with `useMutation`, `useQueryClient` and the `UseMutationResult` type added to the imports at lines 1-2:

```ts
/**
 * Every write drops the whole lane root rather than a leaf key.
 *
 * A created customer moves the overview's counter and belongs on the first
 * page of the list; a renamed one changes the row behind whichever page the
 * reader came from as well as their own detail entry; a deleted one leaves a
 * hole in pages the reader can step back to. The root drops all of it in one
 * call, which is what its doc comment above promises, and the only cost is an
 * aggregate read the dashboard already polls for.
 *
 * Nothing is written through into the cache. A write answers with a
 * `CustomerSummary`, while the detail entry holds a `CustomerDetail` — the
 * summary plus `metadata` and three related lists. Merging one into the other
 * would have to invent the parts the response does not carry, and `metadata`
 * is a field an update can change, so the merge would show a stale value.
 *
 * Failures are not handled here: the client throws `DomainLaneError`, and
 * `app.tsx`'s `MutationCache` turns it into the one toast every write shares.
 */
export const useCreateCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerSummary, Error, CustomerCreateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: CustomerCreateInput) => client.createCustomer(input),
		// Returning the promise keeps `isPending` true until the list is fresh,
		// so the dialog closes onto a page that already has the new row.
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

export const useUpdateCustomer = (
	client: DomainClient,
	id: string,
): UseMutationResult<CustomerSummary, Error, CustomerUpdateInput> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (input: CustomerUpdateInput) =>
			client.updateCustomer(id, input),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};

/**
 * The deleted customer's own entry is inside the root this invalidates, so
 * the page that is showing it would refetch an id the lane now answers
 * `unknown_customer` for. That is why {@link useCustomer} takes `enabled`:
 * the detail page switches its read off the moment the delete succeeds, and a
 * disabled query is marked stale by an invalidation without being refetched.
 */
export const useDeleteCustomer = (
	client: DomainClient,
): UseMutationResult<CustomerDeleted, Error, string> => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => client.deleteCustomer(id),
		onSuccess: () =>
			queryClient.invalidateQueries({
				queryKey: studioQueryKeys.domain.all(client.id),
			}),
	});
};
```

and `useCustomer` (lines 184-193) gains the parameter:

```ts
export const useCustomer = (
	client: DomainClient,
	id: string,
	/** Off once the page has deleted this customer — see `useDeleteCustomer`. */
	enabled = true,
): UseQueryResult<CustomerDetail, Error> =>
	useQuery({
		queryKey: studioQueryKeys.domain.customer(client.id, id),
		queryFn: ({ signal }) => client.fetchCustomer(id, signal),
		enabled,
		staleTime: 5_000,
		retry: retryTransportOnly,
	});
```

These three hooks have no unit test: they are React hooks, and `ui/tests` has no renderer. Their behaviour — the new row appearing without a reload, the detail refreshing after an edit — is what Task 8 checks in the browser.

- [ ] **Step 7: One failure surface, declared once**

`packages/studio/ui/src/app.tsx`, lines 1-19:

```tsx
import { toast } from "@senly/ui/toast";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import {
	MutationCache,
	QueryClient,
	QueryClientProvider,
} from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { useMemo } from "react";

import { explainDomainError } from "./lib/domain-errors";
import { createStudioRouter } from "./router";
import { ActionRegistryProvider } from "./shell/action-registry";
import { SessionProvider } from "./shell/session";

const queryClient = new QueryClient({
	// A failed write has nowhere on the page to live — the dialog that raised
	// it is closing, and the row it belonged to may be gone — so its one
	// surface is a toast, declared here rather than copied into every hook.
	// Reads keep their in-page `DomainErrorPanel`, which is a different
	// situation: a read that failed still owns the screen. The toast manager
	// is a module singleton, so this reaches the `<Toaster />` the shell
	// already mounts.
	mutationCache: new MutationCache({
		onError: (error) => {
			const copy = explainDomainError(error);
			toast({ title: copy.title, description: copy.body });
		},
	}),
	defaultOptions: {
		queries: {
			staleTime: 5_000,
			refetchOnWindowFocus: true,
			retry: 1,
		},
		// A retried write is a second customer.
		mutations: { retry: false },
	},
});
```

- [ ] **Step 8: Run the studio tests and commit**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests`
Expected: every existing suite plus the 8 new cases pass.

```bash
git add packages/studio/ui/src/lib/domain-client.ts packages/studio/ui/src/lib/domain-errors.ts packages/studio/ui/src/lib/queries.ts packages/studio/ui/src/app.tsx packages/studio/ui/src/routes/customers/errors.tsx packages/studio/ui/tests/domain-writes.test.ts
git commit -m "feat(studio): call the domain lane's writes from the ui client"
```

---

### Task 7: Create, edit and delete a customer from the screens

**Files:**

- Create: `packages/studio/ui/src/routes/customers/write-form.ts` — the pure half: form values, validation, the patch, the confirmation
- Create: `packages/studio/ui/src/routes/customers/write.tsx` — the three dialogs and the domain-operation marker
- Modify: `packages/studio/ui/src/routes/customers/list.tsx` — imports 1-33, toolbar 169-209
- Modify: `packages/studio/ui/src/routes/customers/detail.tsx` — imports 1-33, page body 270-273, header 348-378
- Modify: `packages/studio/ui/src/routes/customers/domain.css` — appended after line 697
- Test: `packages/studio/ui/tests/customer-write-form.test.ts`

**Interfaces:**

- Consumes: `useCreateCustomer`, `useUpdateCustomer`, `useDeleteCustomer`, `useCustomer(client, id, enabled)` (Task 6); `useDomainClient()` (`routes/customers/client.ts:10`); `useConnection(): { client, handshake }` (`shell/connection.tsx:16`) for `handshake.readOnly`; `customerName` (`routes/customers/format.ts`); `initialCustomersSearch` (`routes/customers/search.ts`); `customerCreateInputSchema`, `customerUpdateInputSchema`, `CustomerSummary` from the lane contract.
- Produces, from `write-form.ts`:
  - `type CustomerFormValues = { first_name: string; last_name: string; email: string; phone_number: string; external_id: string }`
  - `EMPTY_CUSTOMER_FORM: CustomerFormValues`
  - `customerFormValues(customer: CustomerSummary): CustomerFormValues`
  - `type CustomerFormErrors = Partial<Record<keyof CustomerFormValues, string>>`
  - `validateCustomerCreate(values: CustomerFormValues): { state: "invalid"; errors: CustomerFormErrors } | { state: "ready"; input: CustomerCreateInput }`
  - `customerUpdatePatch(customer: CustomerSummary, values: CustomerFormValues): { state: "unchanged" } | { state: "invalid"; errors: CustomerFormErrors } | { state: "ready"; input: CustomerUpdateInput }`
  - `deleteConfirmationTarget(customer: CustomerSummary): string`
  - `confirmationMatches(typed: string, target: string): boolean`
- Produces, from `write.tsx`: `CustomerCreateDialog`, `CustomerEditDialog`, `CustomerDeleteDialog`, `DomainOperation`.

**The badge (spec ~line 882), honestly:**

No such badge exists today. What exists is the settings popover's `<Badge variant="secondary">read-only</Badge>` (`shell/root-layout.tsx:373-377`), the detail page's "Open in database" cross-lane link (`detail.tsx:364-377`), the sidebar's api/database nav grouping (`shell/nav.ts`) and error copy that names a lane in prose. None of them marks an _action_.

The smallest honest version is a line in the header of every write dialog — a `Badge variant="outline"` reading **Domain operation** followed by one sentence naming the callable: _"Runs `senly.customers.create()` — the same call your API serves, so validation, events, webhooks and ledger writes all fire. This is not a raw database write."_ It goes in the dialog and not on the button that opens it, because the reader needs to know what a write _does_ at the moment they confirm it; a badge glued to a toolbar button is decoration. It does not compete with the `read-only` badge: that one is a connector-wide state tucked in settings, this one names the mechanism of one action at the point of use.

The contrast it draws is currently one-sided and the plan should say so rather than pretend otherwise: the database lane ships **no** write affordance at all — its executor wraps every statement in a read-only transaction (`lanes/database/executor.ts:131`) — so there is no raw-write button to sit beside. The badge's job today is to tell the reader that this button is not one, which is exactly the confusion "Open in database" invites.

**Read-only:** the three affordances render `disabled` when `handshake.readOnly`, never hidden — a missing button reads as a missing feature — with the reason in the accessible name so the disabled control still explains itself.

**Scope:** the form edits the five scalar fields the list and detail already show. `metadata` is a `jsonb` blob the detail page renders read-only in `MetadataBlock`, and a JSON editor is its own screen; the form does not send `metadata`, so an update never touches it. `default_payment_method` is in `customerUpdateInputSchema` but has no box here — the patch never sets it, and `fieldErrors` drops issues on paths the form has no box for rather than pinning them to the wrong field. The Phone box inherits the SDK's `PhoneNumberSchema` (`/^\+254\d{9}$/`) exactly as written: the form does not soften a rule the callable enforces, so a number the box accepts is a number the API accepts.

- [ ] **Step 1: Write the failing test**

`packages/studio/ui/tests/customer-write-form.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import type { CustomerSummary } from "../../src/lanes/domain/contract";
import {
	confirmationMatches,
	customerFormValues,
	customerUpdatePatch,
	deleteConfirmationTarget,
	EMPTY_CUSTOMER_FORM,
	validateCustomerCreate,
} from "../src/routes/customers/write-form";

const EMAIL = "ruth.tumbo37@mailbox.test";

const CUSTOMER: CustomerSummary = {
	id: "cus_40010000-000d-4000-8000-0000000f424d",
	email: EMAIL,
	phoneNumber: "+254715343819",
	firstName: "Ruth",
	lastName: "Tumbo",
	externalId: "crm-4417",
	createdAt: "2026-09-01T09:00:00.000Z",
};

describe("validateCustomerCreate", () => {
	it("names the fields the api requires instead of sending a blank customer", () => {
		const verdict = validateCustomerCreate(EMPTY_CUSTOMER_FORM);
		expect(verdict.state).toBe("invalid");
		expect(verdict).toMatchObject({
			errors: { first_name: expect.any(String), email: expect.any(String) },
		});
	});

	it("trims, and omits the optional fields the reader left empty", () => {
		expect(
			validateCustomerCreate({
				...EMPTY_CUSTOMER_FORM,
				first_name: "  Ruth ",
				email: " ruth@mailbox.test ",
			}),
		).toEqual({
			state: "ready",
			input: { first_name: "Ruth", email: "ruth@mailbox.test" },
		});
	});

	it("rejects a malformed email here rather than letting the callable do it", () => {
		// The form's idea of valid IS the SDK's: the schema it parses against
		// is derived from `customerCreateSchema`, so a value the form accepts
		// is a value the callable accepts.
		expect(
			validateCustomerCreate({
				...EMPTY_CUSTOMER_FORM,
				first_name: "Ruth",
				email: "ruth@",
			}),
		).toMatchObject({
			state: "invalid",
			errors: { email: expect.any(String) },
		});
	});
});

describe("customerUpdatePatch", () => {
	it("has nothing to send when nothing was touched", () => {
		expect(customerUpdatePatch(CUSTOMER, customerFormValues(CUSTOMER))).toEqual(
			{
				state: "unchanged",
			},
		);
	});

	it("sends only the fields that changed", () => {
		expect(
			customerUpdatePatch(CUSTOMER, {
				...customerFormValues(CUSTOMER),
				last_name: "Tumbo-Odhiambo",
			}),
		).toEqual({
			state: "ready",
			input: { last_name: "Tumbo-Odhiambo" },
		});
	});

	it("unsets external_id with null, the one field the api can clear", () => {
		expect(
			customerUpdatePatch(CUSTOMER, {
				...customerFormValues(CUSTOMER),
				external_id: "  ",
			}),
		).toEqual({ state: "ready", input: { external_id: null } });
	});

	it("refuses to blank a field the api cannot unset", () => {
		// `customerUpdateSchema` declares email optional, not nullable — an
		// empty string would be rejected by the callable, and dropping it
		// silently would tell the reader a clear succeeded when it never ran.
		expect(
			customerUpdatePatch(CUSTOMER, {
				...customerFormValues(CUSTOMER),
				email: "",
			}),
		).toMatchObject({
			state: "invalid",
			errors: { email: expect.any(String) },
		});
	});
});

describe("the delete confirmation", () => {
	it("asks for the email, and falls back to the id when there is none", () => {
		expect(deleteConfirmationTarget(CUSTOMER)).toBe(EMAIL);
		expect(deleteConfirmationTarget({ ...CUSTOMER, email: null })).toBe(
			CUSTOMER.id,
		);
	});

	it("accepts a trimmed, case-folded transcription and nothing near it", () => {
		expect(confirmationMatches("  Ruth.Tumbo37@Mailbox.test ", EMAIL)).toBe(
			true,
		);
		expect(confirmationMatches("ruth.tumbo3@mailbox.test", EMAIL)).toBe(false);
		expect(confirmationMatches("", EMAIL)).toBe(false);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/customer-write-form.test.ts`
Expected: FAIL — cannot resolve `../src/routes/customers/write-form`.

- [ ] **Step 3: Implement the pure half**

`packages/studio/ui/src/routes/customers/write-form.ts`:

```ts
import {
	customerCreateInputSchema,
	customerUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	CustomerCreateInput,
	CustomerSummary,
	CustomerUpdateInput,
} from "../../../../src/lanes/domain/contract";

/**
 * The whole of the customer form, and the whole of what is testable about it.
 *
 * Field names are the SDK's, not the lane's read shape: what the form builds
 * is the body a callable receives, and renaming it on the way through would
 * only give two vocabularies a chance to disagree. `metadata` is absent on
 * purpose — the detail page renders it read-only, and a JSON editor is its
 * own screen; an update from here never touches it.
 */
export type CustomerFormValues = {
	first_name: string;
	last_name: string;
	email: string;
	phone_number: string;
	external_id: string;
};

export const EMPTY_CUSTOMER_FORM: CustomerFormValues = {
	first_name: "",
	last_name: "",
	email: "",
	phone_number: "",
	external_id: "",
};

/** A customer as the form holds it: every absent value is an empty box. */
export const customerFormValues = (
	customer: CustomerSummary,
): CustomerFormValues => ({
	first_name: customer.firstName ?? "",
	last_name: customer.lastName ?? "",
	email: customer.email ?? "",
	phone_number: customer.phoneNumber ?? "",
	external_id: customer.externalId ?? "",
});

export type CustomerFormErrors = Partial<
	Record<keyof CustomerFormValues, string>
>;

export type CustomerCreateVerdict =
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerCreateInput };

export type CustomerUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: CustomerFormErrors }
	| { state: "ready"; input: CustomerUpdateInput };

const blankToUndefined = (value: string): string | undefined => {
	const text = value.trim();
	return text === "" ? undefined : text;
};

/**
 * One message per field: zod reports every issue, the form shows the first on
 * each box, because the rest are consequences of it. Issues on a path the
 * form has no box for are dropped rather than shown against the wrong field —
 * they cannot happen while the form builds the body, and a mislabelled error
 * is worse than none.
 */
const fieldErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
): CustomerFormErrors => {
	const errors: CustomerFormErrors = {};
	for (const issue of issues) {
		const field = issue.path[0];
		if (typeof field !== "string") continue;
		if (!(field in EMPTY_CUSTOMER_FORM)) continue;
		const key = field as keyof CustomerFormValues;
		errors[key] ??= issue.message;
	}
	return errors;
};

/**
 * The form validates against the lane's own create schema, which is derived
 * from the SDK's `customerCreateSchema`. That is the point: if the form kept
 * its own rules they would drift, the callable would reject what the form
 * accepted, and the reader would get a failed write for a typo the dialog
 * could have caught.
 */
export const validateCustomerCreate = (
	values: CustomerFormValues,
): CustomerCreateVerdict => {
	const parsed = customerCreateInputSchema.safeParse({
		first_name: values.first_name.trim(),
		email: values.email.trim(),
		last_name: blankToUndefined(values.last_name),
		phone_number: blankToUndefined(values.phone_number),
		external_id: blankToUndefined(values.external_id),
	});
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: fieldErrors(parsed.error.issues) };
};

/**
 * Fields the callable cannot unset: `customerUpdateSchema` declares them
 * optional, not nullable. `external_id` is the one exception, because an
 * application really does need to detach a customer from an external system.
 */
const NOT_CLEARABLE = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
] as const;

/**
 * What actually changed, in the SDK's vocabulary.
 *
 * Unchanged fields are omitted because `customerUpdateSchema` refuses a body
 * with nothing in it, and because sending everything would rewrite fields the
 * reader never touched — an update is a patch, not a replacement.
 */
export const customerUpdatePatch = (
	customer: CustomerSummary,
	values: CustomerFormValues,
): CustomerUpdateVerdict => {
	const before = customerFormValues(customer);
	const errors: CustomerFormErrors = {};
	const patch: Record<string, string | null> = {};

	for (const field of NOT_CLEARABLE) {
		const next = values[field].trim();
		if (next === before[field].trim()) continue;
		if (next === "") {
			errors[field] =
				"The API cannot clear this field. Give it a value, or leave it as it was.";
			continue;
		}
		patch[field] = next;
	}

	const externalId = values.external_id.trim();
	if (externalId !== before.external_id.trim()) {
		patch.external_id = externalId === "" ? null : externalId;
	}

	if (Object.keys(errors).length > 0) return { state: "invalid", errors };
	if (Object.keys(patch).length === 0) return { state: "unchanged" };

	const parsed = customerUpdateInputSchema.safeParse(patch);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: fieldErrors(parsed.error.issues) };
};

/**
 * What the delete dialog makes the reader type. The email is the handle a
 * person recognises; the id is the handle that always exists.
 */
export const deleteConfirmationTarget = (customer: CustomerSummary): string =>
	customer.email === null || customer.email === ""
		? customer.id
		: customer.email;

/**
 * Trimmed and case-folded on both sides: the point is a deliberate
 * transcription, not a spelling test. An email is case-insensitive anyway,
 * and the lane's own id regex is `/i`.
 */
export const confirmationMatches = (typed: string, target: string): boolean =>
	typed.trim().toLocaleLowerCase() === target.trim().toLocaleLowerCase();
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: same command as Step 2. Expected: 9 passed.

- [ ] **Step 5: Build the three dialogs**

`packages/studio/ui/src/routes/customers/write.tsx`. Every primitive here is one `@senly/ui` already ships; nothing new is added to that package:

```tsx
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/dialog";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import { toast } from "@senly/ui/toast";
import { useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type { CustomerSummary } from "../../../../src/lanes/domain/contract";
import {
	useCreateCustomer,
	useDeleteCustomer,
	useUpdateCustomer,
} from "../../lib/queries";
import { useDomainClient } from "./client";
import { customerName } from "./format";
import {
	confirmationMatches,
	customerFormValues,
	customerUpdatePatch,
	deleteConfirmationTarget,
	EMPTY_CUSTOMER_FORM,
	validateCustomerCreate,
} from "./write-form";
import type { CustomerFormErrors, CustomerFormValues } from "./write-form";

/**
 * The spec's "domain operation" marker.
 *
 * It sits in the header of every write dialog rather than on the button that
 * opens it: the reader needs to know what a write *does* at the moment they
 * confirm it, and a badge glued to a toolbar button is decoration. The
 * database lane ships no write affordance to contrast with — its executor
 * runs every statement in a read-only transaction — so the marker's job is to
 * say that this button is not a raw write, which is exactly the confusion the
 * detail page's "Open in database" link invites.
 */
export const DomainOperation = ({ call }: { call: string }): ReactElement => (
	<div className="domain-write__lane">
		<Badge variant="outline">Domain operation</Badge>
		<span className="domain-write__lane-note">
			Runs <code>{call}</code> — the same call your API serves, so validation,
			events, webhooks and ledger writes all fire. This is not a raw database
			write.
		</span>
	</div>
);

const FIELDS: [keyof CustomerFormValues, string, string][] = [
	["first_name", "First name", "text"],
	["last_name", "Last name", "text"],
	["email", "Email", "email"],
	["phone_number", "Phone", "tel"],
	["external_id", "External ID", "text"],
];

const CustomerFields = ({
	values,
	errors,
	disabled,
	onChange,
}: {
	values: CustomerFormValues;
	errors: CustomerFormErrors;
	disabled: boolean;
	onChange: (field: keyof CustomerFormValues, value: string) => void;
}): ReactElement => (
	<div className="domain-write__fields">
		{FIELDS.map(([name, label, type]) => (
			<Field key={name} name={name} invalid={errors[name] !== undefined}>
				<FieldLabel>{label}</FieldLabel>
				<FieldControl
					type={type}
					value={values[name]}
					disabled={disabled}
					autoComplete="off"
					spellCheck={false}
					onChange={(event: ChangeEvent<HTMLInputElement>) =>
						onChange(name, event.target.value)
					}
				/>
				<FieldError match={errors[name] !== undefined}>
					{errors[name]}
				</FieldError>
			</Field>
		))}
	</div>
);

/**
 * A failed write leaves the dialog open with the typed values intact — the
 * toast the mutation cache raises explains it, and closing the dialog would
 * throw away work the reader would only have to retype.
 */
export const CustomerCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateCustomer(client);
	const [values, setValues] = useState<CustomerFormValues>(EMPTY_CUSTOMER_FORM);
	const [errors, setErrors] = useState<CustomerFormErrors>({});

	const change = (field: keyof CustomerFormValues, value: string): void => {
		setValues((current) => ({ ...current, [field]: value }));
	};

	const submit = (): void => {
		const verdict = validateCustomerCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (customer) => {
				toast({
					title: "Customer created",
					description: customerName(customer),
				});
				setValues(EMPTY_CUSTOMER_FORM);
				onOpenChange(false);
			},
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>New customer</DialogTitle>
					<DialogDescription>
						Creates a customer on this instance.
					</DialogDescription>
				</DialogHeader>
				<DomainOperation call="senly.customers.create()" />
				<CustomerFields
					values={values}
					errors={errors}
					disabled={create.isPending}
					onChange={change}
				/>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</DialogClose>
					<Button size="sm" disabled={create.isPending} onClick={submit}>
						{create.isPending ? "Creating…" : "Create customer"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const CustomerEditDialog = ({
	customer,
	open,
	onOpenChange,
}: {
	customer: CustomerSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateCustomer(client, customer.id);
	const [values, setValues] = useState<CustomerFormValues>(() =>
		customerFormValues(customer),
	);
	const [errors, setErrors] = useState<CustomerFormErrors>({});

	const change = (field: keyof CustomerFormValues, value: string): void => {
		setValues((current) => ({ ...current, [field]: value }));
	};

	const submit = (): void => {
		const verdict = customerUpdatePatch(customer, values);
		// Nothing changed is not an error and not a request: closing is the
		// honest answer to a reader who opened the form and thought better of
		// it, and the callable refuses an empty body anyway.
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast({ title: "Customer updated", description: customerName(saved) });
				onOpenChange(false);
			},
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>Edit customer</DialogTitle>
					<DialogDescription>
						Only the fields you change are sent.
					</DialogDescription>
				</DialogHeader>
				<DomainOperation call="senly.customers.update()" />
				<CustomerFields
					values={values}
					errors={errors}
					disabled={update.isPending}
					onChange={change}
				/>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</DialogClose>
					<Button size="sm" disabled={update.isPending} onClick={submit}>
						{update.isPending ? "Saving…" : "Save changes"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

/**
 * Delete is the one action with no undo on this screen, so it is an
 * `AlertDialog` and it is gated on transcription: the reader types the
 * customer's email address (their id, for a customer that has no email)
 * before the button becomes pressable. Trimmed and case-folded — deliberate,
 * not fussy.
 */
export const CustomerDeleteDialog = ({
	customer,
	open,
	onOpenChange,
	onDeleted,
}: {
	customer: CustomerSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteCustomer(client);
	const [typed, setTyped] = useState("");
	const target = deleteConfirmationTarget(customer);
	const confirmed = confirmationMatches(typed, target);

	const submit = (): void => {
		remove.mutate(customer.id, {
			onSuccess: () => {
				toast({
					title: "Customer deleted",
					description: customerName(customer),
				});
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Delete this customer?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Deleting ${customerName(customer)} marks them deleted on this instance. Subscriptions and invoices they own are not removed.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<DomainOperation call="senly.customers.delete()" />
				<Field name="confirmation">
					<FieldLabel>{`Type ${target} to confirm`}</FieldLabel>
					<FieldControl
						value={typed}
						disabled={remove.isPending}
						autoComplete="off"
						spellCheck={false}
						onChange={(event: ChangeEvent<HTMLInputElement>) =>
							setTyped(event.target.value)
						}
					/>
				</Field>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={!confirmed || remove.isPending}
						onClick={submit}
					>
						{remove.isPending ? "Deleting…" : "Delete customer"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
```

- [ ] **Step 6: Put the create action in the list toolbar**

`list.tsx`: line 20's lucide import gains `UserPlus`, line 22's react import gains `useState`, and two modules join the local imports:

```tsx
import {
	ChevronLeft,
	ChevronRight,
	RefreshCw,
	Search,
	UserPlus,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";

import { useConnection } from "../../shell/connection";
import { CustomerCreateDialog } from "./write";
```

In `CustomersListPage`, beside the existing hooks:

```tsx
const { handshake } = useConnection();
const [creating, setCreating] = useState(false);
```

and in `domain-list__tools`, after the Refresh button (line 208), before the closing `</div>` at 209:

```tsx
<Button
	size="sm"
	className="domain-list__new"
	disabled={handshake.readOnly}
	// Disabled, never hidden: a missing button reads as a missing
	// feature, and the reason belongs where a screen reader finds
	// it rather than in a tooltip a keyboard never opens.
	aria-label={
		handshake.readOnly
			? "New customer — unavailable, this connector is read-only"
			: "New customer"
	}
	onClick={() => setCreating(true)}
>
	<UserPlus size={14} aria-hidden="true" />
	New customer
</Button>
```

and the dialog as the last child of `domain-list` (after the closing `)}` of the error branch, line 412):

```tsx
<CustomerCreateDialog open={creating} onOpenChange={setCreating} />
```

- [ ] **Step 7: Put edit and delete on the detail header**

`detail.tsx` imports gain `Pencil` and `Trash2` from lucide-react, `useNavigate` from the route api, `useConnection`, and the two dialogs:

```tsx
import {
	ArrowLeft,
	Check,
	Copy,
	ExternalLink,
	Pencil,
	Trash2,
} from "lucide-react";

import { useConnection } from "../../shell/connection";
import { CustomerDeleteDialog, CustomerEditDialog } from "./write";
```

Note what is _not_ imported here: `@senly/ui/field`. `detail.tsx` already declares its own page-local `Field` (a label-and-value pair in the identity block), and the form's `Field` is a Base UI wrapper with different semantics. Keeping the dialogs in `write.tsx` is what keeps those two names from meeting.

The page body (lines 270-273) gains the deleted latch that keeps the read from chasing an id the lane no longer answers for:

```tsx
const { id } = route.useParams();
const navigate = route.useNavigate();
const client = useDomainClient();
const { handshake } = useConnection();
// Once the delete lands, this page's read is switched off before the
// invalidation reaches it: a disabled query is marked stale without being
// refetched, so the reader never sees a flash of "No such customer" on
// their way back to the list.
const [deleted, setDeleted] = useState(false);
const detail = useCustomer(client, id, !deleted);
const [editing, setEditing] = useState(false);
const [removing, setRemoving] = useState(false);
```

(`useState` is already imported at line 15.)

In `domain-detail__head`, the two buttons go beside the existing "Open in database" link — replacing lines 359-376's bare `<Link>` with a grouped row so the three actions share an edge:

```tsx
<div className="domain-detail__actions">
	<Link
		to="/database/$table"
		params={{ table: "customers" }}
		search={{
			...initialTableSearch("public"),
			filter: [
				encodeFilter({
					column: "id",
					operator: "eq",
					value: physicalId(customer.id),
				}),
			],
		}}
		className="domain-detail__database"
	>
		Open in database
		<ExternalLink size={12} aria-hidden="true" />
	</Link>
	<Button
		variant="outline"
		size="sm"
		disabled={handshake.readOnly}
		aria-label={
			handshake.readOnly
				? "Edit — unavailable, this connector is read-only"
				: "Edit"
		}
		onClick={() => setEditing(true)}
	>
		<Pencil size={13} aria-hidden="true" />
		Edit
	</Button>
	<Button
		variant="destructive"
		size="sm"
		disabled={handshake.readOnly}
		aria-label={
			handshake.readOnly
				? "Delete — unavailable, this connector is read-only"
				: "Delete"
		}
		onClick={() => setRemoving(true)}
	>
		<Trash2 size={13} aria-hidden="true" />
		Delete
	</Button>
</div>
```

and the two dialogs go at the end of `domain-detail`, before its closing `</div>` (line 531):

```tsx
			<CustomerEditDialog
				customer={customer}
				open={editing}
				onOpenChange={setEditing}
			/>
			<CustomerDeleteDialog
				customer={customer}
				open={removing}
				onOpenChange={setRemoving}
				onDeleted={() => {
					setDeleted(true);
					void navigate({ to: "/customers", search: initialCustomersSearch });
				}}
			/>
```

`customer` here is `detail.data.customer`, which is `customerSummarySchema.extend({ metadata })` — assignable to the `CustomerSummary` the dialogs take.

- [ ] **Step 8: The four rules the new markup needs**

Appended to `packages/studio/ui/src/routes/customers/domain.css`, in the file's existing token-with-fallback style:

```css
/*
 * The write affordances. The detail header's actions share one row with the
 * cross-lane link so the reader sees "leave this lane" and "act in this lane"
 * as one set of choices, told apart by weight rather than position.
 */
.domain-detail__actions {
	display: flex;
	align-items: center;
	gap: 8px;
}

.domain-write {
	display: flex;
	flex-direction: column;
	gap: 14px;
	width: min(30rem, calc(100vw - 32px));
}

/*
 * The lane marker. Quiet enough to read as provenance rather than a warning:
 * the write it describes is the correct one, and a loud badge would suggest
 * otherwise.
 */
.domain-write__lane {
	display: flex;
	align-items: flex-start;
	gap: 8px;
	padding: 8px 10px;
	border: 1px solid var(--senly-color-border, #e4e4e9);
	border-radius: var(--senly-radius-sm, 6px);
	background: var(--senly-color-muted, #f6f6f8);
}

.domain-write__lane-note {
	font-size: var(--senly-text-sm, 0.75rem);
	line-height: var(--senly-leading-base, 1.125rem);
	color: var(--senly-color-muted-foreground, #5f5f6f);
}

.domain-write__fields {
	display: grid;
	grid-template-columns: repeat(2, minmax(0, 1fr));
	gap: 12px;
}

.domain-write__fields > :nth-child(5) {
	grid-column: 1 / -1;
}
```

- [ ] **Step 9: Run the studio tests and commit**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests`
Expected: every suite passes, including the 9 new form cases. The dialogs themselves are not unit-tested — `ui/tests` has no DOM harness and this task does not add one; their rendering, the disabled states and the confirmation gate are verified in the browser in Task 8.

```bash
git add packages/studio/ui/src/routes/customers/write-form.ts packages/studio/ui/src/routes/customers/write.tsx packages/studio/ui/src/routes/customers/list.tsx packages/studio/ui/src/routes/customers/detail.tsx packages/studio/ui/src/routes/customers/domain.css packages/studio/ui/tests/customer-write-form.test.ts
git commit -m "feat(studio): create, edit and delete customers from the domain lane"
```

---

### Task 8: Verification

**Files:** none. This task runs the thing.

Everything below is verified against the fixture, which boots a **real** `createSenly` instance over containerised Postgres and Redis — the only place the events, audit rows and webhook enqueues a write is supposed to produce actually exist.

- [ ] **Step 1: Boot the fixture**

```bash
cd apps/studio-fixture
bun run up     # postgres on 127.0.0.1:55432, redis on 127.0.0.1:56379
bun run seed   # applies the DDL once, inserts 40 customers and the rest
```

Expected: `seed` prints its per-table summary ending with `webhook_deliveries 50`.
If `bun run up` fails with a docker permission error, this machine's shell session predates the user's `docker` group membership — `newgrp docker < script.sh` or a fresh login shell, as `apps/studio-fixture/README.md` records.

- [ ] **Step 2: Start the connector and the UI from source**

Two terminals, from the repo root and from `packages/studio`:

```bash
bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui
```

```bash
cd packages/studio && bun run dev:ui   # vite on port 4400
```

Expected: the connector prints three lines, the third being
`Dev UI pairing:    http://localhost:4400/#token=…&port=4983`.
Open that URL. Expected: the shell pairs and the sidebar shows the fixture's app name.

- [ ] **Step 3: A created customer appears without a reload**

Open `http://localhost:4400/customers`. Press **New customer** in the toolbar.
Expected: a dialog whose header carries the **Domain operation** badge and the sentence naming `senly.customers.create()`.
Fill First name `Wanjiru`, Email `wanjiru.studio@mailbox.test`, leave the rest empty, press **Create customer**.
Expected, all without touching the browser's reload: the dialog closes, a toast reads _Customer created_, the new row is at the top of the list (the lane sorts newest first), and the count beside the "Customers" heading has gone from 40 to 41.

- [ ] **Step 4: The form's validation is the API's**

Press **New customer** again, type First name `X` and Email `wanjiru@`, press **Create customer**.
Expected: no request leaves the browser (network tab stays empty for `/api/studio/domain/customers`), and the Email field shows the SDK's own message under it.

- [ ] **Step 5: An edit shows on the detail page**

Click the new row. On the detail header press **Edit**, change Last name to `Kariuki`, press **Save changes**.
Expected: the dialog closes, a toast reads _Customer updated_, and the page heading changes to `Wanjiru Kariuki` on its own. Press the browser's back button to the list: the row's Name cell reads the new name too — that is the `domain.all` invalidation covering the list as well as the detail.

- [ ] **Step 6: A refused write says why, and keeps the reader's work**

Copy any _other_ customer's email out of the list's Email column. Press **New customer**, type First name `Duplicate` and that email, press **Create customer**.
The lane maps the route's 409 `CUSTOMER_ALREADY_EXISTS` to `invalid_input`, forwarding the API's own sentence — a duplicate is something the reader can fix, so it is not a `write_failed`.
Expected: the dialog stays open with both fields still filled, and a toast reads _The lane rejected these values_ / _Customer with this email already exists_. **No** driver text, no `CUSTOMER_ALREADY_EXISTS` token and no status number appear on screen; the network tab shows the request came back **400**, not 500.
Then force the other half of the policy: stop the fixture's postgres container (`cd apps/studio-fixture && bun run down`) and try any create.
Expected: a toast reads _The write did not go through_ with the fixed sentence and nothing else — the driver's message is in the connector's terminal, where the lane's error discipline puts it. Bring the container back with `bun run up` before Step 7.

- [ ] **Step 7: A delete removes the row**

Open the customer created in Step 3, press **Delete**.
Expected: an AlertDialog carrying the same **Domain operation** marker, with the delete button disabled until the confirmation box holds the customer's email. Type a near-miss first — expected: the button stays disabled. Type the email exactly, press **Delete customer**.
Expected: a toast reads _Customer deleted_, the browser lands on `/customers`, the row is gone, the count is back to 40, and at no point does "No such customer" flash on the detail page.

- [ ] **Step 8: The writes are in the events and the audit log**

This is the property the whole design rests on: a Studio write is a normal API write, so it leaves the same trail. Open `http://localhost:4400/database/events`, sort by `created_at` descending.
Expected: three rows the seed did not write — `customer.created`, `customer.updated`, `customer.deleted` — each with the new customer's uuid in `object_id` and the customer in `data`.
Then open `http://localhost:4400/database/audit_logs`, same sort.
Expected: three rows, `CREATE` / `UPDATE` / `DELETE`, on that same `object_id`, each attributed to the Studio actor. **[UNCONFIRMED — which column carries it.]** `audit_logs.actor_type` is a Postgres enum `audit_actor('PROVIDER','SYSTEM','API')`, so `studio:dev` is not representable there without a migration; the free-form `actor_id varchar(255)` is the no-migration channel. Read the actor column the actor-attribution task actually wired and check _that_ one — the observable being verified is that a Studio write is distinguishable from an API write in the audit trail, not the spelling of the value.
Also note `webhook_deliveries`: rows may be enqueued for the fixture's four endpoints and will stay pending because Studio mode starts no workers. That is expected. Nothing in this phase claims a delivery, only that the callable ran.

- [ ] **Step 9: `--read-only` disables the three affordances, visibly**

Stop the connector and restart it read-only, then reload the paired UI:

```bash
bunx senly-studio ./apps/studio-fixture/src/senly.ts --dev-ui --read-only
```

Expected: the settings popover shows the existing `read-only` badge; the list toolbar still shows **New customer** and the detail header still shows **Edit** and **Delete**, all three greyed and unpressable rather than absent, each announcing the reason in its accessible name (check one with the browser's accessibility inspector).
Then prove the server half is not merely a disabled button: with the connector still read-only, send the write straight past the UI —

```bash
curl -s -o /dev/stderr -w '%{http_code}\n' \
  -X POST http://127.0.0.1:4983/api/studio/domain/customers \
  -H "x-studio-token: <the token from the pairing line>" \
  -H 'content-type: application/json' \
  -d '{"first_name":"Bypass","email":"bypass@mailbox.test"}'
```

Expected: `403` with body `{"code":"read_only","message":…}`.

- [ ] **Step 10: The project-wide gates**

```bash
bun run lint
bun run check-types
bun run build
cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests
```

Expected: all clean, all suites pass.

- [ ] **Step 11: Update the spec's As-built**

`docs/superpowers/specs/2026-09-08-senly-studio-design.md` still says, at ~line 249, that "the route table is GET-only and the connector answers `invalid_query` to anything else". That is what this phase changed. Correct that block to name the three write routes, the four-code error vocabulary the lane now speaks, and the `--read-only` refusal — and add one line recording that the **schemaHash drift guard** (~line 150) is still unimplemented: `schemaHash` appears nowhere in `packages/studio`, this plan does not add it, and it remains open.
