# Senly Studio — Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the `@senly/studio` local connector: `senly-studio` discovers the project config, boots the Senly SDK in studio mode without workers, and serves a token-authed local API + environment-banner shell page.

**Architecture:** A single new package `packages/studio` whose CLI boots `createSenly()` in-process with `SENLY_STUDIO=1` (context-only: no BullMQ workers/schedulers) and serves a Bun HTTP connector on `127.0.0.1:<port 4983-4993>` guarded by a per-run pairing token + origin allowlist, exposing the version handshake and a static shell page. The hosted UI at `studio.senly.app` arrives in a later phase; Phase 1 serves the bundled shell at the connector's own localhost URL.

**Tech Stack:** TypeScript, Bun (`Bun.serve`, `node:crypto`, `node:net`), vitest, oxlint/oxfmt, the repo's zod-free plain-validation conventions.

**Spec:** `docs/superpowers/specs/2026-09-08-senly-studio-design.md` (sections D "Technical architecture", E "Security model", F "MVP and phases" Phase 1 row).

## Global Constraints

- **Atomic commits per file**: every changed file is committed alone (`git add <path> && git commit -m "<type>(studio|std-env|senly): …" -- <path>`), per the repo's standing rule. A task's "Commit" step expands to one commit per file it touched.
- Commit messages follow Conventional Commits (`feat(studio): …`, `fix(senly): …`).
- Lint gates: `oxlint` with the anti-slop plugin at error level — code must avoid `as` assertions (or prefix a `// SAFETY:` invariant comment), `typeof` narrowing (use predicates/`instanceof`), `.filter().map()` chains (use `flatMap`), `unknown` parameters, and `object` parameters.
- Formatting: `oxfmt` (tabs, width 80) — run `bunx oxfmt <file>` after writing each file.
- The connector binds `127.0.0.1` by default; `--host` prints a warning.
- Protocol version string: `"1.0"`. Default API version when config omits it: `"2026-08-27"` (matches `SenlyOptions.version` default in `packages/senly/src/types/init.ts`).
- Port range: 4983–4993 inclusive.
- Studio package depends only on `@senly/core` (workspace) — no new runtime deps.
- Tests run via the root vitest config (`bun run test`); studio tests live in `packages/studio/tests/` and import `../src/...` relatively.
- Do not start any UI build pipeline in Phase 1 — the shell page is a single static HTML string.

---

### Task 1: Studio-mode boot skips workers and schedulers

**Files:**

- Modify: `packages/std-env/src/env.ts` (add `isStudioRun()`)
- Modify: `packages/std-env/src/index.ts` (re-export)
- Modify: `packages/senly/src/context/init.ts:147-180` (gate `createWorkers` + `registerScheduledJobs`)
- Test: `packages/std-env/tests/env.test.ts` (extend)
- Test: `packages/senly/tests/context/init-studio-mode.test.ts` (new)

**Interfaces:**

- Consumes: none.
- Produces: `isStudioRun(): boolean` exported from `@senly/std-env` — true iff `process.env.SENLY_STUDIO === "1"` (live read, mirroring the existing inline check at `packages/senly/src/init/base.ts:233`).

- [ ] **Step 1: Write the failing test in `packages/std-env/tests/env.test.ts`**

Append inside the existing describe block (match the file's current style):

```ts
describe("isStudioRun", () => {
	const savedStudio = process.env.SENLY_STUDIO;

	afterEach(() => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
	});

	it("is true only for the exact studio sentinel", () => {
		process.env.SENLY_STUDIO = "1";
		expect(isStudioRun()).toBe(true);

		delete process.env.SENLY_STUDIO;
		expect(isStudioRun()).toBe(false);

		process.env.SENLY_STUDIO = "true";
		expect(isStudioRun()).toBe(false);
	});
});
```

Add `isStudioRun` to the import from the module under test.

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd packages/std-env && bun vitest run --config ../../vitest.config.ts tests/env.test.ts`
Expected: FAIL — `isStudioRun` is not exported.

- [ ] **Step 3: Implement in `packages/std-env/src/env.ts`**

Next to the other `is*` helpers (near `isDevelopment`):

```ts
/** True when the process runs as a Senly Studio connector session. */
export const isStudioRun = (): boolean => process.env.SENLY_STUDIO === "1";
```

Re-export from `packages/std-env/src/index.ts` alongside the existing env re-exports.

- [ ] **Step 4: Run the std-env suite**

Run: `cd packages/std-env && bun vitest run --config ../../vitest.config.ts tests`
Expected: PASS.

- [ ] **Step 5: Write the failing boot test `packages/senly/tests/context/init-studio-mode.test.ts`**

The Senly inventory showed `init()` calls `createWorkers(...)` (`packages/senly/src/context/init.ts:149-161`) then `registerScheduledJobs(internalQueues)` (`:169`). The test boots a minimal instance with the studio flag and asserts no schedulers exist on any queue. Redis-gated, following the repo's harness conventions (`tests/support/redis-harness.ts`):

```ts
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSenly } from "@/core/init";
import { QUEUES } from "@/core/queue/constant";
import { getRedisTestUrl, skipIfNoRedis } from "@test-support/redis-harness";

const describeRedis = skipIfNoRedis() ? describe.skip : describe;

/** Minimal adapter factory SenlyOptions.database accepts; reads stay unused. */
const studioAdapterFactory = () => ({
	async create() {
		throw new Error("studio boot test never reads");
	},
	async findOne() {
		throw new Error("studio boot test never reads");
	},
	async findMany() {
		return { rows: [], total: 0 };
	},
	async update() {
		throw new Error("studio boot test never writes");
	},
	async delete() {
		throw new Error("studio boot test never deletes");
	},
	async transaction(fn: () => Promise<void>) {
		await fn();
	},
});

describeRedis("studio-mode boot", () => {
	const savedStudio = process.env.SENLY_STUDIO;
	const savedNodeEnv = process.env.NODE_ENV;

	beforeEach(() => {
		process.env.SENLY_STUDIO = "1";
		process.env.NODE_ENV = "development";
	});

	afterEach(() => {
		if (savedStudio === undefined) delete process.env.SENLY_STUDIO;
		else process.env.SENLY_STUDIO = savedStudio;
		if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
		else process.env.NODE_ENV = savedNodeEnv;
	});

	it("boots the context without registering schedulers", async () => {
		const senly = await createSenly({
			appName: "studio-boot-test",
			baseURL: "http://127.0.0.1:0",
			secret: "studio-test-secret",
			database: studioAdapterFactory,
			redis: { url: getRedisTestUrl() },
		} as never);

		const queues = await senly.$queues;
		expect(queues).toBeDefined();

		for (const queue of Object.values(queues ?? {})) {
			const schedulers = await queue.getJobSchedulers();
			expect(schedulers).toHaveLength(0);
		}
	});
});
```

Check `tests/support/redis-harness.ts` first and use its real export names — if the harness exports a different helper shape (e.g. `skipRedis`), adapt the import to it, keeping the skip-without-redis behavior.

- [ ] **Step 6: Run the test to verify it fails**

Run: `cd packages/senly && bun vitest run --config ../../vitest.config.ts tests/context/init-studio-mode.test.ts`
Expected: FAIL — schedulers registered (11 repeatable jobs exist), proving the gate is absent.

- [ ] **Step 7: Gate workers and schedulers in `packages/senly/src/context/init.ts`**

Extend the existing `@senly/std-env` import with `isStudioRun`, then wrap both blocks:

```ts
// Studio connectors observe but never operate: workers and repeatable
// schedulers belong to the host app's process (spec section D, rule 3).
if (!isStudioRun()) {
	createWorkers({ ...unchanged-arguments... });

	try {
		await registerScheduledJobs(internalQueues);
	} catch (error) { ...existing-handler... }
}
```

Keep the existing comment above `registerScheduledJobs` inside the gate. Do not change any argument.

- [ ] **Step 8: Run the senly context suites + full gate**

Run: `cd packages/senly && bun vitest run --config ../../vitest.config.ts tests/context tests/init`
Expected: PASS (live-DB suites may skip as usual).

- [ ] **Step 9: Commit (one commit per file)**

```bash
git add packages/std-env/src/env.ts && git commit -m "feat(std-env): add isStudioRun helper" -- packages/std-env/src/env.ts
git add packages/std-env/src/index.ts && git commit -m "feat(std-env): export isStudioRun" -- packages/std-env/src/index.ts
git add packages/std-env/tests/env.test.ts && git commit -m "test(std-env): cover isStudioRun sentinel" -- packages/std-env/tests/env.test.ts
git add packages/senly/src/context/init.ts && git commit -m "fix(senly): skip workers and schedulers on studio boot" -- packages/senly/src/context/init.ts
git add packages/senly/tests/context/init-studio-mode.test.ts && git commit -m "test(senly): studio boot registers no schedulers" -- packages/senly/tests/context/init-studio-mode.test.ts
```

---

### Task 2: Scaffold `@senly/studio` + config discovery

**Files:**

- Create: `packages/studio/package.json`
- Create: `packages/studio/tsconfig.json`
- Create: `packages/studio/src/server/config.ts`
- Test: `packages/studio/tests/config.test.ts`

**Interfaces:**

- Consumes: `SenlyOptions` type from `@senly/core` (type-only).
- Produces:
  - `type StudioConfigFile = { default: Partial<SenlyOptions> } | Partial<SenlyOptions>`
  - `discoverConfigFile(startDir: string, explicitPath?: string): Promise<{ path: string; kind: "ts" | "js" | "json" }>` — walks parent directories from `startDir` looking for `senly.config.ts`, then `.js`, then `.json` per directory; throws `StudioConfigError` naming every searched path when none found; `explicitPath` short-circuits (throws if missing).
  - `loadConfigFile(path: string, kind: "ts" | "js" | "json"): Promise<Partial<SenlyOptions>>` — `import(pathToFileURL(path).href)` for ts/js (take `.default ?? module`), `JSON.parse(readFileSync)` for json; validates `database` and `redis` keys are present (non-undefined), else throws `StudioConfigError` naming the missing key(s).
  - `class StudioConfigError extends Error { readonly searched?: string[] }`

- [ ] **Step 1: Create `packages/studio/package.json`**

Model on `packages/machines/package.json` conventions (bun, tabs in JSON are spaces per oxfmt JSON override — use 2-space JSON):

```json
{
	"name": "@senly/studio",
	"version": "0.0.0",
	"description": "Senly Studio local connector: boots the Senly SDK in studio mode and serves the developer dashboard API.",
	"type": "module",
	"license": "MIT",
	"bin": { "senly-studio": "./src/cli.ts" },
	"exports": {
		".": {
			"dev-source": {
				"types": "./src/server/launch.ts",
				"default": "./dist/server/launch.js"
			},
			"types": "./dist/server/launch.d.ts",
			"import": "./dist/server/launch.js",
			"default": "./dist/server/launch.js"
		},
		"./package.json": "./package.json"
	},
	"scripts": {
		"lint": "oxlint .",
		"check-types": "tsc --noEmit --emitDeclarationOnly false --project tsconfig.json",
		"test": "vitest run --config ../../vitest.config.ts tests"
	},
	"dependencies": {
		"@senly/core": "workspace:*"
	},
	"devDependencies": {
		"typescript": "7.0.2",
		"vitest": "^4.1.11"
	}
}
```

Run `bun install` at repo root to link the workspace.

- [ ] **Step 2: Create `packages/studio/tsconfig.json`**

```json
{
	"extends": "../../tsconfig.base.json",
	"include": ["./src", "./tests"],
	"compilerOptions": {
		"paths": {
			"@/studio/*": ["./src/*"]
		},
		"types": ["node", "bun"]
	}
}
```

- [ ] **Step 3: Write the failing tests `packages/studio/tests/config.test.ts`**

```ts
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	StudioConfigError,
	discoverConfigFile,
	loadConfigFile,
} from "../src/server/config";

const sandboxes: string[] = [];

const makeDir = async (): Promise<string> => {
	const dir = join(
		tmpdir(),
		`senly-studio-config-${process.pid}-${Math.random().toString(36).slice(2)}`,
	);
	await mkdir(dir, { recursive: true });
	sandboxes.push(dir);
	return dir;
};

afterEach(async () => {
	await Promise.all(
		sandboxes
			.splice(0)
			.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})),
	);
});

describe("discoverConfigFile", () => {
	it("finds senly.config.ts in the start directory", async () => {
		const dir = await makeDir();
		await writeFile(join(dir, "senly.config.ts"), "export default {};\n");
		const found = await discoverConfigFile(dir);
		expect(found.kind).toBe("ts");
		expect(found.path.endsWith("senly.config.ts")).toBe(true);
	});

	it("walks parent directories until found", async () => {
		const root = await makeDir();
		await writeFile(join(root, "senly.config.json"), "{}\n");
		const nested = join(root, "a", "b", "c");
		await mkdir(nested, { recursive: true });
		const found = await discoverConfigFile(nested);
		expect(found.path).toBe(join(root, "senly.config.json"));
	});

	it("prefers .ts over .js over .json in the same directory", async () => {
		const dir = await makeDir();
		await writeFile(join(dir, "senly.config.js"), "export default {};\n");
		await writeFile(join(dir, "senly.config.json"), "{}\n");
		const found = await discoverConfigFile(dir);
		expect(found.kind).toBe("js");
	});

	it("names every searched path when nothing is found", async () => {
		const dir = await makeDir();
		await expect(discoverConfigFile(dir)).rejects.toThrowError(
			StudioConfigError,
		);
	});

	it("uses an explicit path without searching", async () => {
		const dir = await makeDir();
		const explicit = join(dir, "custom.config.ts");
		await writeFile(explicit, "export default {};\n");
		const found = await discoverConfigFile(join(tmpdir(), "nowhere"), explicit);
		expect(found.path).toBe(explicit);
	});
});

describe("loadConfigFile", () => {
	it("loads a ts config's default export", async () => {
		const dir = await makeDir();
		const path = join(dir, "senly.config.ts");
		await writeFile(path, "export default { appName: 'custom-app' };\n");
		const config = await loadConfigFile(path, "ts");
		expect(config.appName).toBe("custom-app");
	});

	it("requires database and redis keys, naming the missing ones", async () => {
		const dir = await makeDir();
		const path = join(dir, "senly.config.json");
		await writeFile(path, JSON.stringify({ database: {} }));
		await expect(loadConfigFile(path, "json")).rejects.toThrowError(/redis/);
	});
});
```

- [ ] **Step 4: Run tests to verify they fail**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/config.test.ts`
Expected: FAIL — module `../src/server/config` does not exist.

- [ ] **Step 5: Implement `packages/studio/src/server/config.ts`**

```ts
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import type { SenlyOptions } from "@senly/core";

const CONFIG_BASENAMES = [
	"senly.config.ts",
	"senly.config.js",
	"senly.config.json",
] as const;

export class StudioConfigError extends Error {
	readonly searched: string[];
	constructor(message: string, searched: string[] = []) {
		super(message);
		this.searched = searched;
	}
}

export type StudioConfigKind = "ts" | "js" | "json";

export const discoverConfigFile = async (
	startDir: string,
	explicitPath?: string,
): Promise<{ path: string; kind: StudioConfigKind }> => {
	if (explicitPath !== undefined) {
		if (!existsSync(explicitPath)) {
			throw new StudioConfigError(`Config file not found: ${explicitPath}`);
		}
		return { path: explicitPath, kind: kindOf(explicitPath) };
	}

	const searched: string[] = [];
	let dir = startDir;
	// Walk to the filesystem root; configs are project-level files.
	for (;;) {
		for (const basename of CONFIG_BASENAMES) {
			const candidate = join(dir, basename);
			searched.push(candidate);
			if (existsSync(candidate)) {
				return { path: candidate, kind: kindOf(basename) };
			}
		}
		const parent = dirname(dir);
		if (parent === dir) break;
		dir = parent;
	}
	throw new StudioConfigError(
		`No senly.config.{ts,js,json} found. Searched:\n${searched.map((p) => `  ${p}`).join("\n")}`,
		searched,
	);
};

export const loadConfigFile = async (
	path: string,
	kind: StudioConfigKind,
): Promise<Partial<SenlyOptions>> => {
	const config =
		kind === "json"
			? (JSON.parse(readFileSync(path, "utf8")) as Partial<SenlyOptions>)
			: await importFileConfig(path);

	const missing = (["database", "redis"] as const).filter(
		(key) => config[key] === undefined,
	);
	if (missing.length > 0) {
		throw new StudioConfigError(
			`Config ${path} is missing required keys: ${missing.join(", ")}.`,
		);
	}
	return config;
};

const importFileConfig = async (
	path: string,
): Promise<Partial<SenlyOptions>> => {
	const module = await import(pathToFileURL(path).href);
	// Config files may use `export default` or bare named-less exports.
	const resolved = module.default ?? module;
	if (typeof resolved !== "object" || resolved === null) {
		throw new StudioConfigError(
			`Config ${path} must export an options object.`,
		);
	}
	return resolved as Partial<SenlyOptions>;
};

const kindOf = (path: string): StudioConfigKind => {
	const ext = parse(path).ext.slice(1);
	if (ext === "ts" || ext === "js" || ext === "json") return ext;
	throw new StudioConfigError(`Unsupported config extension: ${path}`);
};
```

- [ ] **Step 6: Run the config tests**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/config.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit (one commit per file)**

```bash
git add packages/studio/package.json && git commit -m "feat(studio): scaffold @senly/studio package" -- packages/studio/package.json
git add packages/studio/tsconfig.json && git commit -m "feat(studio): add studio tsconfig" -- packages/studio/tsconfig.json
git add packages/studio/src/server/config.ts && git commit -m "feat(studio): add config discovery and loading" -- packages/studio/src/server/config.ts
git add packages/studio/tests/config.test.ts && git commit -m "test(studio): cover config discovery" -- packages/studio/tests/config.test.ts
```

---

### Task 3: Pairing token + origin pinning

**Files:**

- Create: `packages/studio/src/server/security.ts`
- Test: `packages/studio/tests/security.test.ts`

**Interfaces:**

- Consumes: none.
- Produces:
  - `generatePairingToken(): string` — 32 random bytes, base64url.
  - `studioOriginAllowlist(port: number): string[]` — `["https://studio.senly.app", `http://127.0.0.1:${port}`, `http://localhost:${port}`]`.
  - `createStudioGuard(token: string, allowedOrigins: string[]): { authorize(request: { headers: { get(name: string): string | null }; url: string }): { ok: true } | { ok: false; status: number; reason: string } }` — checks `x-studio-token` header equals token (401 on mismatch) and `origin` header is in the allowlist when present (403 on foreign origin); same-origin/no-origin requests (curl, server-side) pass with a valid token.

- [ ] **Step 1: Write the failing tests `packages/studio/tests/security.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import {
	createStudioGuard,
	generatePairingToken,
	studioOriginAllowlist,
} from "../src/server/security";

const stubRequest = (headers: Record<string, string | null>) => ({
	headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
	url: "http://127.0.0.1:4983/api/studio/handshake",
});

describe("pairing token", () => {
	it("is 43-char base64url and unique per call", () => {
		const a = generatePairingToken();
		const b = generatePairingToken();
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(a).not.toBe(b);
	});
});

describe("studio guard", () => {
	const token = generatePairingToken();
	const guard = createStudioGuard(token, studioOriginAllowlist(4983));

	it("accepts a valid token with no origin (curl, localhost fetch)", () => {
		const result = guard.authorize(stubRequest({ "x-studio-token": token }));
		expect(result.ok).toBe(true);
	});

	it("accepts the hosted studio origin with a valid token", () => {
		const result = guard.authorize(
			stubRequest({
				"x-studio-token": token,
				origin: "https://studio.senly.app",
			}),
		);
		expect(result.ok).toBe(true);
	});

	it("rejects a wrong or missing token with 401", () => {
		expect(guard.authorize(stubRequest({ "x-studio-token": "nope" })).ok).toBe(
			false,
		);
		expect(
			guard.authorize(stubRequest({ "x-studio-token": "nope" })),
		).toMatchObject({ ok: false, status: 401 });
		expect(guard.authorize(stubRequest({})).status).toBe(401);
	});

	it("rejects a foreign origin with 403 even with a valid token", () => {
		const result = guard.authorize(
			stubRequest({
				"x-studio-token": token,
				origin: "https://evil.example",
			}),
		);
		expect(result).toMatchObject({ ok: false, status: 403 });
	});
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/security.test.ts`
Expected: FAIL — module missing.

- [ ] **Step 3: Implement `packages/studio/src/server/security.ts`**

```ts
import { randomBytes } from "node:crypto";

/** The hosted UI origin; the only non-localhost origin the connector serves. */
export const HOSTED_STUDIO_ORIGIN = "https://studio.senly.app";

export const generatePairingToken = (): string =>
	randomBytes(32).toString("base64url");

export const studioOriginAllowlist = (port: number): string[] => [
	HOSTED_STUDIO_ORIGIN,
	`http://127.0.0.1:${port}`,
	`http://localhost:${port}`,
];

export type StudioGuardResult =
	{ ok: true } | { ok: false; status: number; reason: string };

export type StudioGuardRequest = {
	headers: { get(name: string): string | null };
	url: string;
};

export const createStudioGuard = (
	token: string,
	allowedOrigins: string[],
): { authorize(request: StudioGuardRequest): StudioGuardResult } => ({
	authorize(request) {
		const presented = request.headers.get("x-studio-token");
		if (presented !== token) {
			return {
				ok: false,
				status: 401,
				reason: "missing or invalid x-studio-token",
			};
		}

		// Origin pinning closes the Drizzle hole: a token leaked into another
		// page's fetches still cannot pass the browser-enforced origin check.
		const origin = request.headers.get("origin");
		if (origin !== null && !allowedOrigins.includes(origin)) {
			return { ok: false, status: 403, reason: `origin ${origin} not allowed` };
		}
		return { ok: true };
	},
});
```

- [ ] **Step 4: Run tests**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/security.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/src/server/security.ts && git commit -m "feat(studio): add pairing token and origin pinning guard" -- packages/studio/src/server/security.ts
git add packages/studio/tests/security.test.ts && git commit -m "test(studio): cover studio guard" -- packages/studio/tests/security.test.ts
```

---

### Task 4: Port picker + browser opener

**Files:**

- Create: `packages/studio/src/server/ports.ts`
- Create: `packages/studio/src/server/opener.ts`
- Test: `packages/studio/tests/ports.test.ts`
- Test: `packages/studio/tests/opener.test.ts`

**Interfaces:**

- Consumes: none.
- Produces:
  - `PORT_RANGE_MIN = 4983`, `PORT_RANGE_MAX = 4993` (exported consts).
  - `pickFreePort(preferred?: number): Promise<number>` — if `preferred` is in range and bindable, use it; otherwise probe `4983..4993` in order with a `node:net` bind/close; throws `StudioPortError` (message lists the range) when all busy.
  - `openBrowser(url: string): Promise<void>` — platform command (`open`/`xdg-open`/`wmctrl`… resolved via `process.platform`); exported for the CLI, with `createBrowserOpener(spawn: (cmd: string, args: string[]) => Promise<unknown>)` as the injectable seam tests use.

- [ ] **Step 1: Write the failing tests**

`packages/studio/tests/ports.test.ts`:

```ts
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import {
	PORT_RANGE_MAX,
	PORT_RANGE_MIN,
	StudioPortError,
	pickFreePort,
} from "../src/server/ports";

const occupyPort = (port: number): Promise<{ close(): Promise<void> }> =>
	new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () =>
			resolve({
				close: () => new Promise<void>((done) => server.close(() => done())),
			}),
		);
	});

describe("pickFreePort", () => {
	it("returns the first free port in the range", async () => {
		const port = await pickFreePort();
		expect(port).toBeGreaterThanOrEqual(PORT_RANGE_MIN);
		expect(port).toBeLessThanOrEqual(PORT_RANGE_MAX);
	});

	it("skips an occupied port", async () => {
		const first = await pickFreePort();
		const blocker = await occupyPort(first);
		try {
			const next = await pickFreePort();
			expect(next).not.toBe(first);
		} finally {
			await blocker.close();
		}
	});

	it("throws when a preferred out-of-range port is given", async () => {
		await expect(pickFreePort(70000)).rejects.toThrowError(StudioPortError);
	});
});
```

`packages/studio/tests/opener.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createBrowserOpener } from "../src/server/opener";

describe("browser opener", () => {
	it("spawns the platform opener with the url", async () => {
		const commands: Array<{ cmd: string; args: string[] }> = [];
		const opener = createBrowserOpener(async (cmd, args) => {
			commands.push({ cmd, args });
		});
		await opener.open("http://127.0.0.1:4983/#token=abc");
		expect(commands).toHaveLength(1);
		expect(commands[0]?.args).toContain("http://127.0.0.1:4983/#token=abc");
	});
});
```

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/ports.test.ts tests/opener.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement `packages/studio/src/server/ports.ts`**

```ts
import { createServer } from "node:net";

export const PORT_RANGE_MIN = 4983;
export const PORT_RANGE_MAX = 4993;

export class StudioPortError extends Error {}

const canBind = (port: number): Promise<boolean> =>
	new Promise((resolve) => {
		const server = createServer();
		server.once("error", () => resolve(false));
		server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
	});

export const pickFreePort = async (preferred?: number): Promise<number> => {
	const candidates: number[] = [];
	if (
		preferred !== undefined &&
		preferred >= PORT_RANGE_MIN &&
		preferred <= PORT_RANGE_MAX
	) {
		candidates.push(preferred);
	} else if (preferred !== undefined) {
		throw new StudioPortError(
			`--port ${preferred} is outside the studio range ${PORT_RANGE_MIN}-${PORT_RANGE_MAX}.`,
		);
	}
	for (let port = PORT_RANGE_MIN; port <= PORT_RANGE_MAX; port++) {
		if (port !== preferred) candidates.push(port);
	}

	for (const port of candidates) {
		if (await canBind(port)) return port;
	}
	throw new StudioPortError(
		`No free port in ${PORT_RANGE_MIN}-${PORT_RANGE_MAX}; is another studio connector running?`,
	);
};
```

- [ ] **Step 4: Implement `packages/studio/src/server/opener.ts`**

```ts
import { spawn } from "node:child_process";

const platformOpener = (): string => {
	if (process.platform === "darwin") return "open";
	if (process.platform === "win32") return "cmd";
	return "xdg-open";
};

const platformArgs = (command: string, url: string): string[] =>
	command === "cmd" ? ["/c", "start", "", url] : [url];

export type BrowserOpener = { open(url: string): Promise<void> };

export const createBrowserOpener = (
	spawnCommand: (cmd: string, args: string[]) => Promise<unknown> = runSpawn,
): BrowserOpener => ({
	open: async (url) => {
		const command = platformOpener();
		await spawnCommand(command, platformArgs(command, url));
	},
});

const runSpawn = (cmd: string, args: string[]): Promise<unknown> =>
	new Promise((resolve, reject) => {
		const child = spawn(cmd, args, { stdio: "ignore", detached: true });
		child.once("error", reject);
		child.once("spawn", () => resolve(undefined));
	});

export const openBrowser = async (url: string): Promise<void> => {
	await createBrowserOpener().open(url);
};
```

- [ ] **Step 5: Run tests**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/ports.test.ts tests/opener.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/src/server/ports.ts && git commit -m "feat(studio): add studio port range picker" -- packages/studio/src/server/ports.ts
git add packages/studio/src/server/opener.ts && git commit -m "feat(studio): add cross-platform browser opener" -- packages/studio/src/server/opener.ts
git add packages/studio/tests/ports.test.ts && git commit -m "test(studio): cover port picking" -- packages/studio/tests/ports.test.ts
git add packages/studio/tests/opener.test.ts && git commit -m "test(studio): cover browser opener" -- packages/studio/tests/opener.test.ts
```

---

### Task 5: Handshake + connector server with shell page

**Files:**

- Create: `packages/studio/src/server/handshake.ts`
- Create: `packages/studio/src/server/shell.ts`
- Create: `packages/studio/src/server/connector.ts`
- Test: `packages/studio/tests/connector.test.ts`

**Interfaces:**

- Consumes: `createStudioGuard` (Task 3).
- Produces:
  - `type HandshakeInfo = { connectorVersion: string; protocolVersion: "1.0"; apiVersion: string; appName: string; environment: "development" | "test" | "production"; readOnly: boolean }`
  - `buildHandshake(input: { connectorVersion: string; apiVersion: string; appName: string; nodeEnv: string | undefined; readOnly: boolean }): HandshakeInfo` — environment derived: `nodeEnv === "production" ? "production" : nodeEnv === "test" ? "test" : "development"` (matches std-env semantics).
  - `renderShellPage(handshake: HandshakeInfo): string` — self-contained HTML with a colored environment banner (green dev / amber test / red production), app name, and the handshake JSON rendered in a `<pre>`; no external assets.
  - `startStudioConnector(options: { port: number; token: string; handshake: HandshakeInfo }): Promise<{ url: string; stop(): Promise<void> }>` — `Bun.serve` on `127.0.0.1`, routes: `GET /` (shell page — token NOT required, page is inert HTML), `GET /api/studio/handshake` (guarded, JSON), `OPTIONS *` (CORS preflight for the hosted origin: allows the two origins, methods GET/POST, headers `content-type, x-studio-token`, plus `Access-Control-Allow-Private-Network: true`), everything else 404. CORS response headers on the handshake route mirror the allowlist.

- [ ] **Step 1: Write the failing tests `packages/studio/tests/connector.test.ts`**

```ts
import { afterEach, describe, expect, it } from "vitest";
import { buildHandshake, startStudioConnector } from "../src/server/connector";
import { generatePairingToken } from "../src/server/security";

const servers: Array<() => Promise<void>> = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((stop) => stop()));
});

const bootConnector = async (
	readOnly = false,
): Promise<{ url: string; token: string }> => {
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: "0.0.0",
		apiVersion: "2026-08-27",
		appName: "connector-test",
		nodeEnv: "development",
		readOnly,
	});
	const server = await startStudioConnector({ port: 4983, token, handshake });
	servers.push(server.stop);
	return { url: server.url, token };
};

describe("studio connector", () => {
	it("serves the shell page with an environment banner", async () => {
		const { url } = await bootConnector();
		const page = await (await fetch(url)).text();
		expect(page).toContain("Senly Studio");
		expect(page).toContain("development");
	});

	it("guards the handshake endpoint with the pairing token", async () => {
		const { url, token } = await bootConnector();
		const denied = await fetch(`${url}/api/studio/handshake`);
		expect(denied.status).toBe(401);

		const granted = await fetch(`${url}/api/studio/handshake`, {
			headers: { "x-studio-token": token },
		});
		expect(granted.status).toBe(200);
		const info = (await granted.json()) as Record<string, unknown>;
		expect(info.protocolVersion).toBe("1.0");
		expect(info.apiVersion).toBe("2026-08-27");
	});

	it("answers hosted-origin preflights with private-network access", async () => {
		const { url } = await bootConnector();
		const preflight = await fetch(`${url}/api/studio/handshake`, {
			method: "OPTIONS",
			headers: {
				origin: "https://studio.senly.app",
				"access-control-request-method": "GET",
				"access-control-request-headers": "x-studio-token",
			},
		});
		expect(preflight.status).toBe(204);
		expect(preflight.headers.get("access-control-allow-origin")).toBe(
			"https://studio.senly.app",
		);
		expect(preflight.headers.get("access-control-allow-private-network")).toBe(
			"true",
		);
	});

	it("rejects foreign-origin requests with a valid token", async () => {
		const { url, token } = await bootConnector();
		const blocked = await fetch(`${url}/api/studio/handshake`, {
			headers: {
				"x-studio-token": token,
				origin: "https://evil.example",
			},
		});
		expect(blocked.status).toBe(403);
	});
});
```

Fix the awkward `currentToken` holder while implementing: change `bootConnector` to return `{ url, token }` and use `token` directly in each test instead of the holder functions — delete the holder lines. The plan shows the intent (token required per request); write the straightforward version.

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/connector.test.ts`
Expected: FAIL — modules missing.

- [ ] **Step 3: Implement `packages/studio/src/server/handshake.ts`**

```ts
export type StudioEnvironment = "development" | "test" | "production";

export type HandshakeInfo = {
	connectorVersion: string;
	protocolVersion: "1.0";
	apiVersion: string;
	appName: string;
	environment: StudioEnvironment;
	readOnly: boolean;
};

export const PROTOCOL_VERSION = "1.0" as const;

export const buildHandshake = (input: {
	connectorVersion: string;
	apiVersion: string;
	appName: string;
	nodeEnv: string | undefined;
	readOnly: boolean;
}): HandshakeInfo => ({
	connectorVersion: input.connectorVersion,
	protocolVersion: PROTOCOL_VERSION,
	apiVersion: input.apiVersion,
	appName: input.appName,
	environment:
		input.nodeEnv === "production"
			? "production"
			: input.nodeEnv === "test"
				? "test"
				: "development",
	readOnly: input.readOnly,
});
```

- [ ] **Step 4: Implement `packages/studio/src/server/shell.ts`**

```ts
import type { HandshakeInfo } from "./handshake";

const BANNER_COLORS: Record<string, string> = {
	development: "#16a34a",
	test: "#d97706",
	production: "#dc2626",
};

/** Phase-1 shell: inert page proving the connection; the React app lands in Phase 2. */
export const renderShellPage = (
	handshake: HandshakeInfo,
): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Senly Studio — ${handshake.appName}</title>
<style>
	body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #0a0a0a; color: #fafafa; }
	.banner { padding: 10px 16px; font-weight: 600; letter-spacing: 0.02em; color: #fff; }
	main { padding: 24px 16px; max-width: 720px; margin: 0 auto; }
	h1 { font-size: 20px; margin: 0 0 8px; }
	pre { background: #171717; padding: 12px; border-radius: 8px; overflow: auto; }
</style>
</head>
<body>
<div class="banner" style="background:${BANNER_COLORS[handshake.environment] ?? "#525252"}">
	${handshake.environment.toUpperCase()}${handshake.readOnly ? " · READ-ONLY" : ""}
</div>
<main>
	<h1>Senly Studio</h1>
	<p>Connected to <strong>${handshake.appName}</strong>.</p>
	<pre>${JSON.stringify(handshake, null, 2)}</pre>
</main>
</body>
</html>`;
```

- [ ] **Step 5: Implement `packages/studio/src/server/connector.ts`**

```ts
import {
	HOSTED_STUDIO_ORIGIN,
	createStudioGuard,
	studioOriginAllowlist,
} from "./security";
import { buildHandshake, type HandshakeInfo } from "./handshake";
import { renderShellPage } from "./shell";

export { buildHandshake } from "./handshake";
export type { HandshakeInfo } from "./handshake";

const CORS_HEADERS = {
	"access-control-allow-methods": "GET, POST, OPTIONS",
	"access-control-allow-headers": "content-type, x-studio-token",
	"access-control-allow-private-network": "true",
	"access-control-max-age": "86400",
} as const;

export const startStudioConnector = async (options: {
	port: number;
	token: string;
	handshake: HandshakeInfo;
}): Promise<{ url: string; stop(): Promise<void> }> => {
	const allowedOrigins = studioOriginAllowlist(options.port);
	const guard = createStudioGuard(options.token, allowedOrigins);
	const shellHtml = renderShellPage(options.handshake);

	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: options.port,
		fetch: (request) =>
			handle(request, {
				guard,
				allowedOrigins,
				shellHtml,
				handshake: options.handshake,
			}),
	});

	return {
		url: `http://127.0.0.1:${server.port}`,
		stop: () => new Promise<void>((resolve) => server.stop(true)),
	};
};

type HandleContext = {
	guard: ReturnType<typeof createStudioGuard>;
	allowedOrigins: string[];
	shellHtml: string;
	handshake: HandshakeInfo;
};

const handle = (
	request: Request,
	ctx: HandleContext,
): Response | Promise<Response> => {
	const origin = request.headers.get("origin");
	const corsOrigin =
		origin !== null && ctx.allowedOrigins.includes(origin) ? origin : null;

	if (request.method === "OPTIONS") {
		const headers: Record<string, string> = { ...CORS_HEADERS };
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		return new Response(null, { status: 204, headers });
	}

	const url = new URL(request.url);

	if (url.pathname === "/") {
		return new Response(ctx.shellHtml, {
			headers: { "content-type": "text/html; charset=utf-8" },
		});
	}

	if (url.pathname === "/api/studio/handshake") {
		const verdict = ctx.guard.authorize(request);
		if (!verdict.ok) {
			return Response.json(
				{ error: verdict.reason },
				{ status: verdict.status },
			);
		}
		const headers: Record<string, string> = {
			"content-type": "application/json",
		};
		if (corsOrigin !== null)
			headers["access-control-allow-origin"] = corsOrigin;
		return new Response(JSON.stringify(ctx.handshake), { headers });
	}

	return new Response("not found", { status: 404 });
};
```

Note: shell page intentionally served without the guard — it is static markup with no data; every data route is guarded. If `HOSTED_STUDIO_ORIGIN` import goes unused after this shape, drop it from the import list.

- [ ] **Step 6: Run tests**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/connector.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 7: Commit**

```bash
git add packages/studio/src/server/handshake.ts && git commit -m "feat(studio): add version handshake builder" -- packages/studio/src/server/handshake.ts
git add packages/studio/src/server/shell.ts && git commit -m "feat(studio): add environment-banner shell page" -- packages/studio/src/server/shell.ts
git add packages/studio/src/server/connector.ts && git commit -m "feat(studio): add token-guarded studio connector server" -- packages/studio/src/server/connector.ts
git add packages/studio/tests/connector.test.ts && git commit -m "test(studio): cover connector auth and handshake" -- packages/studio/tests/connector.test.ts
```

---

### Task 6: CLI bin + launch orchestration

**Files:**

- Create: `packages/studio/src/version.ts`
- Create: `packages/studio/src/server/launch.ts`
- Create: `packages/studio/src/cli.ts`
- Test: `packages/studio/tests/launch.test.ts`

**Interfaces:**

- Consumes: `discoverConfigFile`/`loadConfigFile` (Task 2), `generatePairingToken`/`studioOriginAllowlist` (Task 3), `pickFreePort` (Task 4), `createBrowserOpener` (Task 4), `startStudioConnector`/`buildHandshake` (Task 5), `createSenly` from `@senly/core`.
- Produces:
  - `parseStudioFlags(args: string[]): { port?: number; configPath?: string; host?: string; open: boolean; readOnly: boolean }` — supports `--port N`, `--config PATH`, `--host H`, `--no-open`, `--read-only`; throws `StudioFlagError` (message shows usage) on unknown flags or non-numeric port.
  - `launchStudio(input: { flags: ReturnType<typeof parseStudioFlags>; cwd: string; env: NodeJS.ProcessEnv; bootSenly(config: Partial<SenlyOptions>, env: NodeJS.ProcessEnv): Promise<BootedSenly>; pickPort(preferred?: number): Promise<number>; openBrowser(url: string): Promise<void> }): Promise<StudioSession>` where `BootedSenly = { options: { appName?: string; version?: string } }` and `StudioSession = { url: string; pairingUrl: string; handshake: HandshakeInfo; stop(): Promise<void> }`. `launchStudio` sets `env.SENLY_STUDIO = "1"` before booting, builds the handshake from the booted options, starts the connector, and returns the session. `pairingUrl` = `https://studio.senly.app/#token=<token>&port=<port>`.
  - `main(args: string[]): Promise<number>` in `src/cli.ts` — wires the real implementations (`createSenly` boot, `openBrowser`), prints `Senly Studio running at <url>` + the hosted pairing URL, installs SIGINT/SIGTERM handlers that stop the session and exit 0, and returns exit code 1 (after printing the error) on any failure. Host != 127.0.0.1 prints `warning: binding <host> exposes studio beyond localhost`.

- [ ] **Step 1: Write the failing tests `packages/studio/tests/launch.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import {
	launchStudio,
	parseStudioFlags,
	StudioFlagError,
} from "../src/server/launch";

describe("parseStudioFlags", () => {
	it("parses supported flags and defaults open to true", () => {
		const flags = parseStudioFlags([
			"--port",
			"4990",
			"--read-only",
			"--no-open",
		]);
		expect(flags).toEqual({
			port: 4990,
			configPath: undefined,
			host: undefined,
			open: false,
			readOnly: true,
		});
	});

	it("rejects unknown flags and non-numeric ports", () => {
		expect(() => parseStudioFlags(["--wat"])).toThrowError(StudioFlagError);
		expect(() => parseStudioFlags(["--port", "abc"])).toThrowError(
			StudioFlagError,
		);
	});
});

describe("launchStudio", () => {
	it("boots senly in studio mode and serves the handshake", async () => {
		const bootedEnv: NodeJS.ProcessEnv[] = [];
		const session = await launchStudio({
			flags: parseStudioFlags([]),
			cwd: process.cwd(),
			env: { ...process.env },
			bootSenly: async (_config, env) => {
				bootedEnv.push(env);
				return { options: { appName: "launch-test", version: "2026-08-27" } };
			},
			pickPort: async () => 4983,
			openBrowser: async () => {},
		});
		try {
			expect(bootedEnv[0]?.SENLY_STUDIO).toBe("1");
			expect(session.handshake.appName).toBe("launch-test");
			expect(session.pairingUrl).toContain("https://studio.senly.app/#token=");
			const page = await (await fetch(session.url)).text();
			expect(page).toContain("launch-test");
		} finally {
			await session.stop();
		}
	});
});
```

For the `cwd` boot test the config discovery needs a fixture: create a temp dir with `senly.config.json` (`{"database": {}, "redis": {"url": "redis://127.0.0.1:6379"}}`) and pass it as `cwd` — `launchStudio` discovers it, hands the loaded config to the injected `bootSenly`, and the fake boot records the call. Assert the fake received the config's `appName`-less database/redis keys (i.e. discovery ran).

- [ ] **Step 2: Run to verify failure**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/launch.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `packages/studio/src/version.ts`**

```ts
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const packageJson = JSON.parse(
	readFileSync(
		join(dirname(fileURLToPath(import.meta.url)), "../package.json"),
		"utf8",
	),
) as { version?: string };

export const CONNECTOR_VERSION = packageJson.version ?? "0.0.0";
```

- [ ] **Step 4: Implement `packages/studio/src/server/launch.ts`**

```ts
import type { SenlyOptions } from "@senly/core";
import { CONNECTOR_VERSION } from "../version";
import {
	startStudioConnector,
	buildHandshake,
	type HandshakeInfo,
} from "./connector";
import { discoverConfigFile, loadConfigFile } from "./config";
import { pickFreePort } from "./ports";
import { generatePairingToken } from "./security";

export class StudioFlagError extends Error {}

export type StudioFlags = {
	port?: number;
	configPath?: string;
	host?: string;
	open: boolean;
	readOnly: boolean;
};

const USAGE =
	"usage: senly-studio [--port 4983-4993] [--config <path>] [--host <host>] [--no-open] [--read-only]";

export const parseStudioFlags = (args: string[]): StudioFlags => {
	const flags: StudioFlags = { open: true, readOnly: false };
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		const next = (): string => {
			const value = args[index + 1];
			if (value === undefined)
				throw new StudioFlagError(`${arg} requires a value. ${USAGE}`);
			index++;
			return value;
		};
		if (arg === "--port") {
			const raw = next();
			const port = Number.parseInt(raw, 10);
			if (Number.isNaN(port))
				throw new StudioFlagError(
					`--port must be numeric, got '${raw}'. ${USAGE}`,
				);
			flags.port = port;
		} else if (arg === "--config") {
			flags.configPath = next();
		} else if (arg === "--host") {
			flags.host = next();
		} else if (arg === "--no-open") {
			flags.open = false;
		} else if (arg === "--read-only") {
			flags.readOnly = true;
		} else {
			throw new StudioFlagError(`unknown flag '${arg}'. ${USAGE}`);
		}
	}
	return flags;
};

export type BootedSenly = {
	options: { appName?: string; version?: string };
};

export type StudioSession = {
	url: string;
	pairingUrl: string;
	handshake: HandshakeInfo;
	stop(): Promise<void>;
};

export const launchStudio = async (input: {
	flags: StudioFlags;
	cwd: string;
	env: NodeJS.ProcessEnv;
	bootSenly(
		config: Partial<SenlyOptions>,
		env: NodeJS.ProcessEnv,
	): Promise<BootedSenly>;
	pickPort(preferred?: number): Promise<number>;
	openBrowser(url: string): Promise<void>;
}): Promise<StudioSession> => {
	const found = await discoverConfigFile(input.cwd, input.flags.configPath);
	const config = await loadConfigFile(found.path, found.kind);

	// The studio sentinel turns the boot into an observer: no workers, no
	// schedulers (Task 1's gate in @senly/core context/init.ts).
	input.env.SENLY_STUDIO = "1";
	const booted = await input.bootSenly(config, input.env);

	const port = await input.pickPort(input.flags.port);
	const token = generatePairingToken();
	const handshake = buildHandshake({
		connectorVersion: CONNECTOR_VERSION,
		apiVersion: booted.options.version ?? "2026-08-27",
		appName: booted.options.appName ?? "Senly",
		nodeEnv: input.env.NODE_ENV,
		readOnly: input.flags.readOnly,
	});

	const server = await startStudioConnector({ port, token, handshake });
	const url = server.url;
	const pairingUrl = `https://studio.senly.app/#token=${token}&port=${port}`;

	if (input.flags.open) await input.openBrowser(url);

	return {
		url,
		pairingUrl,
		handshake,
		stop: server.stop,
	};
};
```

- [ ] **Step 5: Implement `packages/studio/src/cli.ts`**

```ts
import { createSenly } from "@senly/core";
import { createBrowserOpener } from "./server/opener";
import { pickFreePort } from "./server/ports";
import {
	StudioFlagError,
	launchStudio,
	parseStudioFlags,
	type BootedSenly,
} from "./server/launch";
import type { SenlyOptions } from "@senly/core";

export const main = async (args: string[]): Promise<number> => {
	try {
		const flags = parseStudioFlags(args);
		if (
			flags.host !== undefined &&
			flags.host !== "127.0.0.1" &&
			flags.host !== "localhost"
		) {
			console.warn(
				`warning: binding ${flags.host} exposes studio beyond localhost.`,
			);
		}

		const bootSenly = async (
			config: Partial<SenlyOptions>,
			env: NodeJS.ProcessEnv,
		): Promise<BootedSenly> => {
			process.env.SENLY_STUDIO = env.SENLY_STUDIO;
			const senly = await createSenly(config as SenlyOptions & {});
			return { options: senly.options };
		};

		const session = await launchStudio({
			flags,
			cwd: process.cwd(),
			env: process.env,
			bootSenly,
			pickPort: pickFreePort,
			openBrowser: (url) => createBrowserOpener().open(url),
		});

		console.log(`Senly Studio running at ${session.url}`);
		console.log(`Hosted UI pairing: ${session.pairingUrl}`);

		await new Promise<void>((resolve) => {
			const shutdown = () => resolve();
			process.once("SIGINT", shutdown);
			process.once("SIGTERM", shutdown);
		});
		await session.stop();
		return 0;
	} catch (error) {
		// Boot/config errors exit non-zero (Drizzle's exit(0) anti-pattern).
		console.error(error instanceof Error ? error.message : String(error));
		return 1;
	}
};

// Bun executes the bin file directly; argv[2..] are the CLI args.
if (import.meta.main) {
	process.exit(await main(process.argv.slice(2)));
}
```

Check how `Payment.options` is typed on the facade (`packages/senly/src/types/payment.ts`) and read `appName`/`version` from it exactly as typed; if options is `SenlyOptions`, `senly.options.appName` and `.version` are already there.

- [ ] **Step 6: Run launch tests + manual smoke**

Run: `cd packages/studio && bun vitest run --config ../../vitest.config.ts tests/launch.test.ts`
Expected: PASS.

Smoke (needs a real config with reachable DB/Redis, else expect a clean exit-1 error message):
`cd /tmp && mkdir -p studio-smoke && cd studio-smoke && echo '{"database": {}, "redis": {"url": "redis://127.0.0.1:6379"}}' > senly.config.json && bun /home/selemondev/Work/senly/packages/studio/src/cli.ts --no-open; echo "exit: $?"`
Expected: either the running banner (Ctrl-C to stop) or exit `1` with a clear boot error — never a stack-trace-less hang.

- [ ] **Step 7: Commit**

```bash
git add packages/studio/src/version.ts && git commit -m "feat(studio): read connector version" -- packages/studio/src/version.ts
git add packages/studio/src/server/launch.ts && git commit -m "feat(studio): add studio launch orchestration" -- packages/studio/src/server/launch.ts
git add packages/studio/src/cli.ts && git commit -m "feat(studio): add senly-studio cli entry" -- packages/studio/src/cli.ts
git add packages/studio/tests/launch.test.ts && git commit -m "test(studio): cover flag parsing and launch flow" -- packages/studio/tests/launch.test.ts
```

---

### Task 7: Workspace wiring + full verification

**Files:**

- Modify: `knip.jsonc` (only if knip flags the new package's workspace deps)
- Modify: `packages/studio/package.json` (only if version/type fixes surfaced)

**Interfaces:**

- Consumes: all prior tasks.
- Produces: a green repo.

- [ ] **Step 1: Run the full gate**

```bash
bun install
bun run lint
bun run typecheck
bun run check-types
bun run test
```

Expected: all pass. If `bun run lint:dependencies` (knip) flags `@senly/core` in the studio package, add `"packages/studio": { "ignoreDependencies": [] }`-style config only as needed — the dependency is real, so the correct fix is usually letting knip see the workspace (it should resolve automatically; only touch `knip.jsonc` if it doesn't).

- [ ] **Step 2: Smoke the bin through the package**

Run: `cd /tmp/studio-smoke && bunx --bun /home/selemondev/Work/senly/packages/studio/src/cli.ts --no-open` — verify the banner and pairing URL print, then Ctrl-C.

- [ ] **Step 3: Fix any fallout, commit each file atomically, push, merge**

```bash
git push origin dev
git checkout main && git pull --ff-only origin main && git merge --no-ff dev -m "chore: merge dev studio phase 1 into main" && git push origin main && git checkout dev
```

---

## Self-Review notes (already applied)

- Spec Phase 1 coverage: config discovery ✓ (Task 2), pairing token + origin pinning ✓ (Tasks 3/5), port range ✓ (Task 4), handshake with connector/protocol/api versions ✓ (Task 5), browser open + `--no-open` ✓ (Tasks 4/6), env banner ✓ (Task 5 shell), workers/schedulers gate ✓ (Task 1). `--read-only` accepted in Phase 1 and surfaced in the handshake; enforcement lands with the domain lane (Phase 2) per spec.
- Known follow-ups deliberately out of Phase 1: hosted-UI deployment, React shell on `@senly/ui`, domain/infra lanes, SQL console, Workbench vendoring (Phases 2+ per spec).
- The studio boot test's `as never` on the options object is a deliberate test seam (adapter factory stub); mark it `// SAFETY: test-only options stub` when implementing to satisfy the warn-level assertion rule.
