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
import { CliError, EXIT } from "../../src/core/errors";
import { main, runCli } from "../../src/main";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

let dir: string;
let stdout: string[];

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-agents-"));
	stdout = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	await rm(dir, { recursive: true, force: true });
});

const run = async (...args: string[]): Promise<number> => {
	stdout = [];
	try {
		await runCli(main, ["agents", "--cwd", dir, ...args]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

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
		expect(await run("--agent", ALL, "--yes")).toBe(0);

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

	it("reports what it wrote and what to do next", async () => {
		expect(await run("--agent", "claude", "--yes")).toBe(0);
		const text = stdout.join("");
		expect(text).toContain("Senly for coding agents");
		expect(text).toContain("CLAUDE.md");
		expect(text).toContain('npx @senly/cli ai "add a yearly plan"');
		expect(text).toContain("Claude Code now follows the Senly rules.");
	});

	it("skips the ai suggestion when no chosen agent can run headless", async () => {
		expect(await run("--agent", "windsurf", "--yes")).toBe(0);
		expect(stdout.join("")).not.toContain("@senly/cli ai");
	});

	it("writes and prints commands with the project's package runner", async () => {
		await put("bun.lock", "");

		expect(await run("--agent", "claude", "--yes")).toBe(0);

		const written = [
			await read("CLAUDE.md"),
			await read(".claude/skills/senly/SKILL.md"),
			stdout.join(""),
		];
		for (const text of written) {
			expect(text).toContain("bunx @senly/cli");
			expect(text).not.toContain("npx @senly/cli");
		}
		expect(written[1]).toContain("bunx @senly/studio");
	});

	it("uses pnpm dlx in a pnpm project", async () => {
		await put("pnpm-lock.yaml", "");

		expect(await run("--agent", "codex", "--yes", "--json")).toBe(0);

		const rules = await read("AGENTS.md");
		expect(rules).toContain("pnpm dlx @senly/cli migrate");
		expect(rules).not.toContain("npx @senly/cli");
	});

	it("is byte-identical on a re-run", async () => {
		await run("--agent", ALL, "--yes");
		const first = await snapshot();
		expect(await run("--agent", ALL, "--yes")).toBe(0);
		expect(await snapshot()).toEqual(first);
		expect(stdout.join("")).toContain("Already set up");
	});

	it("keeps the user's content outside the markers", async () => {
		await put("CLAUDE.md", "# My project\n\nUse pnpm.\n");
		await put(
			"AGENTS.md",
			`# Notes\n\n${SENLY_START}\nold rules\n${SENLY_END}\n\n## Footer\nkeep me\n`,
		);

		expect(await run("--agent", "claude,codex", "--yes")).toBe(0);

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

		expect(await run("--yes")).toBe(0);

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

		expect(await run("--yes")).toBe(0);

		expect(await read(".cursor/rules/senly.mdc")).toContain(SENLY_START);
		expect(JSON.parse(await read("senly.json"))).toEqual({
			agents: ["codex", "cursor"],
		});
	});

	it("names the project's own billing file", async () => {
		await put("lib/billing.ts", "export const billing = {};\n");

		expect(await run("--agent", "claude", "--yes")).toBe(0);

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
			await run("--agent", "codex", "--config", "server/billing.ts", "--yes"),
		).toBe(0);

		expect(await read("AGENTS.md")).toContain("from `server/billing.ts`");
	});

	it("rejects an unknown agent id as a usage error", async () => {
		expect(await run("--agent", "claude,vim", "--yes", "--json")).toBe(2);
		const error = JSON.parse(stdout.join("")).error;
		expect(error.code).toBe("UNKNOWN_AGENT");
		expect(error.message).toContain("vim");
	});

	it("suggests the fix with the project's runner for an unknown agent", async () => {
		await put("bun.lock", "");
		expect(await run("--agent", "vim", "--yes", "--json")).toBe(2);
		expect(JSON.parse(stdout.join("")).error.fix).toMatch(
			/^bunx @senly\/cli agents --agent /,
		);
	});

	it("needs an agent when nothing is saved and it can't prompt", async () => {
		expect(await run("--yes", "--json")).toBe(2);
		expect(JSON.parse(stdout.join("")).error.fix).toContain("--agent");
	});

	it("refuses to write without --yes when it can't ask", async () => {
		expect(await run("--agent", "codex", "--json")).toBe(3);
		expect(JSON.parse(stdout.join("")).error.fix).toContain("--yes");
		await expect(read("AGENTS.md")).rejects.toThrow();
	});

	it("reports the written files in --json", async () => {
		expect(await run("--agent", "codex", "--yes", "--json")).toBe(0);
		expect(JSON.parse(stdout.join(""))).toEqual({
			ok: true,
			data: { agents: ["codex"], written: ["AGENTS.md", "senly.json"] },
		});
	});

	it("publishes the skill it installs", () => {
		expect(pkg.files).toContain("skills");
	});

	it("gives agents trigger commands that pass trigger's own checks", async () => {
		const skill = await senlySkill("npm");
		const triggers = [...skill.matchAll(/@senly\/cli trigger ([^`\n]*)/g)].map(
			(match) => match[1] ?? "",
		);
		expect(triggers.length).toBeGreaterThan(0);
		for (const args of triggers) {
			const [event] = args.split(" ");
			expect([
				"payment.succeeded",
				"payment.failed",
				"payment.cancelled",
			]).toContain(event);
			if (event !== "payment.cancelled") expect(args).toMatch(/--phone \S+/);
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
		expect(error.code).toBe("UNKNOWN_AGENT");
		expect(error.exit).toBe(EXIT.usage);
		expect(error.message).toContain("vim");
		expect(error.why).toContain("claude, codex, cursor");
		expect(error.fix).toBe("pick claude");
	});

	it("rejects an unknown id even when an empty list is allowed", () => {
		const error = captureError(() =>
			parseAgentList("vim", { allowEmpty: true, fix: "f" }),
		);
		expect(error.code).toBe("UNKNOWN_AGENT");
	});

	it("returns no agents for an empty list when allowed", () => {
		expect(parseAgentList(" , ", { allowEmpty: true, fix: "f" })).toEqual([]);
	});

	it("refuses an empty list when not allowed", () => {
		const error = captureError(() => parseAgentList("", strict));
		expect(error.code).toBe("UNKNOWN_AGENT");
		expect(error.exit).toBe(EXIT.usage);
		expect(error.fix).toBe("pick claude");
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
		expect(upsertBlock("a\r\n", "one", "X")).toBe(`a\r\n\r\n${region}`);
	});

	it("refuses a start marker without an end marker", () => {
		expect(() => upsertBlock(`${SENLY_START}\nhalf`, "x", "X.md")).toThrow(
			/X\.md/,
		);
	});
});
