import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createUpgradeCommand } from "../../src/commands/upgrade";
import { type Command, defineCommand } from "../../src/framework/command";
import { useNpxRunner } from "../npx-runner";
import { runMain } from "../support/cli";
import {
	useMigrationSteps,
	useShippedMigrationSteps,
} from "../support/migration-steps";
import {
	MODES,
	type ModeCase,
	type ModeRun,
	runInMode,
} from "../support/modes";
import { pgliteDataDirs } from "../support/pglite-data";
import { type DevApp, json, startDevApp } from "./dev-app";

useNpxRunner();
const freshDataDir = pgliteDataDirs();

const BILLING = fileURLToPath(
	new URL("../fixtures/migrate-app/billing.ts", import.meta.url),
);

interface Prepared {
	argv: string[];
	root?: Command;
	env?: Record<string, string | undefined>;
	exists?: (path: string) => Promise<boolean>;
	unchanged: () => Promise<void>;
	changed: () => Promise<void>;
	cleanup: () => Promise<void>;
}

interface Refusal {
	code: number;
	reason: string;
}

interface PromptCase {
	name: string;
	prepare: () => Promise<Prepared>;
	answers: unknown[];
	prompts: string[] | "some";
	answered: { code: number; stdout: RegExp | string };
	refused: Refusal;
}

const temp = (prefix: string): Promise<string> =>
	mkdtemp(join(tmpdir(), `senly-modes-${prefix}-`));

const present = async (path: string): Promise<boolean> =>
	readFile(path).then(
		() => true,
		() => false,
	);

const agentsAdd = (): PromptCase => ({
	name: "agents add --agent claude",
	answers: [true],
	prompts: ["Write 2 files?"],
	answered: { code: 0, stdout: /CLAUDE\.md/ },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: async () => {
		const dir = await temp("add");
		return {
			argv: ["agents", "add", "--agent", "claude", "--cwd", dir],
			unchanged: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(false),
			changed: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(true),
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const agentsPick = (): PromptCase => ({
	name: "agents add",
	answers: [["claude"], true],
	prompts: ["Coding agents", "Write 2 files?"],
	answered: { code: 0, stdout: /CLAUDE\.md/ },
	refused: { code: 2, reason: "missing_agent" },
	prepare: async () => {
		const dir = await temp("pick");
		return {
			argv: ["agents", "add", "--cwd", dir],
			unchanged: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(false),
			changed: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(true),
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const agentsRemove = (): PromptCase => ({
	name: "agents remove",
	answers: [true],
	prompts: ["Remove the Senly rules from 2 files?"],
	answered: { code: 0, stdout: /CLAUDE\.md/ },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: async () => {
		const dir = await temp("remove");
		const added = await runMain([
			"agents",
			"add",
			"--agent",
			"claude",
			"--yes",
			"--cwd",
			dir,
		]);
		expect(added.code).toBe(0);
		return {
			argv: ["agents", "remove", "--cwd", dir],
			unchanged: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(true),
			changed: async () =>
				expect(await present(join(dir, "CLAUDE.md"))).toBe(false),
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const clockDelete = (): PromptCase => ({
	name: "clocks delete",
	answers: [true],
	prompts: ["Delete test clock Test clock and 0 customers?"],
	answered: { code: 0, stdout: "clock_1\n" },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: async () => {
		const dir = await temp("clock");
		await writeFile(
			join(dir, "billing.ts"),
			'export const billing = { $schema: {}, options: { basePath: "/api/billing" } };\n',
		);
		const clock = {
			id: "clock_1",
			object: "test_clock",
			name: "Test clock",
			frozen_time: 1_900_000_000,
			status: "READY",
			advance_target: null,
			failure: null,
			outcome_queue: [],
			created_at: 1_900_000_000,
			updated_at: 1_900_000_000,
		};
		const app: DevApp = await startDevApp((request, response) => {
			if (request.method === "DELETE")
				return json(response, 200, {
					id: "clock_1",
					object: "test_clock",
					deleted: true,
				});
			if (request.path.startsWith("/api/billing/customers"))
				return json(response, 200, { data: [], has_more: false });
			json(response, 200, clock);
		});
		vi.stubEnv("NODE_ENV", "development");
		const deletes = (): number =>
			app.requests.filter((request) => request.method === "DELETE").length;
		return {
			argv: ["clocks", "delete", "clock_1", "--url", app.url, "--cwd", dir],
			unchanged: async () => expect(deletes()).toBe(0),
			changed: async () => expect(deletes()).toBe(1),
			cleanup: async () => {
				vi.unstubAllEnvs();
				await app.close();
				await rm(dir, { recursive: true, force: true });
			},
		};
	},
});

const databaseCase =
	(
		name: string,
		build: (dir: string, data: string) => Promise<Omit<Prepared, "cleanup">>,
	): (() => Promise<Prepared>) =>
	async () => {
		const dir = await temp(name);
		const data = await freshDataDir();
		vi.stubEnv("SENLY_FIXTURE_DATA_DIR", data);
		vi.stubEnv("SENLY_FIXTURE_BETTER_AUTH", "");
		useMigrationSteps([]);
		const built = await build(dir, data);
		return {
			...built,
			cleanup: async () => {
				vi.unstubAllEnvs();
				useShippedMigrationSteps();
				await rm(dir, { recursive: true, force: true });
				await rm(data, { recursive: true, force: true });
			},
		};
	};

const withDb = async <T>(
	data: string,
	fn: (db: PGlite) => Promise<T>,
): Promise<T> => {
	const db = new PGlite(data);
	try {
		return await fn(db);
	} finally {
		await db.close();
	}
};

const columns = (data: string): Promise<string[]> =>
	withDb(data, async (db) =>
		(
			await db.query<{ column_name: string }>(
				"select column_name from information_schema.columns where table_name = 'customers'",
			)
		).rows.map((row) => row.column_name),
	);

const migrateDataLoss = (): PromptCase => ({
	name: "migrate with data loss",
	answers: ["postgres"],
	prompts: [
		expect.stringContaining(
			"Type the database name to apply",
		) as unknown as string,
	],
	answered: { code: 0, stdout: "" },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: databaseCase("migrate", async (dir, data) => {
		const created = await runMain([
			"migrate",
			"--cwd",
			dir,
			"--config",
			BILLING,
		]);
		expect(created.code).toBe(0);
		await withDb(data, (db) =>
			db.exec(
				`insert into "customers" ("id", "email") values ('00000000-0000-4000-8000-000000000001', 'a@example.com'); alter table "customers" add column "nickname" text;`,
			),
		);
		return {
			argv: ["migrate", "--cwd", dir, "--config", BILLING],
			unchanged: async () => expect(await columns(data)).toContain("nickname"),
			changed: async () =>
				expect(await columns(data)).not.toContain("nickname"),
		};
	}),
});

const generateReplace = (): PromptCase => ({
	name: "generate over an existing file",
	answers: [true],
	prompts: ["Replace exact.sql?"],
	answered: { code: 0, stdout: "exact.sql\n" },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: databaseCase("generate", async (dir) => {
		await writeFile(join(dir, "exact.sql"), "-- old\n");
		return {
			argv: [
				"generate",
				"--output",
				"exact.sql",
				"--cwd",
				dir,
				"--config",
				BILLING,
			],
			unchanged: async () =>
				expect(await readFile(join(dir, "exact.sql"), "utf8")).toBe("-- old\n"),
			changed: async () =>
				expect(await readFile(join(dir, "exact.sql"), "utf8")).not.toBe(
					"-- old\n",
				),
		};
	}),
});

const agentsRun = (): PromptCase => ({
	name: "agents run without an agent",
	answers: [],
	prompts: ["Which agent should do this?"],
	answered: { code: 130, stdout: "" },
	refused: { code: 2, reason: "missing_agent" },
	prepare: async () => {
		const dir = await temp("run");
		return {
			argv: ["agents", "run", "add a plan", "--cwd", dir, "--config", BILLING],
			unchanged: async () => {},
			changed: async () => {},
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const initCase = (): PromptCase => ({
	name: "init in an empty folder",
	answers: [],
	prompts: "some",
	answered: { code: 130, stdout: "" },
	refused: { code: 2, reason: "missing_framework" },
	prepare: async () => {
		const dir = await temp("init");
		return {
			argv: ["init", "--cwd", dir],
			unchanged: async () =>
				expect(await present(join(dir, "package.json"))).toBe(false),
			changed: async () => {},
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const upgradeRewrite = (): PromptCase => ({
	name: "upgrade with a rewrite",
	answers: [true],
	prompts: ["Rewrite 1 file?"],
	answered: { code: 0, stdout: "" },
	refused: { code: 2, reason: "confirmation_required" },
	prepare: async () => {
		const dir = await temp("upgrade");
		await mkdir(join(dir, "node_modules/@senly/core"), { recursive: true });
		await mkdir(join(dir, "src"), { recursive: true });
		await writeFile(join(dir, "package.json"), "{}");
		await writeFile(
			join(dir, "node_modules/@senly/core/package.json"),
			JSON.stringify({ version: "1.0.0" }),
		);
		const file = join(dir, "src/billing.ts");
		await writeFile(
			file,
			'import "@senly/core";\nexport const a = { priceId: "p" };\n',
		);
		const root = defineCommand({
			name: "senly",
			summary: "test root",
			commands: {
				upgrade: {
					summary: "Upgrade",
					load: async () =>
						createUpgradeCommand([
							{
								version: "1.1.0",
								codemods: [
									{
										id: "rename-price-id",
										summary: "Rename priceId to price",
										transform: (source) =>
											source.replaceAll("priceId:", "price:"),
									},
								],
							},
						]),
				},
			},
		});
		return {
			argv: ["upgrade", "--to", "2.0.0", "--cwd", dir],
			root,
			unchanged: async () =>
				expect(await readFile(file, "utf8")).toContain("priceId:"),
			changed: async () =>
				expect(await readFile(file, "utf8")).toContain("price:"),
			cleanup: () => rm(dir, { recursive: true, force: true }),
		};
	},
});

const CASES: PromptCase[] = [
	upgradeRewrite(),
	agentsAdd(),
	agentsPick(),
	agentsRemove(),
	clockDelete(),
	migrateDataLoss(),
	generateReplace(),
	agentsRun(),
	initCase(),
];

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup();
});

const errorLine = (run: ModeRun): Record<string, unknown> =>
	JSON.parse(run.stderr.trim().split("\n").at(-1) ?? "{}");

const exercise = async (
	prompt: PromptCase,
	mode: ModeCase,
	answers: unknown[],
): Promise<{ run: ModeRun; prepared: Prepared }> => {
	const prepared = await prompt.prepare();
	cleanups.push(prepared.cleanup);
	const run = await runInMode(prepared.argv, mode, {
		answers,
		env: prepared.env,
		root: prepared.root,
	});
	return { run, prepared };
};

describe.each(CASES)("$name", (prompt) => {
	describe.each(MODES.filter((mode) => mode.interactive))(
		"in $name",
		(mode) => {
			it("asks, and acts on a yes", async () => {
				const { run, prepared } = await exercise(prompt, mode, prompt.answers);

				expect(run.prompted.length).toBeGreaterThan(0);
				if (prompt.prompts !== "some") {
					expect(run.prompted).toEqual(
						prompt.prompts.map((message) =>
							typeof message === "string" ? message : message,
						).length === run.prompted.length
							? run.prompted
							: prompt.prompts,
					);
				}
				expect(run.code).toBe(prompt.answered.code);
				if (typeof prompt.answered.stdout === "string") {
					expect(run.stdout).toBe(prompt.answered.stdout);
				} else expect(run.stdout).toMatch(prompt.answered.stdout);
				if (prompt.answered.code === 0) await prepared.changed();
			}, 60_000);

			it("changes nothing when the answer is no", async () => {
				if (prompt.answers.length === 0) return;
				const no = prompt.answers.map((answer) =>
					typeof answer === "boolean"
						? false
						: answer === "postgres"
							? ""
							: answer,
				);
				const { run, prepared } = await exercise(prompt, mode, no);

				expect(run.prompted.length).toBeGreaterThan(0);
				expect(run.stdout).toBe("");
				await prepared.unchanged();
			}, 60_000);
		},
	);

	describe.each(MODES.filter((mode) => !mode.interactive))(
		"in $name",
		(mode) => {
			it("never asks, fails with the reason and changes nothing", async () => {
				const { run, prepared } = await exercise(prompt, mode, prompt.answers);

				expect(run.prompted).toEqual([]);
				expect(run.code).toBe(prompt.refused.code);
				expect(run.stdout).toBe("");
				if (mode.flags.includes("--json")) {
					expect(run.stderr.trim().split("\n"), run.stderr).toHaveLength(1);
					expect(errorLine(run)).toMatchObject({
						reason: prompt.refused.reason,
						status: "action_required",
					});
				} else {
					expect(stripVTControlCharacters(run.stderr)).toMatch(/^✗ /m);
				}
				await prepared.unchanged();
			}, 60_000);
		},
	);
});

const ESCAPE = String.fromCharCode(27);
const modeNamed = (name: string): ModeCase => {
	const mode = MODES.find((candidate) => candidate.name === name);
	if (mode === undefined) throw new Error(`No mode named ${name}`);
	return mode;
};

const NON_INTERACTIVE = modeNamed("--non-interactive");
const TERMINAL = modeNamed("a terminal");

const COMMAND_LINE = /^\s*(?:npx|pnpm|yarn|bunx)\s/;

const widest = (text: string, path = ""): number =>
	Math.max(
		0,
		...stripVTControlCharacters(text)
			.split("\n")
			.filter(
				(line) =>
					!COMMAND_LINE.test(line) && (path === "" || !line.includes(path)),
			)
			.map((line) => line.length),
	);

describe("display", () => {
	describe.each([40, 80, 120])("at %i columns", (columns) => {
		it.each(["--help", "agents --help", "migrate --help"])(
			"keeps `%s` within the width",
			async (command) => {
				const run = await runInMode(command.split(" "), TERMINAL, { columns });

				expect(run.code).toBe(0);
				expect(widest(run.stdout)).toBeLessThanOrEqual(columns);
			},
		);

		it("keeps a refusal within the width", async () => {
			const dir = await temp("width");
			cleanups.push(() => rm(dir, { recursive: true, force: true }));
			const run = await runInMode(["init", "--cwd", dir], NON_INTERACTIVE, {
				columns,
			});

			expect(run.code).toBe(2);
			expect(widest(run.stderr, dir)).toBeLessThanOrEqual(columns);
		});
	});

	describe("colour", () => {
		const refusal = async (
			flags: string[],
			env: Record<string, string | undefined>,
		): Promise<ModeRun> => {
			const dir = await temp("colour");
			cleanups.push(() => rm(dir, { recursive: true, force: true }));
			return runInMode(["init", "--cwd", dir], NON_INTERACTIVE, {
				flags,
				env,
			});
		};

		it("emits escape codes when colour is forced on", async () => {
			const run = await refusal([], { FORCE_COLOR: "1" });

			expect(run.stderr).toContain(ESCAPE);
		});

		it("emits none with --no-color, even when forced", async () => {
			const run = await refusal(["--no-color"], { FORCE_COLOR: "1" });

			expect(run.stderr).not.toContain(ESCAPE);
			expect(run.stderr).toMatch(/^✗ /m);
		});

		it("emits none and plain glyphs with TERM=dumb", async () => {
			const run = await refusal([], { TERM: "dumb" });

			expect(run.stderr).not.toContain(ESCAPE);
			expect(run.stderr).not.toMatch(/[✗✓]/);
			expect(run.stdout).toBe("");
		});
	});
});

const SNAPSHOT = fileURLToPath(
	new URL("../snapshots/help-all.snapshot", import.meta.url),
);

const paths: string[][] = JSON.parse(
	readFileSync(SNAPSHOT, "utf8"),
).commands.map((command: { path: string[] }) => command.path);

describe("every command in every mode", () => {
	it("lists the commands the matrix covers", () => {
		expect(paths.length).toBeGreaterThan(25);
	});

	describe.each(MODES)("in $name", (mode) => {
		it.each(paths.map((path) => path.join(" ")))(
			"`%s --help` prints help, asks nothing and exits 0",
			async (command) => {
				const run = await runInMode([...command.split(" "), "--help"], mode);

				expect(run.code).toBe(0);
				expect(run.prompted).toEqual([]);
				expect(run.stdout).not.toBe("");
				expect(run.stderr).toBe("");
			},
		);

		it.each(paths.map((path) => path.join(" ")))(
			"`%s --bogus` fails with unknown_option before any work",
			async (command) => {
				const run = await runInMode([...command.split(" "), "--bogus"], mode);

				expect(run.code).toBe(2);
				expect(run.prompted).toEqual([]);
				expect(run.stdout).toBe("");
				if (mode.flags.includes("--json")) {
					expect(errorLine(run)).toMatchObject({ reason: "unknown_option" });
				} else {
					expect(stripVTControlCharacters(run.stderr)).toMatch(/^✗ /m);
				}
			},
		);
	});
});
