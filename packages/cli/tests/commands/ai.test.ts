import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	agentCommand,
	agentLaunch,
	billingPathFor,
	buildPrompt,
	ensureInstalled,
	pickAgent,
	summarizeConfig,
	typeCheckCommand,
} from "../../src/commands/ai";
import type { LoadedConfig } from "../../src/core/config";
import { CliError } from "../../src/core/errors";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

const dirs: string[] = [];

const tempDir = async (): Promise<string> => {
	const dir = await mkdtemp(join(tmpdir(), "senly-cli-ai-"));
	dirs.push(dir);
	return dir;
};

const captureError = async (promise: Promise<unknown>): Promise<CliError> => {
	try {
		await promise;
	} catch (error) {
		if (error instanceof CliError) return error;
		throw error;
	}
	throw new Error("expected a CliError");
};

afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

describe("agentCommand", () => {
	it.each([
		["claude", "claude", ["-p", "PROMPT", "--permission-mode", "acceptEdits"]],
		["codex", "codex", ["exec", "--sandbox", "workspace-write", "PROMPT"]],
		["gemini", "gemini", ["-p", "PROMPT", "--approval-mode", "auto_edit"]],
		["cursor", "cursor-agent", ["-p", "--force", "PROMPT"]],
		["copilot", "copilot", ["-p", "PROMPT", "--allow-tool=write"]],
	] as const)("runs %s headless as %s", (agent, bin, args) => {
		expect(agentCommand(agent, "PROMPT")).toEqual({ bin, args });
	});

	it("has no command for windsurf", () => {
		expect(agentCommand("windsurf", "PROMPT")).toBeNull();
	});
});

describe("agentLaunch", () => {
	const prompt = 'Add a plan\n\nUse `billing` | not & "quoted"';

	it("passes the prompt as an argument without a shell on macOS and Linux", () => {
		expect(
			agentLaunch(
				{ agent: "claude", path: "/usr/bin/claude" },
				prompt,
				"linux",
			),
		).toEqual({
			cmd: "/usr/bin/claude",
			args: ["-p", prompt, "--permission-mode", "acceptEdits"],
			shell: false,
		});
	});

	it("starts a Windows .exe directly with the prompt as an argument", () => {
		const path = "C:\\Users\\me\\.local\\bin\\claude.exe";
		expect(agentLaunch({ agent: "claude", path }, prompt, "win32")).toEqual({
			cmd: path,
			args: ["-p", prompt, "--permission-mode", "acceptEdits"],
			shell: false,
		});
	});

	it.each([
		[
			"claude",
			"claude.cmd",
			[
				"-p",
				`"Do the task described in the input."`,
				"--permission-mode",
				"acceptEdits",
			],
		],
		["codex", "codex.cmd", ["exec", "--sandbox", "workspace-write", "-"]],
		[
			"gemini",
			"gemini.CMD",
			[
				"-p",
				`"Do the task described in the input."`,
				"--approval-mode",
				"auto_edit",
			],
		],
		["copilot", "copilot.bat", ["--allow-tool=write"]],
	] as const)(
		"sends the prompt to the %s shim on stdin, keeping it off the cmd.exe line",
		(agent, file, args) => {
			const path = `C:\\Program Files\\nodejs\\${file}`;
			const launch = agentLaunch({ agent, path }, prompt, "win32");
			expect(launch).toEqual({
				cmd: `"${path}"`,
				args,
				shell: true,
				input: prompt,
			});
			expect(launch.args.join(" ")).not.toContain("Add a plan");
		},
	);

	it("refuses a Cursor shim on Windows and points at another agent or WSL", () => {
		expect(() =>
			agentLaunch(
				{ agent: "cursor", path: "C:\\tools\\cursor-agent.cmd" },
				prompt,
				"win32",
				"add a plan",
			),
		).toThrow(
			expect.objectContaining({
				code: "AGENT_SHIM_UNSUPPORTED",
				why: expect.stringContaining("WSL"),
				// The fix line only shows on Windows, so it quotes for cmd.exe and PowerShell.
				fix: `npx @senly/cli ai "add a plan" --agent claude`,
			}),
		);
	});
});

describe("ensureInstalled", () => {
	it("fails with the official install command when the binary isn't on PATH", async () => {
		const empty = await tempDir();
		const error = await captureError(
			ensureInstalled("claude", { PATH: empty }),
		);
		expect(error.code).toBe("AGENT_NOT_INSTALLED");
		expect(error.exit).toBe(1);
		expect(error.message).toBe("Claude Code isn't installed");
		expect(error.fix).toBe("curl -fsSL https://claude.ai/install.sh | bash");
	});

	it.each([
		["codex", "npm install -g @openai/codex"],
		["gemini", "npm install -g @google/gemini-cli"],
		["cursor", "curl https://cursor.com/install -fsS | bash"],
		["copilot", "npm install -g @github/copilot"],
	] as const)("tells you how to install %s", async (agent, fix) => {
		const error = await captureError(
			ensureInstalled(agent, { PATH: await tempDir() }),
		);
		expect(error.fix).toBe(fix);
	});

	it("resolves to the binary's path when it is on PATH", async () => {
		const dir = await tempDir();
		const bin = join(dir, "codex");
		await writeFile(bin, "#!/bin/sh\n");
		await chmod(bin, 0o755);
		await expect(ensureInstalled("codex", { PATH: dir })).resolves.toEqual({
			agent: "codex",
			path: bin,
		});
	});

	it("explains that windsurf has no command-line agent", async () => {
		const error = await captureError(
			ensureInstalled("windsurf", { PATH: await tempDir() }),
		);
		expect(error.code).toBe("AGENT_NO_CLI");
		expect(error.exit).toBe(1);
		expect(error.fix).toBe(`npx @senly/cli ai '<task>' --agent claude`);
	});

	it("names the task in the windsurf fix when it has one", async () => {
		const error = await captureError(
			ensureInstalled("windsurf", { PATH: await tempDir() }, "add a plan"),
		);
		expect(error.fix).toBe(`npx @senly/cli ai 'add a plan' --agent claude`);
	});
});

describe("pickAgent", () => {
	const select = () => {
		throw new Error("should not prompt");
	};

	it("takes --agent over senly.json", async () => {
		await expect(
			pickAgent({
				flag: "gemini",
				saved: ["claude"],
				interactive: true,
				task: "t",
				select,
			}),
		).resolves.toBe("gemini");
	});

	it("rejects an unknown --agent as a usage error", async () => {
		const error = await captureError(
			pickAgent({
				flag: "vim",
				saved: [],
				interactive: true,
				task: "t",
				select,
			}),
		);
		expect(error.exit).toBe(2);
		expect(error.why).toContain("claude, codex, cursor, gemini, copilot");
	});

	it("uses the single agent saved in senly.json", async () => {
		await expect(
			pickAgent({ saved: ["codex"], interactive: false, task: "t", select }),
		).resolves.toBe("codex");
	});

	it("prompts among the saved agents that have a command line", async () => {
		const offered: string[][] = [];
		const agent = await pickAgent({
			saved: ["windsurf", "codex", "claude"],
			interactive: true,
			task: "t",
			select: async (ids) => {
				offered.push([...ids]);
				return "claude";
			},
		});
		expect(agent).toBe("claude");
		expect(offered).toEqual([["codex", "claude"]]);
	});

	it("runs the first saved agent when several are saved and prompts are off", async () => {
		await expect(
			pickAgent({
				saved: ["windsurf", "gemini", "codex"],
				interactive: false,
				task: "t",
				select,
			}),
		).resolves.toBe("gemini");
	});

	it("offers every agent with a command line when only windsurf is saved", async () => {
		const offered: string[][] = [];
		await pickAgent({
			saved: ["windsurf"],
			interactive: true,
			task: "t",
			select: async (ids) => {
				offered.push([...ids]);
				return "codex";
			},
		});
		expect(offered).toEqual([
			["claude", "codex", "cursor", "gemini", "copilot"],
		]);
	});

	it("fails without prompting when nothing is saved and prompts are off", async () => {
		const error = await captureError(
			pickAgent({ saved: [], interactive: false, task: "add a plan", select }),
		);
		expect(error.code).toBe("NO_AGENT");
		expect(error.exit).toBe(2);
		expect(error.fix).toBe(`npx @senly/cli ai 'add a plan' --agent claude`);
	});
});

describe("buildPrompt", () => {
	const loaded: LoadedConfig = {
		path: "/app/src/billing.ts",
		instance: {
			$schema: { kind: "schema", tables: [{}, {}, {}], issues: [] },
			options: { plugins: [{ id: "tunnel" }, { id: "better-auth" }] },
		},
		basePath: "/api/billing",
		baseURL: "http://localhost:3000",
	};

	it("summarises the billing config", () => {
		expect(summarizeConfig(loaded, "/app")).toBe(
			[
				"Billing file: src/billing.ts",
				"Base path: /api/billing",
				"Base URL: http://localhost:3000",
				"Plugins: tunnel, better-auth",
				"Tables: 3",
			].join("\n"),
		);
	});

	it("says when the billing file is missing", () => {
		const missing = new CliError({
			code: "CONFIG_NOT_FOUND",
			message: "Billing config not found",
			why: "Looked for src/billing.ts in /app.",
			fix: "npx @senly/cli init",
		});
		expect(summarizeConfig(missing, "/app")).toBe("Billing file: not found");
	});

	it("says why the billing file fails to load", () => {
		const broken = new CliError({
			code: "CONFIG_LOAD_FAILED",
			message: "Couldn't load src/billing.ts",
			why: "Unexpected token '}'",
			fix: "edit src/billing.ts",
		});
		expect(summarizeConfig(broken, "/app")).toBe(
			"Billing file: fails to load (Couldn't load src/billing.ts: Unexpected token '}')",
		);
	});

	it("counts tables given as a record and says when there are no plugins", () => {
		const summary = summarizeConfig(
			{
				...loaded,
				baseURL: undefined,
				instance: { $schema: { a: {}, b: {} }, options: {} },
			},
			"/app",
		);
		expect(summary).toContain("Plugins: none");
		expect(summary).toContain("Tables: 2");
		expect(summary).not.toContain("Base URL");
	});

	it("puts the task first, then the config summary, rules and skill", () => {
		const prompt = buildPrompt({
			task: "Add a Pro plan",
			config: summarizeConfig(loaded, "/app"),
			rules: "RULES TEXT",
			skill: "SKILL TEXT",
		});
		expect(prompt.startsWith("Add a Pro plan\n")).toBe(true);
		expect(prompt).toContain("Billing file: src/billing.ts");
		expect(prompt).toContain("Tables: 3");
		expect(prompt).toContain("RULES TEXT");
		expect(prompt).toContain("SKILL TEXT");
		expect(prompt.indexOf("Tables: 3")).toBeLessThan(
			prompt.indexOf("RULES TEXT"),
		);
	});

	it("drops the skill's frontmatter", () => {
		const prompt = buildPrompt({
			task: "t",
			config: "c",
			rules: "r",
			skill: "---\nname: senly\n---\n\n# Senly billing\n",
		});
		expect(prompt).not.toContain("name: senly");
		expect(prompt.endsWith("# Senly billing")).toBe(true);
	});
});

describe("billingPathFor", () => {
	const notFound = new CliError({
		code: "CONFIG_NOT_FOUND",
		message: "m",
		why: "w",
		fix: "f",
	});

	it("names the loaded billing file relative to the project", async () => {
		const cwd = await tempDir();
		const loaded: LoadedConfig = {
			path: join(cwd, "lib", "billing.ts"),
			instance: { $schema: {}, options: {} },
			basePath: "/api/billing",
			baseURL: undefined,
		};
		expect(await billingPathFor(loaded, cwd)).toBe("lib/billing.ts");
	});

	it("falls back to the file discovery would pick when loading failed", async () => {
		const cwd = await tempDir();
		await mkdir(join(cwd, "server", "utils"), { recursive: true });
		await writeFile(join(cwd, "server", "utils", "billing.ts"), "");
		expect(await billingPathFor(notFound, cwd)).toBe("server/utils/billing.ts");
	});

	it("has no path when there is no billing file", async () => {
		expect(await billingPathFor(notFound, await tempDir())).toBeUndefined();
	});
});

describe("typeCheckCommand", () => {
	it("prefers the project's own type-check script", async () => {
		const dir = await tempDir();
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({ scripts: { typecheck: "tsc -b" } }),
		);
		await writeFile(join(dir, "tsconfig.json"), "{}");
		await expect(typeCheckCommand(dir, "pnpm")).resolves.toEqual({
			cmd: "pnpm",
			args: ["run", "typecheck"],
		});
	});

	it("falls back to the tsc hoisted above the project", async () => {
		const root = await tempDir();
		const app = join(root, "apps", "web");
		await mkdir(join(root, "node_modules", ".bin"), { recursive: true });
		await mkdir(app, { recursive: true });
		await writeFile(join(root, "node_modules", ".bin", "tsc"), "");
		await writeFile(join(app, "package.json"), "{}");
		await writeFile(join(app, "tsconfig.json"), "{}");
		await expect(typeCheckCommand(app, "npm")).resolves.toEqual({
			cmd: join(root, "node_modules", ".bin", "tsc"),
			args: ["--noEmit"],
		});
	});

	it("returns null for a project without TypeScript", async () => {
		const dir = await tempDir();
		await writeFile(join(dir, "package.json"), "{}");
		await expect(typeCheckCommand(dir, "npm")).resolves.toBeNull();
	});
});
