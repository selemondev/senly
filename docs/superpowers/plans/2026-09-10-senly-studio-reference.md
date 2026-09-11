# Senly Studio — API Reference Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Studio API Reference: Senly generates its own OpenAPI 3.1 document from the live endpoint tree, the connector serves that document for the version the running instance pins, and a Fumadocs SPA renders it at `/reference/` — a docs.stripe.com-grade reference that can never drift from the code being debugged.

**Architecture:** Three seams. (1) `@senly/core/openapi` — `buildOpenApiDocument({ ctx, version?, serverUrl? })` + `listApiVersions()`, a pure function over `getRouterEndpoints()` and the version registry, replacing better-call's `generator()` (which emits only GET/POST, collides same-path methods, ships an empty `components.schemas`, tags everything `Default`, and leaves rou3 `:id` in paths). (2) `packages/studio/src/lanes/reference/` — the connector generates in process (it already holds the booted instance) and serves `/api/studio/reference/versions` + `/api/studio/reference/schema?version=` behind the existing token + origin guard, plus `packages/studio/reference/dist` as unguarded static assets at `/reference/`. (3) `packages/studio/reference` — a standalone Fumadocs + Tailwind v4 SPA, quarantined from `@senly/ui` so Tailwind never enters the Studio shell.

**Tech Stack:** TypeScript, Bun, zod 4 (`import * as z from "zod"`), `zod/v4/core` JSON-Schema conversion, node:http (connector), vitest, React 19 + Vite 6 + Fumadocs 16 + Tailwind v4 (reference SPA only), oxlint/oxfmt.

**Spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (section C "API Reference", section D "Technical architecture" + "Package architecture", section E "Security model").

**Status (2026-09-10):** Tasks 1-4 and Task 8 have landed — the generator, the metadata back-fill, the connector lane with its static hosting, and the Fumadocs SPA are shipped, and the reference serves 139 operations against the fixture instance. Three items remain, all deferred on purpose: **Task 5** (per-endpoint version gating — blocked until a second API version is registered), **Task 6** (operation search — the tag sidebar covers navigation today, and the reference package has no test harness yet), and **Task 7** (the hosted docs publish path — the emitter's dependency direction on the connector's instance resolution is undecided, and one registered API version has nothing to publish that `/reference/` does not already serve). Inside the landed work, Task 2 Step 4 is the one loose end: the completeness contract is proven but is not yet a test.

## Global Constraints

- **Atomic commits per file**: every changed file is committed alone (`git add <path> && git commit -m "<type>(<scope>): …" -- <path>`), per the repo's standing rule. A task's "Commit" step expands to one commit per file it touched.
- Commit messages follow Conventional Commits (`feat(senly): …`, `feat(studio): …`, `docs(studio): …`).
- Code style: tabs (oxfmt, width 80), `verbatimModuleSyntax`, `import * as z from "zod"`, no `as` without a `// SAFETY:` invariant comment, no `delete`, `Record` over `Map` for static string-keyed tables.
- **Dependency quarantine**: Fumadocs, Tailwind, Radix and shiki exist only in `packages/studio/reference/package.json`. `packages/studio/ui` stays on `@senly/ui` with no Tailwind; `packages/studio` (connector) gains no runtime dependency at all.
- **The generator is pure**: no module-level mutable state. Two consecutive calls with the same context must deep-equal — that property is what makes caching in the lane safe.
- **No dangling `$ref`s, ever**: a document whose `$ref` does not resolve renders as a silently empty schema. `assertNoDanglingRefs` runs inside `buildOpenApiDocument`, not as an optional check.
- The reference SPA is served from `packages/studio/reference/dist`; the connector resolves that path from `import.meta.url`, never the cwd (it runs in the user's project directory).
- Live verification runs against the fixture app: `cd apps/studio-fixture && bun run up && bun run seed`, then `bun packages/studio/src/cli.ts apps/studio-fixture/src/senly.ts --no-open --dev-ui`. Docker on this machine needs `newgrp docker < script`.
- `@senly/core` must be built (`bun run --cwd packages/senly build:js`) before the studio suite or the connector runs: `@senly/core/openapi` resolves through `dev-source` for tsc but through `dist/` at runtime.
- Tests run via the root vitest config; studio tests live in `packages/studio/tests/` and import `../src/...` relatively.

---

### Task 1: Senly's own OpenAPI 3.1 generator

**Status:** shipped (slice `OpenApiGen`, plus the review's generator fixes). `packages/senly/src/api/openapi/generate.ts` + `packages/senly/tests/api/openapi/generate.test.ts`, exported as `@senly/core/openapi`; the document it emits is 86 paths / 139 operations / 51 component schemas / 24 tags, with 56 of the 139 operations carrying a request body (synthesized from `options.body` when none was declared by hand).

**Files:**

- Create: `packages/senly/src/api/openapi/generate.ts`
- Modify: `packages/senly/package.json` (`./openapi` export, `dev-source` first)
- Test: `packages/senly/tests/api/openapi/generate.test.ts`

**Interfaces:**

- Consumes: `getRouterEndpoints(ctx)`, `API_VERSIONS` / `LATEST_VERSION` / `isValidVersion` from `../../utils/version`, `getSchema` / `getSchemaNameForComponent` from `../../utils/schemas`.
- Produces:
  - `buildOpenApiDocument<Options>({ ctx, version?, serverUrl? }): Promise<OpenApiDocument>`
  - `listApiVersions(): { versions: string[]; current: string }`
  - `toOpenApiPathTemplate(path)`, `assertNoDanglingRefs(document)`, `type OpenApiDocument`, `type OpenApiTag`

- [x] **Step 1: Record why better-call's generator is unusable**

Read `node_modules/better-call/dist/openapi.mjs` before writing anything, and put the findings in the module docblock — every rule below is a fix for one defect:

1. module-level `paths` accumulator shared across calls (two calls diverge),
2. only `GET`/`POST` emitted — every `PUT`/`PATCH`/`DELETE` endpoint (~29 of Senly's) silently disappears,
3. `paths[path] = …` overwrite, so two methods on one path collide,
4. `components.schemas` always empty while operations still emit `$ref`s,
5. every operation tagged `Default`,
6. `info.title` hardcoded,
7. rou3 `:id` left verbatim in the path key.

- [x] **Step 2: Write the failing tests `packages/senly/tests/api/openapi/generate.test.ts`**

Boot a context the way the existing api tests do and assert the seven properties directly, one test each:

```ts
it("documents every method, not just get and post", async () => {
	const document = await buildOpenApiDocument({ ctx });
	const methods = Object.values(document.paths).flatMap((item) =>
		Object.keys(item),
	);
	expect(methods).toContain("delete");
	expect(methods).toContain("post");
});

it("keeps both methods that share one path", async () => {
	const item = document.paths["/customers/{id}"];
	expect(Object.keys(item).sort()).toEqual(["delete", "get", "post"]);
});

it("emits no dangling refs", () => {
	expect(() => assertNoDanglingRefs(document)).not.toThrow();
	expect(Object.keys(document.components.schemas).length).toBeGreaterThan(0);
});

it("is a pure function of its inputs", async () => {
	const first = await buildOpenApiDocument({ ctx });
	const second = await buildOpenApiDocument({ ctx });
	expect(second).toEqual(first);
});
```

Plus: `toOpenApiPathTemplate(":id")` → `{id}` with `pathParams: ["id"]`, `**:rest` → `{rest}`, bare `**`/`*` → `{path}`/`{wildcard}` with numeric suffixes when repeated; a wildcard-method endpoint expanding to five operations; `metadata.SERVER_ONLY` endpoints absent; an unknown `version` rejected.

- [x] **Step 3: Run the tests to verify they fail**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/openapi/generate.test.ts`
Expected: FAIL — the module does not exist.

- [x] **Step 4: Implement the generator**

In order, each piece independently testable:

1. `toOpenApiPathTemplate` — rou3 → OpenAPI template + the parameter names it found.
2. `readEndpoint` — one flat-map entry → `{ path, methods, openapi }` or `null`. Endpoints are **callable objects**, so the guard must accept functions.
3. Operation assembly — `operationId` (declared, else slugified `method + template`), `tags` (declared, else the humanized first path segment through a `TAG_DISPLAY_NAMES` override table), `parameters` (declared merged with path params, path params always `required: true`), request body, responses.
4. `buildComponentSchemas` — collect `$ref`s from `paths`, resolve each name through the version registry, convert Zod → JSON Schema (request-shaped schema names through zod's `input` view), hoist schema-local `$defs` into components with rename-aware `$ref` rewriting, and repeat over newly discovered refs until the closure is closed.
5. `assertNoDanglingRefs` — walk the finished document, throw a `SenlyError` naming every unresolved ref.
6. `resolveServerUrl` — explicit `serverUrl` → `ctx.baseURL` → `options.baseURL + options.basePath` → `/`.
7. `listApiVersions` — registry keys sorted, `current: LATEST_VERSION`.

Emit methods in a fixed `METHOD_ORDER` so the document is byte-stable across runs.

- [x] **Step 5: Export `@senly/core/openapi`**

Add the subpath to `packages/senly/package.json` with `dev-source` first (types from `./src/api/openapi/generate.ts`, runtime from `./dist/api/openapi/generate.js`), matching the existing subpath exports exactly.

- [x] **Step 6: Run the suite and a real-document smoke**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api/openapi`
Then build and generate against the fixture instance, and print `openapi`, path count, tag count, component count, and the number of operations per method — a document with zero `delete` operations means rule 2 regressed.

- [x] **Step 7: Commit (one commit per file)**

---

### Task 2: Route metadata back-fill (tags + summaries)

**Status:** shipped (slices `RouteMeta`, `RouteMetaPay`, `RouteMetaBilling`, `RouteMetaPlatform`). All 142 endpoints carry exactly one tag and a summary; 57 media-type examples landed on the six high-traffic resources, which needed one widening of `packages/senly/src/api/utils/openapi.ts`. Step 4's permanent test is the one piece still open — see the note under it.

**Files:**

- Modify: `packages/senly/src/api/routes/**/*.ts` (metadata only)
- Modify: `packages/senly/src/api/utils/openapi.ts` (only if the metadata type needs widening)

**Interfaces:**

- Consumes: nothing — this task only annotates.
- Produces: every documented endpoint carries exactly one `tags: ["<Resource Display Name>"]` and a `summary` inside `metadata.openapi`.

- [x] **Step 1: Fix the resource display names before editing**

One tag per endpoint, matching the route's directory: `Customers`, `Products`, `Prices`, `Price Tiers`, `Discounts`, `Payment Intents`, `Payment Methods`, `Refunds`, `Pay`, `Providers`, `Subscriptions`, `Subscription Items`, `Subscription Seats`, `Invoices`, `Invoice Items`, `Checkout Sessions`, `Usage Records`, `Meters`, `Events`, `Webhooks`, `Webhook Deliveries`, `Logs`, `Agents`, `Benefits`, `License Keys`. A second tag on one endpoint splits it across two sidebar sections — never do it.

- [x] **Step 2: Add a short imperative summary to every endpoint that lacks one**

3-6 words, imperative: `"Create a payment intent"`, `"List invoices"`, `"Cancel a subscription"`. Existing long `description` values stay untouched; an endpoint that already has a tag or summary is left alone (the work is split across four agents and must be idempotent).

- [x] **Step 3: Change nothing else**

Metadata-only: no handler, validation, route path or response shape edits. If a declared `responses` entry disagrees with what the handler actually returns, **report it, do not fix it** — a response-shape change is an API change and belongs in its own task.

- [ ] **Step 4: Prove the annotation is complete** — proven by probe; the permanent test is still missing

Generate the document (Task 1) and assert, in a throwaway script over the real modules, that no operation carries the derived fallback tag and no operation is missing `summary`:

```ts
const missing = Object.entries(document.paths).flatMap(([path, item]) =>
	Object.entries(item).flatMap(([method, op]) =>
		op.summary === undefined || op.tags?.length !== 1
			? [`${method.toUpperCase()} ${path}`]
			: [],
	),
);
```

Expected: `[]`. Keep this as a **test** in `packages/senly/tests/api/openapi/metadata.test.ts` — it is a real contract (the reference sidebar is generated from it) and a new undocumented route should fail the suite.

**Landed as:** the throwaway probe reported `139 operations / 0 untagged / 0 multi-tag / 0 missing summary`, and static counts over `packages/senly/src/api/routes` show 142 `tags: ["` and 142 `summary: "` against 142 `createPaymentEndpoint(` calls. The permanent test was **not** added: `metadata.test.ts` does not exist, and `generate.test.ts` only pins "every operation carries at least one tag and the top-level `tags[]` mirrors the tags in use" — it would pass with a summary-less or double-tagged operation. Carry that assertion into a test before this step can be ticked.

- [x] **Step 5: Run the api suites and commit per file**

Run: `cd packages/senly && bunx vitest run --config ../../vitest.config.ts tests/api`

---

### Task 3: Connector reference lane + static hosting

**Status:** shipped (slice `RefLane`). `src/lanes/reference/{contract,errors,index}.ts` + `src/server/static.ts`, wired through `src/server/{connector,launch}.ts`, covered by `tests/reference-lane.test.ts` (6) and `tests/reference-routes.test.ts` (12).

**Files:**

- Create: `packages/studio/src/lanes/reference/contract.ts`, `errors.ts`, `index.ts`
- Create: `packages/studio/src/server/static.ts`
- Modify: `packages/studio/src/server/connector.ts`, `packages/studio/src/server/launch.ts`
- Test: `packages/studio/tests/reference-lane.test.ts`, `packages/studio/tests/reference-routes.test.ts`

**Interfaces:**

- Consumes: `buildOpenApiDocument`, `listApiVersions` (Task 1); the existing `ctx.guard.authorize` + allowed-origin echo used by the database lane.
- Produces:
  - `REFERENCE_LANE_BASE = "/api/studio/reference"`, `REFERENCE_APP_BASE = "/reference"`, `ApiVersionList`
  - `createReferenceLane({ ctxPromise, options, generator? }): ReferenceLane` with `versions()`, `schema(version?)`, `refresh()`
  - `createReferenceAssets({ root? }): { root, serve(pathname) }`
  - `ReferenceErrorCode`: `invalid_version` 400, `method_not_allowed` 405, `no_reference` 501, `generation_failed` 500

- [x] **Step 1: Write the contract module first**

Node/browser-free (the SPA imports it too): the route constants, the version-param name, `ApiVersionList`, and a re-export of `OpenApiDocument` from `@senly/core/openapi` — the document type stays owned by the generator.

- [x] **Step 2: Write the failing lane tests**

`tests/reference-lane.test.ts`: pinned-version selection (and an unregistered pin being ignored), one generation per version with a concurrent pair sharing the document, regeneration after `refresh()`, a failed generation **not** cached and only its first line surfacing, `invalid_version` decided without touching the generator, `no_reference` for a rejected context. The lane takes an optional `generator` (`{ build, versions }`) as the DI seam — the repo's oxlint bans module mocking, and the real registry has one version.

- [x] **Step 3: Implement the lane**

`versions()` returns `listApiVersions()` with `current` overridden by the instance's pinned version when that version is registered — the reference must open on what the instance actually serves. `schema(version?)` validates against the registry first (the generator throws an undiscriminable `SenlyError`), then generates once per version and caches per connector run; a `refresh()` landing mid-generation must clear only the entry the failing call created. Fold a rejected `ctxPromise` into a value at construction so an app that cannot boot leaves no unhandled rejection and answers `no_reference` on the schema route alone.

- [x] **Step 4: Write the failing route + asset tests**

`tests/reference-routes.test.ts`, over real HTTP on a free port: 401 without a token, 403 from a foreign origin, `{ versions, current }` with the origin echoed, 400 `invalid_version`, 501 `no_reference` (context never booted, and no lane at all), 405 on POST; then bundle hosting — unauthenticated html + js with the right cache headers, 308 from `/reference`, SPA fallback for an extensionless path vs 404 for a missing `.js`, 403 for `%2e%2e%2f`, `..%2f` and `//etc/passwd`, and the missing-build 503 naming the build command.

- [x] **Step 5: Implement `static.ts` and wire both into the connector**

Resolve the default root from `import.meta.url`. Content type per extension; `assets/*` immutable, `index.html` `no-store` (a rebuilt bundle must never point at deleted chunks). Check the build per request so a bundle built while the connector runs is picked up. The lane routes go through the same guard the database lane uses; the **static assets stay outside it** — a browser loading html/js cannot attach `x-studio-token`, and the bundle carries no instance data. Put that reasoning in a comment next to the route.

- [x] **Step 6: Run the studio suites**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/reference-lane.test.ts tests/reference-routes.test.ts tests/connector.test.ts tests/launch.test.ts`
Expected: PASS, with the database and handshake routes unchanged.

- [x] **Step 7: Commit per file**

---

### Task 4: The Fumadocs reference SPA

**Status:** shipped (slice `RefApp`). `packages/studio/reference` (`@senly/studio-reference`) builds to `dist/` and is served by the connector at `/reference/`; verified in Chromium at 1440x900 against the live fixture connector with zero 4xx/5xx in the network log.

**Files:**

- Create: `packages/studio/reference/{package.json,tsconfig.json,vite.config.ts,index.html}`
- Create: `packages/studio/reference/src/{main.tsx,app.tsx,openapi.ts,styles.css}`
- Create: `packages/studio/reference/src/lib/{pairing.ts,connector.ts,operations.ts,routing.ts,use-async.ts}`
- Create: `packages/studio/reference/src/components/{sidebar.tsx,version-select.tsx,state-screen.tsx,failure-screen.tsx}`

**Interfaces:**

- Consumes: `GET /api/studio/reference/versions`, `GET /api/studio/reference/schema?version=`, with `x-studio-token` from the pairing hash.
- Produces: a static bundle at `packages/studio/reference/dist`, served by Task 3.

- [x] **Step 1: Scaffold the app with its own dependency set**

This is the **only** slice allowed to install dependencies: `fumadocs-core`, `fumadocs-openapi`, `fumadocs-ui`, `shiki`, `react`, `react-dom`, `zod`; dev: `vite`, `@vitejs/plugin-react`, `tailwindcss` + `@tailwindcss/vite`, `typescript`. Scripts: `dev:reference`, `build:reference`, `lint`, `check-types`. Set `base: "/reference/"` in the Vite config so the connector-mounted bundle resolves its assets.

- [x] **Step 2: Pairing capture before first render**

Read `#token=…&port=…` from the hash, store it in `sessionStorage`, and strip the credentials with `history.replaceState` — the same hygiene the Studio shell uses. Keep non-credential params (`op`, `version`) in the hash: one link then carries both pairing and a deep link.

- [x] **Step 3: Two-stage load**

Stage one resolves `{ versions, current }` so `version` is a plain string everywhere below; stage two fetches the document for the selected version. Every failure mode gets a screen, not a blank page: no pairing, 401/403 (token expired — the connector rotates per run), `no_reference` (the instance's context never booted), `invalid_version`, generation failure, connector unreachable.

- [x] **Step 4: Build the reference model and render operations**

`buildReferenceModel(document)` groups operations by tag in document order and yields stable ids; the sidebar renders those groups with the operation count; `OpenAPIPage` from `fumadocs-openapi` renders the selected operation (parameters, schemas, playground, code samples). Deep links live in the hash (`#op=CreateCustomer&version=2026-08-27`) so a cold load from any static host works with no history-fallback rule.

- [x] **Step 5: Version picker**

Lists the registry's versions, marks the connected one `(current)`, and writes `version` into both the hash and the schema request. With one registered version the control still renders — it is how a developer confirms which version they are reading.

- [x] **Step 6: Build and verify in a real browser**

Run: `bun run --cwd packages/studio/reference build:reference`, boot the fixture connector, and open `http://127.0.0.1:<port>/reference/#token=…&port=<port>` in a real browser. Required evidence: the sidebar shows the operation count, an operation page renders with playground and code samples, the version select shows `2026-08-27 (current)`, a deep link cold-loads to the same operation, **zero failed requests and zero 4xx/5xx** in the page's network log.

- [x] **Step 7: Commit per file (`bun.lock` with the manifest)**

---

### Task 5: Per-endpoint version gating

**Status:** **deferred, not started** — **do not start until a second API version is registered** in `packages/senly/src/utils/version.ts`. With one version every gate is a no-op that cannot be tested, and the annotation's shape should be decided against a real deprecation. As of 2026-09-10 the registry still derives exactly one version (`2026-08-27`) from `SCHEMA_VERSION_REGISTRY`, so `sinceVersion`/`removedInVersion` exist nowhere in `api/utils/openapi.ts` or the generator. The neighbouring hazard the reviewer found (finding 6 — a version selector offering versions the generator refuses to build) is already closed: `listApiVersions()` filters deprecated versions and derives `current` from what survives, and `resolveComponent` guards its `getSchema` call so a missing schema surfaces through `assertNoDanglingRefs` instead of a `generation_failed` 500.

**Files:**

- Modify: `packages/senly/src/api/utils/openapi.ts` (metadata type: `sinceVersion?`, `removedInVersion?`)
- Modify: `packages/senly/src/api/openapi/generate.ts` (filter + annotate)
- Modify: `packages/studio/reference/src/lib/operations.ts` (badges)
- Test: `packages/senly/tests/api/openapi/version-gating.test.ts`

**Interfaces:**

- Produces: `buildOpenApiDocument({ ctx, version })` omits operations whose `sinceVersion > version` or whose `removedInVersion <= version`, and marks the survivors (`deprecated: true` plus an `x-senly-removed-in` extension when a removal is announced but not yet effective).

- [ ] **Step 1: Write the failing test against two real registered versions**

Annotate one endpoint `sinceVersion` = the newer version and one `removedInVersion` = the newer version, then assert: the older document contains the second and not the first, the newer document contains the first and not the second, and both still pass `assertNoDanglingRefs` (a gated-out operation must not strand a component).

- [ ] **Step 2: Implement the filter in the operation-assembly step**

Compare with the registry's ordering, not string comparison on dates — the registry is the source of truth for what "before" means. Filter **before** component collection so an operation removed from a version cannot pull its request schema into that version's components.

- [ ] **Step 3: Surface it in the SPA**

A removed-in badge on the operation row and a `Deprecated` chip in the sidebar group; a version switch that drops the selected operation navigates to the group instead of rendering an empty page.

- [ ] **Step 4: Run both suites; commit per file**

---

### Task 6: Search over operations

**Status:** **deferred, not started.** `packages/studio/reference/src/lib/` has `connector.ts`, `operations.ts`, `pairing.ts`, `routing.ts` and `use-async.ts` and no `search.ts`; `fumadocs-ui`'s own search is deliberately disabled (there is no index for a runtime-fetched document). Navigation today is the tag sidebar, which carries all 139 operations, so search is an ergonomics win rather than a gap — and `packages/studio/reference` still has no test directory, which this task's Step 1 has to create (and confirm the root vitest config picks up).

**Files:**

- Create: `packages/studio/reference/src/lib/search.ts`
- Create: `packages/studio/reference/src/components/search-dialog.tsx`
- Modify: `packages/studio/reference/src/app.tsx` (mount the dialog, `⌘K` binding)

**Interfaces:**

- Consumes: the reference model from Task 4.
- Produces: `buildSearchIndex(model): SearchIndex` and `searchOperations(index, query): SearchHit[]` — ranked over method + path + `operationId` + `summary` + tag, with path-prefix matches ranked above summary matches.

- [ ] **Step 1: Write the failing unit tests `packages/studio/reference/tests/search.test.ts`**

Against a small hand-written document: `"create customer"` ranks `POST /customers` first; `"/customers/{id}"` ranks the exact path first; `"del sub"` finds `DELETE /subscriptions/{id}` (token prefix matching, not substring); an empty query returns nothing; a query matching nothing returns `[]`, not the whole index.

- [ ] **Step 2: Implement the index in-memory**

The document is already in the client, so the index is derived from it — **no search service, no server round-trip**. Build it once per document with `useMemo`; ranking is a scored token match, kept in one pure function so the tests above are the whole contract.

- [ ] **Step 3: Wire the dialog**

`⌘K` / `Ctrl+K` opens, typing filters, `↑`/`↓` move, `↵` navigates to the operation's hash route, `Esc` closes. Match the Studio shell's palette semantics so the two surfaces feel like one product. Group hits by tag, show the method as a colored chip.

- [ ] **Step 4: Verify in a real browser**

Boot the fixture connector, open the reference, press `⌘K`, type three queries from Step 1 and confirm the ranking, keyboard navigation and that `↵` lands on the operation page. Screenshot the palette on both themes.

- [ ] **Step 5: Commit per file**

---

### Task 7: Hosted docs publish path

**Status:** **deferred, not started.** `packages/senly/src/api/openapi/cli.ts`, the `openapi:emit` script and `.github/workflows/docs.yml` do not exist; the only shipped publish path is the shell UI's (`.github/workflows/deploy-studio-ui.yml` + `packages/studio/wrangler.jsonc`), which deploys the dashboard, not the docs. Held back deliberately: the emitter belongs in `@senly/core` but wants the connector's instance resolution (`packages/studio/src/server/instance.ts`), so the dependency direction — extract the contract or duplicate it — is an open decision, and a public docs site with one registered API version has nothing to say that `/reference/` does not.

**Files:**

- Create: `packages/senly/src/api/openapi/cli.ts` (spec emitter)
- Modify: `packages/senly/package.json` (`openapi:emit` script)
- Create: `.github/workflows/docs.yml`
- Test: `packages/senly/tests/api/openapi/cli.test.ts`

**Interfaces:**

- Produces: `bun run --cwd packages/senly openapi:emit --instance <file> --out <dir>` writing `<dir>/<version>.json` per registered version plus an `index.json` listing them — the same documents the connector serves, so the hosted docs and Studio can never disagree.

- [ ] **Step 1: Write the failing CLI test**

Emit against the fixture instance into a temp dir and assert: one file per registered version, each parses as OpenAPI 3.1, each passes `assertNoDanglingRefs`, `index.json` lists exactly those versions, and a second run is byte-identical (the generator's purity, proven at the artifact level — a docs diff must mean an API change).

- [ ] **Step 2: Implement the emitter over `buildOpenApiDocument`**

Resolve the instance with the same shape-matching resolution the connector uses (`packages/studio/src/server/instance.ts` is the reference implementation; reuse its contract, do not fork its behavior). `serverUrl` comes from a flag so published docs point at the public API base, not `127.0.0.1`.

- [ ] **Step 3: Publish workflow**

On a tagged release: build `@senly/core`, emit the specs, build the reference SPA with `base: "/"` and the emitted specs baked in as the fallback source (no connector on the public site), and deploy. The SPA must read from either source through one interface — `fetchDocument()` — so the connector build and the hosted build differ by configuration only, never by a second renderer.

- [ ] **Step 4: Dry-run the workflow locally, then commit per file**

---

### Task 8: Full verification

**Status:** done for the range that shipped, and re-run at every landing. The two ordering requirements are now _encoded_ rather than remembered (Steps 1-2), and the gate was green at the 2026-09-10 landing: `lint` 0, `oxfmt --check` clean, `typecheck`/`check-types` 9/9, `build` 13/13, **1613 tests across 221 files, three consecutive green runs, zero skips** (Docker available). The closeout batch re-runs it once its fixes land.

**Files:**

- Modify: whatever the gate turns up (fixes only)

**Interfaces:**

- Consumes: every prior task.
- Produces: a green repo and a reference that works from a cold clone.

- [x] **Step 1: Cold-clone ordering**

`bun install`, then `bun run --cwd packages/senly build:js` **before** the studio suite or the connector — `@senly/core/openapi` resolves through `dist/` at runtime. Confirm the workspace build and CI job order encode that dependency; a fresh checkout that skips it fails with a module-not-found on the reference route only, which is exactly the failure nobody attributes correctly.

**Encoded by:** `turbo.json`'s `test` task (`dependsOn: ["^build"]`) and `.github/workflows/ci.yml`, which runs `bun run build` before `bun run test`. The root `test` script stays a single `vitest run` across every package — routing it through turbo would fragment the suite — so the guarantee for a local cold run comes from `turbo run test`. Proven by moving `packages/senly/dist` aside: `turbo run test --filter=@senly/studio` rebuilt `dist/api/openapi/generate.js` before the test task started.

- [x] **Step 2: Confirm the reference bundle is built before it is packed**

`packages/studio` must not ship without `reference/dist`, and the connector's 503 (naming `bun run --cwd packages/studio/reference build:reference`) is the only acceptable behavior when it is missing locally.

**Encoded by:** `@senly/studio#build` in `turbo.json`, which `dependsOn` `@senly/studio-reference#build` — `src/server/static.ts` resolves the bundle relative to its own module, so a `@senly/studio` built without `reference/dist` is incomplete. The missing-build 503 names `bun run --cwd packages/studio/reference build:reference` and is covered by `tests/reference-routes.test.ts`.

- [x] **Step 3: Run the full gate**

```bash
bun run lint
bun run check-types
bun run test
```

- [x] **Step 4: End-to-end smoke against the fixture**

```bash
cd apps/studio-fixture && bun run up && bun run seed && cd ../..
bun packages/studio/src/cli.ts apps/studio-fixture/src/senly.ts --no-open --dev-ui
```

Then, with the printed token:

- `GET /api/studio/reference/versions` → 401 with no token, 403 from a foreign origin, `{"versions":["2026-08-27"],"current":"2026-08-27"}` with it.
- `GET /api/studio/reference/schema?version=1999-01-01` → 400 `invalid_version`.
- `GET /api/studio/reference/schema` → 200; assert `openapi === "3.1.0"`, a non-empty `components.schemas`, at least one `delete` operation, and every operation carrying exactly one tag and a summary.
- `GET /reference/` → 200 html; a hashed asset → 200 `immutable`; an extensionless deep link → 200 html; a missing asset → 404; `/reference` → 308; `%2e%2e%2f…` → 403.
- Real browser: sidebar (`nav h2` = 24 tag groups, `nav a` = 139 operations), operation page with playground and code samples, version select showing `2026-08-27 (current)`, deep link cold load — zero failed requests and zero 4xx/5xx in the network log. `⌘K` search is **not** part of this check yet; it lands with Task 6.

- [x] **Step 5: Update the spec's as-built section if anything landed differently**

`docs/superpowers/specs/2026-09-08-senly-studio-design.md` section C ("API Reference") is the record. A deviation that survives the gate belongs there in the same commit that lands it.

---

## Self-Review notes

- Tasks 1-4 shipped; their steps are ticked against code, and the places where the implementation chose differently are recorded rather than rewritten — the reference lane's optional `generator` DI seam (the repo's oxlint bans module mocking), `packages/senly/tests/**` as the test location the package's own `test` script picks up, the reference app owning its own scripts and the two root `package.json` edits it needed, and Task 2 Step 4's permanent completeness test still being absent.
- Task 5 is deliberately blocked, not merely last. Shipping an untestable no-op gate now would fix the annotation's shape before a real deprecation exists to shape it.
- Search (Task 6) is client-side by construction: the document is already in the browser, so a search service would add a moving part with no capability.
- The publish path (Task 7) reuses the connector's generator rather than a docs-specific one — that is the whole reason Senly owns the generator instead of consuming better-call's.
- Not in this plan: try-it requests executing against the connector's own instance (the playground composes requests today; routing them through the token guard is a security decision that needs its own review), and MDX prose pages alongside the generated reference (no writer, no content — YAGNI until there is).
