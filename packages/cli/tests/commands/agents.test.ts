import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import pkg from "../../package.json" with { type: "json" };
import {
	SENLY_END,
	SENLY_START,
	senlyBlock,
	senlySkill,
	upsertBlock,
} from "../../src/commands/agents/block";
import {
	defaultAgentSelection,
	parseAgentList,
	readSavedAgents,
} from "../../src/commands/agents/targets";
import { API_EVENTS } from "../../src/commands/trigger-events";
import { CliError } from "../../src/core/errors";
import {
	type CliRun,
	fakePrompts,
	type RunOptions,
	runMain,
} from "../support/cli";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-agents-"));
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(dir, { recursive: true, force: true });
});

function run(...args: string[]): Promise<CliRun>;
function run(args: string[], options: RunOptions): Promise<CliRun>;
function run(...input: [string[], RunOptions] | string[]): Promise<CliRun> {
	// SAFETY: the overloads allow either all strings or [args, options]; Array.isArray(first) tells them apart.
	const [first, second] = input;
	const [args, options] = Array.isArray(first)
		? [first, second as RunOptions]
		: [input as string[], {}];
	return runMain(["agents", "add", "--cwd", dir, ...args], options);
}

const read = (path: string): Promise<string> =>
	readFile(join(dir, path), "utf8");

const put = async (path: string, content: string): Promise<void> => {
	await mkdir(dirname(join(dir, path)), { recursive: true });
	await writeFile(join(dir, path), content);
};

const ALL = "claude,codex,cursor,gemini,copilot,windsurf";
const PATHS = [
	"CLAUDE.md",
	".claude/skills/senly/SKILL.md",
	"AGENTS.md",
	".cursor/rules/senly.mdc",
	"GEMINI.md",
	".github/copilot-instructions.md",
	".windsurf/rules/senly.md",
];

const snapshot = async (): Promise<Record<string, string>> =>
	Object.fromEntries(
		await Promise.all(
			[...PATHS, "senly.json"].map(async (path) => [path, await read(path)]),
		),
	);

describe("agents", () => {
	it("writes every agent's file and remembers the selection", async () => {
		expect((await run("--agent", ALL, "--yes")).code).toBe(0);

		const block = `${SENLY_START}\n${senlyBlock("npm")}\n${SENLY_END}\n`;
		for (const path of ["CLAUDE.md", "AGENTS.md", "GEMINI.md"]) {
			expect(await read(path)).toBe(block);
		}
		expect(await read(".github/copilot-instructions.md")).toBe(block);
		expect(await read(".claude/skills/senly/SKILL.md")).toBe(
			await senlySkill("npm"),
		);
		const cursor = await read(".cursor/rules/senly.mdc");
		expect(cursor).toMatch(/^---\ndescription: .+\nalwaysApply: false\n---\n/);
		expect(cursor.endsWith(block)).toBe(true);
		const windsurf = await read(".windsurf/rules/senly.md");
		expect(windsurf).toMatch(/^---\ntrigger: model_decision\n/);
		expect(windsurf.endsWith(block)).toBe(true);

		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["claude", "codex", "cursor", "gemini", "copilot", "windsurf"],
		});
	});

	it("prints the written paths on stdout and the receipts and next step on stderr", async () => {
		const result = await run("--agent", "claude", "--yes");
		expect(result.code).toBe(0);
		expect(result.stdout).toBe(
			"CLAUDE.md\n.claude/skills/senly/SKILL.md\nsenly.json\n",
		);
		expect(result.stderr).toContain("Created");
		expect(result.stderr).toContain("CLAUDE.md");
		expect(result.stderr).toContain(
			'npx @senly/cli agents run "add a yearly plan"',
		);
	});

	it("skips the ai suggestion when no chosen agent can run headless", async () => {
		const result = await run("--agent", "windsurf", "--yes");
		expect(result.code).toBe(0);
		expect(result.stderr).not.toContain("@senly/cli ai");
	});

	it("writes and prints commands with the project's package runner", async () => {
		await put("bun.lock", "");

		const result = await run("--agent", "claude", "--yes");
		expect(result.code).toBe(0);

		const written = [
			await read("CLAUDE.md"),
			await read(".claude/skills/senly/SKILL.md"),
			result.stderr,
		];
		for (const text of written) {
			expect(text).toContain("bunx @senly/cli");
			expect(text).not.toContain("npx @senly/cli");
		}
		expect(written[1]).toContain("bunx @senly/studio");
	});

	it("uses pnpm dlx in a pnpm project", async () => {
		await put("pnpm-lock.yaml", "");

		expect((await run("--agent", "codex", "--yes", "--json")).code).toBe(0);

		const rules = await read("AGENTS.md");
		expect(rules).toContain("pnpm dlx @senly/cli migrate");
		expect(rules).not.toContain("npx @senly/cli");
	});

	it("is byte-identical on a re-run", async () => {
		await run("--agent", ALL, "--yes");
		const first = await snapshot();
		const result = await run("--agent", ALL, "--yes", "--json");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			files: [],
			outcome: "unchanged",
		});
		expect(await snapshot()).toEqual(first);
		const human = await run("--agent", ALL, "--yes");
		expect(human.stdout).toBe("");
		expect(human.stderr).toContain("Agent files are up to date.");
	});

	it("keeps the user's content outside the markers", async () => {
		await put("CLAUDE.md", "# My project\n\nUse pnpm.\n");
		await put(
			"AGENTS.md",
			`# Notes\n\n${SENLY_START}\nold rules\n${SENLY_END}\n\n## Footer\nkeep me\n`,
		);

		expect((await run("--agent", "claude,codex", "--yes")).code).toBe(0);

		const block = `${SENLY_START}\n${senlyBlock("npm")}\n${SENLY_END}`;
		expect(await read("CLAUDE.md")).toBe(
			`# My project\n\nUse pnpm.\n\n${block}\n`,
		);
		expect(await read("AGENTS.md")).toBe(
			`# Notes\n\n${block}\n\n## Footer\nkeep me\n`,
		);
	});

	it("uses the saved selection with --yes and keeps other senly.json keys", async () => {
		await put("senly.json", '{ "agents": ["gemini"], "other": 1 }\n');

		expect((await run("--yes")).code).toBe(0);

		expect(await read("GEMINI.md")).toContain(SENLY_START);
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["gemini"],
			other: 1,
		});
		expect(await readSavedAgents(dir)).toEqual(["gemini"]);
	});

	it("defaults to the agents the project already has files for", async () => {
		await put(".cursor/rules/other.mdc", "x\n");
		await put("AGENTS.md", "# Notes\n");

		expect((await run("--yes")).code).toBe(0);

		expect(await read(".cursor/rules/senly.mdc")).toContain(SENLY_START);
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["codex", "cursor"],
		});
	});

	it("names the project's own billing file", async () => {
		await put("lib/billing.ts", "export const billing = {};\n");

		expect((await run("--agent", "claude", "--yes")).code).toBe(0);

		const claude = await read("CLAUDE.md");
		expect(claude).toContain("exported as `billing` from `lib/billing.ts`");
		expect(claude).not.toContain("src/billing.ts");
		const skill = await read(".claude/skills/senly/SKILL.md");
		expect(skill).toContain("lib/billing.ts");
		expect(skill).not.toContain("src/billing.ts");
	});

	it("names the billing file passed with --config", async () => {
		await put("server/billing.ts", "export const billing = {};\n");

		expect(
			(await run("--agent", "codex", "--config", "server/billing.ts", "--yes"))
				.code,
		).toBe(0);

		expect(await read("AGENTS.md")).toContain("from `server/billing.ts`");
	});

	it("rejects an unknown agent id as a usage error", async () => {
		const result = await run("--agent", "claude,vim", "--yes", "--json");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr.trim());
		expect(error).toMatchObject({
			status: "action_required",
			reason: "unknown_agent",
		});
		expect(error.message).toContain("vim");
		expect(error.data).toEqual({ agents: ["vim"] });
	});

	it("suggests the fix with the project's runner for an unknown agent", async () => {
		await put("bun.lock", "");
		const result = await run("--agent", "vim", "--yes", "--json");
		expect(result.code).toBe(2);
		expect(JSON.parse(result.stderr.trim()).next[0].command).toMatch(
			/^bunx @senly\/cli agents add --agent /,
		);
	});

	it("needs an agent when nothing is saved and it can't prompt", async () => {
		const result = await run("--yes", "--json");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr.trim());
		expect(error.reason).toBe("missing_agent");
		expect(error.next[0].command).toContain("--agent");
	});

	it("refuses to write without --yes when it can't ask, naming --yes", async () => {
		const result = await run("--agent", "codex");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("--yes");
		await expect(read("AGENTS.md")).rejects.toThrow();
	});

	it("fails a non-interactive multiselect naming --agent", async () => {
		const result = await run("--non-interactive");
		expect(result.code).toBe(2);
		expect(result.stderr).toContain("--agent");
	});

	it("asks which agents to set up in a terminal", async () => {
		await put("CLAUDE.md", "# Notes\n");
		const { prompts, asked } = fakePrompts([["codex"], true]);
		const result = await run([], { terminal: true, prompts });
		expect(result.code).toBe(0);
		expect(asked.map((ask) => ask.kind)).toEqual(["multiselect", "confirm"]);
		expect(await read("AGENTS.md")).toContain(SENLY_START);
		await expect(read("CLAUDE.md")).resolves.toBe("# Notes\n");
	});

	it("writes nothing and exits 130 when the confirmation is declined", async () => {
		const { prompts } = fakePrompts([false]);
		const result = await run(["--agent", "codex"], { terminal: true, prompts });
		expect(result.code).toBe(130);
		await expect(read("AGENTS.md")).rejects.toThrow();
	});

	it("reports the written files in --json, with nothing else on stdout", async () => {
		const result = await run("--agent", "codex", "--yes", "--json");
		expect(result.code).toBe(0);
		expect(JSON.parse(result.stdout)).toMatchObject({
			agents: ["codex"],
			files: ["AGENTS.md", "senly.json"],
			outcome: "created",
		});
		expect(result.stdout.trim().split("\n")).toHaveLength(1);
	});

	it("rejects an unknown option with exit 2 and no stdout", async () => {
		const result = await run("--agnet", "codex");
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("--agnet");
	});

	it("publishes the skill it installs", () => {
		expect(pkg.files).toContain("skills");
	});

	it("gives agents trigger commands that pass trigger's own checks", async () => {
		const skill = await senlySkill("npm");
		const triggers = [
			...skill.matchAll(/@senly\/cli trigger ([^`\n]*)/g),
		].flatMap((match) => (match[1]?.startsWith("<") ? [] : [match[1] ?? ""]));
		expect(triggers.length).toBeGreaterThan(0);
		for (const args of triggers) {
			const [event] = args.split(" ");
			expect([
				"payment.succeeded",
				"payment.failed",
				"payment.cancelled",
				...API_EVENTS,
			]).toContain(event);
			if (event === "payment.succeeded" || event === "payment.failed")
				expect(args).toMatch(/--phone \S+/);
		}
	});
});

describe("parseAgentList", () => {
	const strict = { allowEmpty: false, fix: "pick claude" };

	const captureError = (fn: () => unknown): CliError => {
		try {
			fn();
		} catch (error) {
			if (error instanceof CliError) return error;
			throw error;
		}
		throw new Error("expected a CliError");
	};

	it("keeps the given order, trims and drops duplicates", () => {
		expect(parseAgentList(" gemini, claude,gemini ,,claude", strict)).toEqual([
			"gemini",
			"claude",
		]);
	});

	it("rejects an unknown id as a usage error with the given fix", () => {
		const error = captureError(() => parseAgentList("claude,vim", strict));
		expect(error.reason).toBe("unknown_agent");
		expect(error.exit).toBe(2);
		expect(error.message).toContain("vim");
		expect(error.rows).toEqual([
			["Agents", "claude, codex, cursor, gemini, copilot, windsurf"],
		]);
		expect(error.fix).toEqual({ text: "Run:", command: "pick claude" });
	});

	it("rejects an unknown id even when an empty list is allowed", () => {
		const error = captureError(() =>
			parseAgentList("vim", { allowEmpty: true, fix: "f" }),
		);
		expect(error.reason).toBe("unknown_agent");
	});

	it("returns no agents for an empty list when allowed", () => {
		expect(parseAgentList(" , ", { allowEmpty: true, fix: "f" })).toEqual([]);
	});

	it("refuses an empty list when not allowed", () => {
		const error = captureError(() => parseAgentList("", strict));
		expect(error.reason).toBe("unknown_agent");
		expect(error.exit).toBe(2);
		expect(error.fix).toEqual({ text: "Run:", command: "pick claude" });
	});
});

describe("defaultAgentSelection", () => {
	it("uses the saved order over the agents found in the project", async () => {
		await put("CLAUDE.md", "# Notes\n");
		await put("AGENTS.md", "# Notes\n");
		await put("senly.json", JSON.stringify({ agents: ["windsurf", "gemini"] }));

		expect(await defaultAgentSelection(dir)).toEqual(["windsurf", "gemini"]);
	});

	it("falls back to the detected agents when nothing is saved", async () => {
		await put("CLAUDE.md", "# Notes\n");
		await put("senly.json", JSON.stringify({ agents: [] }));

		expect(await defaultAgentSelection(dir)).toEqual(["claude"]);
	});
});

describe("upsertBlock", () => {
	it("appends to a file without markers and replaces only the marked region", () => {
		const once = upsertBlock("a\n", "one", "X");
		expect(once).toBe(`a\n\n${SENLY_START}\none\n${SENLY_END}\n`);
		expect(upsertBlock(once, "two", "X")).toBe(
			`a\n\n${SENLY_START}\ntwo\n${SENLY_END}\n`,
		);
	});

	it("keeps the existing text byte for byte when appending", () => {
		const region = `${SENLY_START}\none\n${SENLY_END}\n`;
		expect(upsertBlock("", "one", "X")).toBe(region);
		expect(upsertBlock("a", "one", "X")).toBe(`a\n\n${region}`);
		expect(upsertBlock("a\n\n", "one", "X")).toBe(`a\n\n${region}`);
		expect(upsertBlock("a\n\n\n", "one", "X")).toBe(`a\n\n\n${region}`);
		expect(upsertBlock("a  \t", "one", "X")).toBe(`a  \t\n\n${region}`);
		expect(upsertBlock("a\r\n", "one", "X")).toBe(
			`a\r\n\r\n${SENLY_START}\r\none\r\n${SENLY_END}\r\n`,
		);
	});

	it("refuses a start marker without an end marker", () => {
		expect(() => upsertBlock(`${SENLY_START}\nhalf`, "x", "X.md")).toThrow(
			/X\.md/,
		);
	});
});
