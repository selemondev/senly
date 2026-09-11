# Studio Repair Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A dev-only repair path where a Studio bug report about Studio's own presentation is fixed by an agent on a scratch branch, and anything touching the API, database, schema, or money escalates to a human instead.

**Architecture:** The report dialog posts to a new connector route that exists only in development. The connector journals the report, then spawns a configured agent command as a child process on branch `studio/repair/<id>`. A file-glob boundary is checked twice — against the files the agent declares it will touch, and against the actual `git diff` afterwards. A violation, a timeout, or a dirty tree reverts and falls back to the GitHub draft Studio already opens today.

**Tech Stack:** TypeScript, zod, `node:child_process`, `node:fs/promises`, git CLI, vitest.

**Spec:** `docs/superpowers/specs/2026-09-11-studio-repair-agent-design.md`

## Global Constraints

- Phase 10. Does not start until Phase 2's writes land; it must not reshape the lanes.
- Repair is **off** unless `--repair` or `SENLY_STUDIO_REPAIR=1`. A fresh checkout never spawns an agent.
- The route 404s unless `handshake.environment === "development"` and `readOnly === false`.
- The agent command is configurable: `SENLY_STUDIO_REPAIR_CMD`, default `omp`. No vendor name appears in the runner.
- The runner never commits to the current branch, never pushes, never opens a PR.
- Budget: one attempt, default 300 s wall clock. Exceeded → kill process tree, revert, escalate.
- No test may call a model or the network. Agents are stubbed with a script on `PATH`, following `packages/senly/tests/plugins/tunnel/cloudflared.test.ts`.
- Tests run with `bunx vitest run --config ../../vitest.config.ts` from `packages/studio`.
- Commits are atomic `feat(studio):` / `test(studio):` messages; `bunx oxfmt` and `bunx oxlint src` clean before each.

---

### Task 1: The boundary

**Files:**

- Create: `packages/studio/src/repair/boundary.ts`
- Test: `packages/studio/tests/repair-boundary.test.ts`

**Interfaces:**

- Produces: `REPAIRABLE: readonly string[]`, `FORBIDDEN: readonly string[]`, `classifyPaths(paths: string[]): { repairable: true } | { repairable: false; blocked: string[] }`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";

import { classifyPaths } from "../src/repair/boundary";

describe("repair boundary", () => {
	it("admits studio's own presentation", () => {
		expect(
			classifyPaths([
				"packages/studio/ui/src/routes/customers/domain.css",
				"packages/studio/ui/src/shell/root-layout.tsx",
			]),
		).toEqual({ repairable: true });
	});

	it("refuses the sdk, the schema, the lanes and migrations", () => {
		const verdict = classifyPaths([
			"packages/studio/ui/src/styles/studio.css",
			"packages/senly/src/api/routes/invoices/index.ts",
			"packages/schema/src/engine/generators/sql.ts",
			"packages/studio/src/lanes/domain/read.ts",
			"packages/senly/migrations/0001_init.sql",
		]);
		expect(verdict).toEqual({
			repairable: false,
			blocked: [
				"packages/senly/src/api/routes/invoices/index.ts",
				"packages/schema/src/engine/generators/sql.ts",
				"packages/studio/src/lanes/domain/read.ts",
				"packages/senly/migrations/0001_init.sql",
			],
		});
	});

	it("refuses a schema file wherever it lives", () => {
		const verdict = classifyPaths([
			"packages/studio/ui/src/shell/nav.schema.ts",
		]);
		expect(verdict.repairable).toBe(false);
	});

	it("refuses an empty change set rather than calling it clean", () => {
		expect(classifyPaths([])).toEqual({ repairable: false, blocked: [] });
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/repair-boundary.test.ts`
Expected: FAIL — cannot resolve `../src/repair/boundary`.

- [ ] **Step 3: Implement**

```ts
/**
 * The whole repair policy, on one screen, so it can be audited without
 * reading the runner. Forbidden wins over repairable: a `.schema.ts` inside
 * the UI tree is still schema.
 */
export const REPAIRABLE = [
	"packages/studio/ui/src/**/*.css",
	"packages/studio/ui/src/**/*.tsx",
	"packages/studio/ui/tests/**",
] as const;

export const FORBIDDEN = [
	"packages/senly/**",
	"packages/schema/**",
	"packages/studio/src/**",
	"**/*.schema.ts",
	"**/migrations/**",
	"**/*.sql",
	"**/package.json",
	"**/bun.lock",
	".github/**",
] as const;

const matches = (path: string, pattern: string): boolean => {
	const expression = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*\//g, "(?:.*/)?")
		.replace(/\*\*/g, ".*")
		.replace(/\*/g, "[^/]*");
	return new RegExp(`^${expression}$`).test(path);
};

export type PathVerdict =
	{ repairable: true } | { repairable: false; blocked: string[] };

/**
 * A change set is repairable only if every path is allowed. One forbidden
 * file poisons the run — a fix that needs the lane is a fix for a human.
 */
export const classifyPaths = (paths: string[]): PathVerdict => {
	if (paths.length === 0) return { repairable: false, blocked: [] };
	const blocked = paths.filter(
		(path) =>
			FORBIDDEN.some((pattern) => matches(path, pattern)) ||
			!REPAIRABLE.some((pattern) => matches(path, pattern)),
	);
	return blocked.length === 0
		? { repairable: true }
		: { repairable: false, blocked };
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: same command as Step 2. Expected: 4 passed.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/src/repair/boundary.ts packages/studio/tests/repair-boundary.test.ts
git commit -m "feat(studio): declare which files a repair may touch"
```

---

### Task 2: Report intake and journal

**Files:**

- Create: `packages/studio/src/repair/report.ts`
- Test: `packages/studio/tests/repair-report.test.ts`

**Interfaces:**

- Consumes: nothing from Task 1.
- Produces: `reportSchema` (zod), `type StudioReport = { id: string; title: string; description: string; diagnostics: Record<string, string>; createdAt: string }`, `writeReport(root: string, input: unknown): Promise<StudioReport>`, `reportDir(root: string, id: string): string`

- [ ] **Step 1: Write the failing test**

```ts
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { reportDir, writeReport } from "../src/repair/report";

describe("report intake", () => {
	it("journals a report under .senly/reports and returns its id", async () => {
		const root = await mkdtemp(join(tmpdir(), "senly-report-"));
		const report = await writeReport(root, {
			title: "Rows are too tall",
			description: "Customers rows measure 44px",
			diagnostics: { page: "/customers" },
		});

		expect(report.id).toMatch(/^[0-9a-z]{8,}$/);
		const onDisk = JSON.parse(
			await readFile(join(reportDir(root, report.id), "report.json"), "utf8"),
		);
		expect(onDisk.title).toBe("Rows are too tall");
		expect(onDisk.diagnostics.page).toBe("/customers");
	});

	it("rejects a report with no title", async () => {
		const root = await mkdtemp(join(tmpdir(), "senly-report-"));
		await expect(
			writeReport(root, { title: "  ", description: "x", diagnostics: {} }),
		).rejects.toThrow(/title/i);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/repair-report.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import * as z from "zod";

export const reportSchema = z.object({
	title: z.string().trim().min(1, "a report needs a title"),
	description: z.string().default(""),
	diagnostics: z.record(z.string(), z.string()).default({}),
});

export type StudioReport = z.infer<typeof reportSchema> & {
	id: string;
	createdAt: string;
};

/** One directory per report: the request, the diff, the log, the verdict. */
export const reportDir = (root: string, id: string): string =>
	join(root, ".senly", "reports", id);

export const writeReport = async (
	root: string,
	input: unknown,
): Promise<StudioReport> => {
	const parsed = reportSchema.parse(input);
	const report: StudioReport = {
		...parsed,
		id: randomUUID().replaceAll("-", "").slice(0, 12),
		createdAt: new Date().toISOString(),
	};
	const dir = reportDir(root, report.id);
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "report.json"),
		`${JSON.stringify(report, null, 2)}\n`,
	);
	return report;
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: same command as Step 2. Expected: 2 passed.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/src/repair/report.ts packages/studio/tests/repair-report.test.ts
git commit -m "feat(studio): journal studio bug reports to disk"
```

---

### Task 3: The runner

**Files:**

- Create: `packages/studio/src/repair/run.ts`
- Test: `packages/studio/tests/repair-run.test.ts`

**Interfaces:**

- Consumes: `classifyPaths` (Task 1), `StudioReport`, `reportDir` (Task 2).
- Produces: `type RepairOutcome = { state: "fixed"; branch: string; files: string[] } | { state: "escalated"; reason: "dirty-tree" | "boundary" | "timeout" | "declined" | "error"; detail: string }`, `runRepair(options: { root: string; report: StudioReport; connectorUrl: string; command?: string; timeoutMs?: number }): Promise<RepairOutcome>`

- [ ] **Step 1: Write the failing test**

```ts
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import { runRepair } from "../src/repair/run";

const repo = async (): Promise<string> => {
	const root = await mkdtemp(join(tmpdir(), "senly-repair-"));
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: root, stdio: "ignore" });
	git("init", "-b", "main");
	git("config", "user.email", "t@t.test");
	git("config", "user.name", "t");
	await writeFile(join(root, "seed.txt"), "seed\n");
	git("add", "-A");
	git("commit", "-m", "seed");
	return root;
};

const stubAgent = async (root: string, body: string): Promise<string> => {
	const path = join(root, "agent.sh");
	await writeFile(path, `#!/bin/sh\n${body}\n`);
	await chmod(path, 0o755);
	return path;
};

const report = {
	id: "abc123",
	title: "Rows too tall",
	description: "",
	diagnostics: {},
	createdAt: new Date().toISOString(),
};

describe("repair runner", () => {
	it("reports a fix on its own branch when the agent stays inside the boundary", async () => {
		const root = await repo();
		const command = await stubAgent(
			root,
			'mkdir -p packages/studio/ui/src/styles && echo ".x{}" >> packages/studio/ui/src/styles/studio.css',
		);

		const outcome = await runRepair({
			root,
			report,
			connectorUrl: "http://127.0.0.1:4983",
			command,
		});

		expect(outcome).toEqual({
			state: "fixed",
			branch: "studio/repair/abc123",
			files: ["packages/studio/ui/src/styles/studio.css"],
		});
	});

	it("reverts and escalates when the agent crosses the boundary", async () => {
		const root = await repo();
		const command = await stubAgent(
			root,
			'mkdir -p packages/senly/src && echo "x" >> packages/senly/src/index.ts',
		);

		const outcome = await runRepair({
			root,
			report,
			connectorUrl: "http://127.0.0.1:4983",
			command,
		});

		expect(outcome.state).toBe("escalated");
		if (outcome.state === "escalated") {
			expect(outcome.reason).toBe("boundary");
			expect(outcome.detail).toContain("packages/senly/src/index.ts");
		}
		// The tree is clean again: a rejected run leaves nothing behind.
		expect(
			execFileSync("git", ["status", "--porcelain"], {
				cwd: root,
				encoding: "utf8",
			}),
		).toBe("");
	});

	it("escalates without running anything when the tree is dirty", async () => {
		const root = await repo();
		await writeFile(join(root, "seed.txt"), "edited by the developer\n");
		const command = await stubAgent(root, 'echo "should not run" > ran.txt');

		const outcome = await runRepair({
			root,
			report,
			connectorUrl: "http://127.0.0.1:4983",
			command,
		});

		expect(outcome).toMatchObject({ state: "escalated", reason: "dirty-tree" });
	});

	it("kills an agent that outlives its budget", async () => {
		const root = await repo();
		const command = await stubAgent(root, "sleep 30");

		const outcome = await runRepair({
			root,
			report,
			connectorUrl: "http://127.0.0.1:4983",
			command,
			timeoutMs: 300,
		});

		expect(outcome).toMatchObject({ state: "escalated", reason: "timeout" });
	}, 10_000);

	it("escalates when the agent changes nothing", async () => {
		const root = await repo();
		const command = await stubAgent(root, "true");

		const outcome = await runRepair({
			root,
			report,
			connectorUrl: "http://127.0.0.1:4983",
			command,
		});

		expect(outcome).toMatchObject({ state: "escalated", reason: "declined" });
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/repair-run.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
import { execFile as execFileCallback, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { classifyPaths } from "./boundary";
import { reportDir } from "./report";
import type { StudioReport } from "./report";

const execFile = promisify(execFileCallback);

export type RepairOutcome =
	| { state: "fixed"; branch: string; files: string[] }
	| {
			state: "escalated";
			reason: "dirty-tree" | "boundary" | "timeout" | "declined" | "error";
			detail: string;
	  };

const git = async (root: string, args: string[]): Promise<string> => {
	const { stdout } = await execFile("git", args, { cwd: root });
	return stdout;
};

const changedFiles = async (root: string): Promise<string[]> => {
	const stdout = await git(root, [
		"status",
		"--porcelain",
		"--untracked-files=all",
	]);
	return stdout
		.split("\n")
		.filter((line) => line.trim().length > 0)
		.map((line) => line.slice(3).trim());
};

/**
 * Everything the agent is told. It gets the report and the boundary; it does
 * not get credentials, the database URL, or a way out of the repo.
 */
const prompt = (report: StudioReport, connectorUrl: string): string =>
	[
		`Fix this Senly Studio defect. Studio is running at ${connectorUrl}.`,
		"",
		`Title: ${report.title}`,
		report.description,
		"",
		"Diagnostics:",
		...Object.entries(report.diagnostics).map(
			([key, value]) => `- ${key}: ${value}`,
		),
		"",
		"You may only edit files matching:",
		"  packages/studio/ui/src/**/*.css",
		"  packages/studio/ui/src/**/*.tsx",
		"  packages/studio/ui/tests/**",
		"",
		"Reproduce first, then fix, then prove the fix with a test or a screenshot.",
		"If the fix needs any other file, change nothing and say why.",
	].join("\n");

export const runRepair = async ({
	root,
	report,
	connectorUrl,
	command = process.env.SENLY_STUDIO_REPAIR_CMD ?? "omp",
	timeoutMs = 300_000,
}: {
	root: string;
	report: StudioReport;
	connectorUrl: string;
	command?: string;
	timeoutMs?: number;
}): Promise<RepairOutcome> => {
	// The developer is using this checkout. Mixing an agent's edits into their
	// work in progress is worse than not fixing the bug.
	if ((await changedFiles(root)).length > 0) {
		return {
			state: "escalated",
			reason: "dirty-tree",
			detail: "the working tree has uncommitted changes",
		};
	}

	const branch = `studio/repair/${report.id}`;
	const original = (
		await git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
	).trim();
	await git(root, ["checkout", "-b", branch]);

	const restore = async (): Promise<void> => {
		await git(root, ["reset", "--hard"]);
		await git(root, ["clean", "-fd"]);
		await git(root, ["checkout", original]);
		await git(root, ["branch", "-D", branch]);
	};

	const log = await new Promise<{
		code: number | null;
		output: string;
		timedOut: boolean;
	}>((resolve) => {
		const child = spawn(command, [prompt(report, connectorUrl)], {
			cwd: root,
			shell: false,
		});
		let output = "";
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		child.stdout?.on("data", (chunk) => (output += String(chunk)));
		child.stderr?.on("data", (chunk) => (output += String(chunk)));
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ code: null, output: `${output}${String(error)}`, timedOut });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code, output, timedOut });
		});
	});

	await writeFile(join(reportDir(root, report.id), "agent.log"), log.output);

	if (log.timedOut) {
		await restore();
		return {
			state: "escalated",
			reason: "timeout",
			detail: `exceeded ${timeoutMs}ms`,
		};
	}

	const touched = await changedFiles(root);
	const verdict = classifyPaths(touched);

	if (!verdict.repairable) {
		await restore();
		return touched.length === 0
			? {
					state: "escalated",
					reason: "declined",
					detail: "the agent changed nothing",
				}
			: {
					state: "escalated",
					reason: "boundary",
					detail: `outside the repairable set: ${verdict.blocked.join(", ")}`,
				};
	}

	const diff = await git(root, ["diff"]);
	await writeFile(join(reportDir(root, report.id), "repair.diff"), diff);
	// The branch is left checked out with the change uncommitted: a human
	// reviews a diff, not a commit they did not write.
	return { state: "fixed", branch, files: touched };
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: same command as Step 2. Expected: 5 passed.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/src/repair/run.ts packages/studio/tests/repair-run.test.ts
git commit -m "feat(studio): run a bounded repair on a scratch branch"
```

---

### Task 4: The connector route

**Files:**

- Modify: `packages/studio/src/server/connector.ts` — add the route beside the existing lane dispatch
- Create: `packages/studio/src/repair/route.ts`
- Test: `packages/studio/tests/repair-route.test.ts`

**Interfaces:**

- Consumes: `writeReport` (Task 2), `runRepair` and `RepairOutcome` (Task 3).
- Produces: `REPAIR_ROUTE = "/api/studio/report"`, `handleRepairRequest(options: { enabled: boolean; environment: string; readOnly: boolean; root: string; connectorUrl: string; body: unknown }): Promise<{ status: number; body: unknown }>`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";

import { handleRepairRequest } from "../src/repair/route";

const base = {
	enabled: true,
	environment: "development",
	readOnly: false,
	root: process.cwd(),
	connectorUrl: "http://127.0.0.1:4983",
};

describe("repair route", () => {
	it("does not exist outside development", async () => {
		const response = await handleRepairRequest({
			...base,
			environment: "production",
			body: { title: "x" },
		});
		expect(response.status).toBe(404);
	});

	it("does not exist on a read-only connector", async () => {
		const response = await handleRepairRequest({
			...base,
			readOnly: true,
			body: { title: "x" },
		});
		expect(response.status).toBe(404);
	});

	it("does not exist unless repair was switched on", async () => {
		const response = await handleRepairRequest({
			...base,
			enabled: false,
			body: { title: "x" },
		});
		expect(response.status).toBe(404);
	});

	it("rejects a report with no title", async () => {
		const response = await handleRepairRequest({
			...base,
			body: { title: "" },
		});
		expect(response.status).toBe(400);
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/repair-route.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `route.ts`**

```ts
import { writeReport } from "./report";
import { runRepair } from "./run";

export const REPAIR_ROUTE = "/api/studio/report";

/**
 * Three switches, all of which must be on. Off is a 404 rather than a 403:
 * a disabled repair path should be indistinguishable from one that was
 * never built.
 */
export const handleRepairRequest = async ({
	enabled,
	environment,
	readOnly,
	root,
	connectorUrl,
	body,
}: {
	enabled: boolean;
	environment: string;
	readOnly: boolean;
	root: string;
	connectorUrl: string;
	body: unknown;
}): Promise<{ status: number; body: unknown }> => {
	if (!enabled || readOnly || environment !== "development") {
		return { status: 404, body: { code: "not_found" } };
	}

	let report;
	try {
		report = await writeReport(root, body);
	} catch (error) {
		return {
			status: 400,
			body: {
				code: "invalid_report",
				message: String(error instanceof Error ? error.message : error),
			},
		};
	}

	const outcome = await runRepair({ root, report, connectorUrl });
	return { status: 200, body: { id: report.id, ...outcome } };
};
```

- [ ] **Step 4: Wire it into the connector**

In `packages/studio/src/server/connector.ts`, beside the existing
`url.pathname === "/api/studio/handshake"` branch:

```ts
if (url.pathname === REPAIR_ROUTE && request.method === "POST") {
	const payload = await readJsonBody(request);
	const result = await handleRepairRequest({
		enabled: options.repair === true,
		environment: options.handshake.environment,
		readOnly: options.handshake.readOnly,
		root: options.projectRoot,
		connectorUrl: `http://127.0.0.1:${options.port}`,
		body: payload,
	});
	respond(response, result.status, JSON.stringify(result.body), headers);
	return;
}
```

Add `repair?: boolean` and `projectRoot: string` to the connector options type, and thread `--repair` / `SENLY_STUDIO_REPAIR` through `packages/studio/src/cli.ts` the way `--read-only` is already threaded.

- [ ] **Step 5: Run the route tests and the existing connector suite**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts tests/repair-route.test.ts tests/connector.test.ts`
Expected: 4 new passed, connector suite unchanged.

- [ ] **Step 6: Commit**

```bash
git add packages/studio/src/repair/route.ts packages/studio/src/server/connector.ts packages/studio/src/cli.ts packages/studio/tests/repair-route.test.ts
git commit -m "feat(studio): expose the repair route in development only"
```

---

### Task 5: The dialog talks to the connector

**Files:**

- Modify: `packages/studio/ui/src/shell/report-issue.tsx`
- Modify: `packages/studio/ui/src/lib/domain-client.ts` — add `postReport`
- Test: `packages/studio/ui/tests/report-issue.test.tsx`

**Interfaces:**

- Consumes: the route's response shape from Task 4 — `{ id, state: "fixed" | "escalated", branch?, files?, reason?, detail? }`.
- Produces: nothing downstream.

Behaviour, and nothing more than this:

- Submit posts to `REPAIR_ROUTE`. A `404` means repair is not available — fall straight through to today's GitHub draft, with no message about a feature the reader cannot switch on.
- While the request is open the footer reads `Looking at it…` and both buttons disable.
- `state: "fixed"` → `Fixed on studio/repair/<id> — review the diff`, listing `files`. The dialog stays open; the reader is reading.
- `state: "escalated"` → open the GitHub draft exactly as today, with the triage note appended to the body, then close.

- [ ] **Step 1: Write the failing test**

```tsx
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ReportIssueDialog } from "../src/shell/report-issue";

const handshake = {
	appName: "Acme",
	environment: "development" as const,
	readOnly: false,
	connectorVersion: "0.0.0",
	protocolVersion: "1.0" as const,
	apiVersion: "2026-08-27",
};

describe("report dialog", () => {
	it("shows the branch when the agent fixed it", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response(
				JSON.stringify({
					id: "abc123",
					state: "fixed",
					branch: "studio/repair/abc123",
					files: ["packages/studio/ui/src/styles/studio.css"],
				}),
				{ status: 200 },
			),
		);

		render(
			<ReportIssueDialog
				open
				onOpenChange={() => {}}
				handshake={handshake}
				target="http://127.0.0.1:4983"
			/>,
		);
		await userEvent.type(screen.getByLabelText("Title"), "Rows too tall");
		await userEvent.click(screen.getByRole("button", { name: /send/i }));

		await waitFor(() => {
			expect(screen.getByText(/studio\/repair\/abc123/)).toBeTruthy();
			expect(screen.getByText(/studio.css/)).toBeTruthy();
		});
	});

	it("falls back to the github draft when repair is unavailable", async () => {
		vi.spyOn(globalThis, "fetch").mockResolvedValue(
			new Response("", { status: 404 }),
		);
		const open = vi.spyOn(window, "open").mockReturnValue(null);

		render(
			<ReportIssueDialog
				open
				onOpenChange={() => {}}
				handshake={handshake}
				target="http://127.0.0.1:4983"
			/>,
		);
		await userEvent.type(screen.getByLabelText("Title"), "Rows too tall");
		await userEvent.click(screen.getByRole("button", { name: /send/i }));

		await waitFor(() => {
			expect(String(open.mock.calls[0]?.[0])).toContain(
				"github.com/selemondev/senly/issues/new",
			);
		});
	});
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd packages/studio && bunx vitest run --config ../../vitest.config.ts ui/tests/report-issue.test.tsx`
Expected: FAIL — the dialog posts nothing today.

- [ ] **Step 3: Implement the submit path**

Rename the button to `Send` (it no longer always goes to GitHub), keep
`Cancel`, and hold one piece of state:

```tsx
type Submission =
	| { state: "idle" }
	| { state: "working" }
	| { state: "fixed"; branch: string; files: string[] };
```

`submit()` posts `{ title, description, diagnostics }`, then:
`200 fixed` → `setSubmission({ state: "fixed", … })`;
`200 escalated` → `openGithubDraft(triageNote)` and close;
`404` or a thrown request → `openGithubDraft()` and close.

- [ ] **Step 4: Run the tests to verify they pass**

Run: same command as Step 2. Expected: 2 passed.

- [ ] **Step 5: Commit**

```bash
git add packages/studio/ui/src/shell/report-issue.tsx packages/studio/ui/src/lib/domain-client.ts packages/studio/ui/tests/report-issue.test.tsx
git commit -m "feat(studio): send reports to the repair route before github"
```

---

### Task 6: Verification and docs

- [ ] `cd packages/studio && bunx vitest run --config ../../vitest.config.ts` — all pass
- [ ] `bun run lint`, `bun run typecheck`, `bun run build` — clean
- [ ] Smoke test by hand, which the unit tests cannot cover: start the fixture with `--repair`, set `SENLY_STUDIO_REPAIR_CMD` to a script that widens a CSS rule, file a report from the dialog, confirm the branch exists and the diff holds only that CSS file
- [ ] Second smoke test: point the command at a script that edits `packages/senly/src/index.ts`, confirm the tree is clean afterwards and the GitHub draft opens
- [ ] Update `docs/superpowers/specs/2026-09-08-senly-studio-design.md` section F with Phase 10 and one line on what shipped
- [ ] Set this spec's Status line to Implemented
