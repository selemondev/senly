import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { set } from "@dotenvx/dotenvx";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	agentCommand,
	agentLaunch,
	billingPathFor,
	buildPrompt,
	ensureInstalled,
	pickAgent,
	summarizeConfig,
	typeCheckCommand,
} from "../../src/commands/agents/run";
import type { LoadedConfig } from "../../src/core/config";
import { CliError } from "../../src/core/errors";
import { useNpxRunner } from "../npx-runner";
import { fakePrompts, runMain } from "../support/cli";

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

	it("has no command for zed", () => {
		expect(agentCommand("zed", "PROMPT")).toBeNull();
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
		});
	});

	it("starts a Windows .exe directly with the prompt as an argument", () => {
		const path = "C:\\Users\\me\\.local\\bin\\claude.exe";
		expect(agentLaunch({ agent: "claude", path }, prompt, "win32")).toEqual({
			cmd: path,
			args: ["-p", prompt, "--permission-mode", "acceptEdits"],
		});
	});

	it.each([
		[
			"claude",
			"claude.cmd",
			[
				"-p",
				"Do the task described in the input.",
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
				"Do the task described in the input.",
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
				cmd: path,
				args,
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
				{ task: "add a plan", path: ["ai"] },
			),
		).toThrow(
			expect.objectContaining({
				reason: "agent_shim_unsupported",
				why: expect.stringContaining("WSL"),
				fix: {
					text: "Hand the task to another agent:",
					command: `npx @senly/cli ai "add a plan" --agent claude`,
				},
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
		expect(error.reason).toBe("agent_not_installed");
		expect(error.exit).toBe(1);
		expect(error.message).toBe("Can't run Claude Code. It isn't installed.");
		expect(error.fix?.command).toBe(
			"curl -fsSL https://claude.ai/install.sh | bash",
		);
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
		expect(error.fix?.command).toBe(fix);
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

	it("explains that zed has no command-line agent", async () => {
		const error = await captureError(
			ensureInstalled("zed", { PATH: await tempDir() }),
		);
		expect(error.reason).toBe("agent_no_cli");
		expect(error.exit).toBe(1);
		expect(error.fix?.command).toBe(
			`npx @senly/cli agents run '<task>' --agent claude`,
		);
	});

	it("names the task in the zed fix when it has one", async () => {
		const error = await captureError(
			ensureInstalled("zed", { PATH: await tempDir() }, { task: "add a plan" }),
		);
		expect(error.fix?.command).toBe(
			`npx @senly/cli agents run 'add a plan' --agent claude`,
		);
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
		expect(error.reason).toBe("unknown_agent");
		expect(error.exit).toBe(2);
		expect(error.rows).toEqual([
			["Agents", "claude, codex, cursor, gemini, copilot"],
		]);
	});

	it("uses the single agent saved in senly.json", async () => {
		await expect(
			pickAgent({ saved: ["codex"], interactive: false, task: "t", select }),
		).resolves.toBe("codex");
	});

	it("prompts among the saved agents that have a command line", async () => {
		const offered: string[][] = [];
		const agent = await pickAgent({
			saved: ["zed", "codex", "claude"],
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
				saved: ["zed", "gemini", "codex"],
				interactive: false,
				task: "t",
				select,
			}),
		).resolves.toBe("gemini");
	});

	it("offers every agent with a command line when only zed is saved", async () => {
		const offered: string[][] = [];
		await pickAgent({
			saved: ["zed"],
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
		expect(error.reason).toBe("missing_agent");
		expect(error.exit).toBe(2);
		expect(error.fix).toEqual({
			text: "Pass an agent, then run:",
			command: `npx @senly/cli agents run 'add a plan' --agent claude`,
		});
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
		envOrigins: {},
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
			reason: "config_not_found",
			message: "Can't find the billing file.",
		});
		expect(summarizeConfig(missing, "/app")).toBe("Billing file: not found");
	});

	it("says why the billing file fails to load", () => {
		const broken = new CliError({
			reason: "invalid_config",
			message: "Can't load src/billing.ts.",
			rows: [["Cause", "Unexpected token '}'"]],
		});
		expect(summarizeConfig(broken, "/app")).toBe(
			"Billing file: fails to load (Can't load src/billing.ts. Cause: Unexpected token '}')",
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
		reason: "config_not_found",
		message: "m",
	});

	it("names the loaded billing file relative to the project", async () => {
		const cwd = await tempDir();
		const loaded: LoadedConfig = {
			path: join(cwd, "lib", "billing.ts"),
			instance: { $schema: {}, options: {} },
			basePath: "/api/billing",
			baseURL: undefined,
			envOrigins: {},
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

describe("agents run", () => {
	const FAKE = (script: string) => `#!/bin/sh\n${script}\n`;

	const withAgent = async (script: string): Promise<string> => {
		const bin = await tempDir();
		const file = join(bin, "claude");
		await writeFile(file, FAKE(script));
		await chmod(file, 0o755);
		vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
		return bin;
	};

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("runs the ai shortcut and clears the loader before agent output", async () => {
		await withAgent('echo "$2" | head -n 1; exit 3');
		const cwd = await tempDir();
		const task = "Add a Pro plan at KES 2,500 per month";
		const { prompts, asked } = fakePrompts(["claude"]);
		const result = await runMain(["ai", task, "--cwd", cwd], {
			terminal: true,
			env: { TERM: "xterm-256color", NO_MOTION: undefined },
			prompts,
		});

		expect(asked).toEqual([
			{ kind: "select", message: "Which agent should do this?" },
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("\u001B[38;5;141m◒");
		expect(result.stderr).toContain("Reading billing configuration…");
		expect(result.stderr).toContain("Claude Code is working…");
		expect(result.stderr).toContain(`\u001B[?25h${task}\n`);
		expect(result.stderr).toContain("Claude Code exited with code 3");
		expect(result.stderr).toContain("Running the checks…");
		expect(result.stderr).not.toContain("finished and the checks pass");
	});

	it("asks for a review when canceled after an agent edit", async () => {
		await withAgent('echo "Pro" > catalog.txt; exec sleep 5');
		const cwd = await tempDir();
		const running = runMain([
			"ai",
			"add a plan",
			"--agent",
			"claude",
			"--cwd",
			cwd,
			"--json",
		]);
		await vi.waitFor(
			async () => {
				expect(await readFile(join(cwd, "catalog.txt"), "utf8")).toBe("Pro\n");
			},
			{ timeout: 3000 },
		);
		process.emit("SIGINT");
		const result = await running;
		expect(result.code).toBe(130);
		expect(JSON.parse(result.stderr)).toMatchObject({
			reason: "canceled",
			message: "Canceled. Review the project for edits from Claude Code.",
		});
	});

	it("sends the agent's output to stderr and keeps stdout empty on failure", async () => {
		await withAgent('echo "agent says hi"; echo "agent broke" >&2; exit 3');
		const cwd = await tempDir();
		const result = await runMain([
			"agents",
			"run",
			"add a plan",
			"--agent",
			"claude",
			"--cwd",
			cwd,
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("agent says hi");
		expect(result.stderr).toContain(
			"Failed to run Claude Code. It exited with code 3.",
		);
		expect(result.stderr).toContain("agent broke");
	});

	it("reports agent_failed and retries the same command in JSON", async () => {
		await withAgent("exit 2");
		const cwd = await tempDir();
		const result = await runMain([
			"ai",
			"add a plan",
			"--agent",
			"claude",
			"--cwd",
			cwd,
			"--json",
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr.trim().split("\n").at(-1) ?? "");
		expect(error).toMatchObject({
			status: "error",
			reason: "agent_failed",
			data: { agent: "claude", exitCode: 2 },
		});
		expect(error.next[0].command).toContain("ai 'add a plan' --agent claude");
	});

	it("fails checks after a clean agent run and keeps the agent's text off stdout", async () => {
		await withAgent('echo "done"');
		const cwd = await tempDir();
		const result = await runMain([
			"agents",
			"run",
			"add a plan",
			"--agent",
			"claude",
			"--cwd",
			cwd,
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("done");
		expect(result.stderr).toContain("Checks fail after Claude Code finished.");
		expect(result.stderr).toMatch(/Type check\s+skipped/);
		const database = result.stderr
			.split("\n")
			.find((line) => /database\s+Skipped/.test(line));
		expect(database).toMatch(/^\s+database\s/);
	});

	it("lists new files by name and respects Git ignores", async () => {
		await withAgent(`git init -q
printf 'private.txt\\n' > .gitignore
echo "staged contents" > staged.txt
git add .gitignore staged.txt
mkdir src
echo "untracked contents" > "src/new plan.ts"
echo "ignored" > private.txt`);
		const cwd = await tempDir();
		const result = await runMain([
			"ai",
			"add a plan",
			"--agent",
			"claude",
			"--cwd",
			cwd,
		]);
		expect(result.stderr).toContain("?? src/new plan.ts");
		expect(result.stderr).toContain("1 untracked file");
		expect(result.stderr).toContain("staged.txt");
		expect(result.stderr).not.toContain("staged contents");
		expect(result.stderr).not.toContain("untracked contents");
		expect(result.stderr).not.toContain("?? private.txt");
	});

	it("starts the agent without the values decrypted from .env", async () => {
		const name = "SENLY_CLI_TEST_AGENT_SECRET";
		await withAgent(`echo "secret=$${name}" >&2`);
		const cwd = await tempDir();
		await writeFile(
			join(cwd, "billing.ts"),
			"export const billing = { $schema: { tables: [] }, options: {} };\n",
		);
		await set(name, "plaintext-secret", {
			path: join(cwd, ".env"),
			envKeysFile: join(cwd, ".env.keys"),
			noArmor: true,
			noNative: true,
		});
		const dotenvx = dirname(
			createRequire(import.meta.url).resolve("@dotenvx/dotenvx/package.json"),
		);
		await mkdir(join(cwd, "node_modules/@dotenvx"), { recursive: true });
		await symlink(dotenvx, join(cwd, "node_modules/@dotenvx/dotenvx"));
		try {
			const result = await runMain([
				"agents",
				"run",
				"add a plan",
				"--agent",
				"claude",
				"--cwd",
				cwd,
			]);
			expect(process.env[name]).toBe("plaintext-secret");
			expect(result.stderr).toContain("secret=\n");
			expect(result.stderr).not.toContain("plaintext-secret");
		} finally {
			delete process.env[name];
		}
	});

	it("names the missing agent binary as agent_not_installed", async () => {
		vi.stubEnv("PATH", await tempDir());
		const result = await runMain([
			"agents",
			"run",
			"add a plan",
			"--agent",
			"claude",
			"--json",
		]);
		expect(result.code).toBe(1);
		expect(result.stdout).toBe("");
		const error = JSON.parse(result.stderr.trim());
		expect(error.reason).toBe("agent_not_installed");
		expect(error.next[0].command).toBe(
			"curl -fsSL https://claude.ai/install.sh | bash",
		);
	});

	it.each(["agents run", "ai"])(
		"%s requires an agent without a terminal or saved default",
		async (command) => {
			const cwd = await tempDir();
			const result = await runMain([
				...command.split(" "),
				"add a plan",
				"--cwd",
				cwd,
				"--config",
				"src/my billing.ts",
				"--json",
			]);
			expect(result.code).toBe(2);
			expect(result.stdout).toBe("");
			expect(JSON.parse(result.stderr.trim())).toMatchObject({
				status: "action_required",
				reason: "missing_agent",
				next: [
					expect.objectContaining({
						command: expect.stringContaining(
							`${command} 'add a plan' --agent claude --cwd ${cwd} --config 'src/my billing.ts'`,
						),
					}),
				],
			});
		},
	);

	it("asks which agent to run in a terminal, naming --agent as the answer", async () => {
		await withAgent("exit 0");
		const cwd = await tempDir();
		await writeFile(
			join(cwd, "senly.json"),
			'{ "agents": ["claude", "codex"] }',
		);
		const { prompts, asked } = fakePrompts(["claude"]);
		await runMain(["agents", "run", "add a plan", "--cwd", cwd], {
			terminal: true,
			prompts,
		});
		expect(asked).toEqual([
			{ kind: "select", message: "Which agent should do this?" },
		]);
	});

	it("exits 2 without a task", async () => {
		const result = await runMain(["agents", "run"]);
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
	});

	it("rejects an unknown option with exit 2 and no stdout", async () => {
		const result = await runMain([
			"agents",
			"run",
			"add a plan",
			"--agnet",
			"claude",
		]);
		expect(result.code).toBe(2);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain("--agnet");
	});
});
