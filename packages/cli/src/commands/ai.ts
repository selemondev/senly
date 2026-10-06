import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";

import { isCancel, select } from "@clack/prompts";
import { defineCommand } from "citty";

import { discoverConfig, type LoadedConfig } from "../core/config";
import { CliError, EXIT } from "../core/errors";
import { run } from "../core/exec";
import { sharedArgs } from "../core/flags";
import { createOutput, type Output } from "../core/output";
import { detectProject, exists, type PackageManager } from "../core/project";
import { cli, quote } from "../core/runner";
import { senlyBlock, senlySkill } from "./agents/block";
import {
	AGENT_LABELS,
	type AgentId,
	findBillingPath,
	isAgentId,
	readSavedAgents,
} from "./agents/targets";
import { renderChecks, runChecks } from "./doctor";

type HeadlessAgent = Exclude<AgentId, "windsurf">;

/** Agents with a command-line mode, in the order they are offered. */
export const HEADLESS_AGENTS: readonly HeadlessAgent[] = [
	"claude",
	"codex",
	"cursor",
	"gemini",
	"copilot",
];

const isHeadless = (agent: AgentId): agent is HeadlessAgent =>
	agent !== "windsurf";

const BINARIES: Record<HeadlessAgent, string> = {
	claude: "claude",
	codex: "codex",
	// The installer links both `agent` and `cursor-agent`; `agent` is too generic a name to trust on a PATH.
	cursor: "cursor-agent",
	gemini: "gemini",
	copilot: "copilot",
};

// Official install commands for macOS, Linux and WSL.
const INSTALL: Record<HeadlessAgent, string> = {
	claude: "curl -fsSL https://claude.ai/install.sh | bash",
	codex: "npm install -g @openai/codex",
	cursor: "curl https://cursor.com/install -fsS | bash",
	gemini: "npm install -g @google/gemini-cli",
	copilot: "npm install -g @github/copilot",
};

export interface AgentCommand {
	bin: string;
	args: string[];
}

/**
 * The headless invocation for `agent`, allowed to edit files in the project but nothing broader. Null for agents with no
 * command-line mode.
 */
export function agentCommand(
	agent: HeadlessAgent,
	prompt: string,
): AgentCommand;
export function agentCommand(
	agent: AgentId,
	prompt: string,
): AgentCommand | null;
export function agentCommand(
	agent: AgentId,
	prompt: string,
): AgentCommand | null {
	switch (agent) {
		case "claude":
			return {
				bin: BINARIES.claude,
				args: ["-p", prompt, "--permission-mode", "acceptEdits"],
			};
		case "codex":
			return {
				bin: BINARIES.codex,
				args: ["exec", "--sandbox", "workspace-write", prompt],
			};
		case "gemini":
			return {
				bin: BINARIES.gemini,
				args: ["-p", prompt, "--approval-mode", "auto_edit"],
			};
		case "cursor":
			// Without --force, print mode only proposes edits.
			return { bin: BINARIES.cursor, args: ["-p", "--force", prompt] };
		case "copilot":
			return {
				bin: BINARIES.copilot,
				args: ["-p", prompt, "--allow-tool=write"],
			};
		case "windsurf":
			return null;
	}
}

const rerunWith = (
	task: string | undefined,
	agent: HeadlessAgent,
	platform: NodeJS.Platform = process.platform,
): string => cli("ai", quote(task ?? "<task>", platform), "--agent", agent);

const isExecutable = async (path: string): Promise<boolean> => {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
};

/** The first `bin` on `env.PATH`, trying PATHEXT on Windows, or null. */
const findOnPath = async (
	bin: string,
	env: NodeJS.ProcessEnv,
): Promise<string | null> => {
	const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
	// npm puts an extensionless sh script next to each .cmd shim on Windows; Windows can't run it, so require an extension.
	const exts =
		process.platform === "win32"
			? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
			: [""];
	for (const dir of dirs) {
		for (const ext of exts) {
			const path = join(dir, bin + ext);
			if (await isExecutable(path)) return path;
		}
	}
	return null;
};

export interface InstalledAgent {
	agent: HeadlessAgent;
	/** Absolute path of the binary found on PATH. */
	path: string;
}

/** Finds the agent's binary on `env.PATH`; rejects with the official install command when it isn't there. */
export const ensureInstalled = async (
	agent: AgentId,
	env: NodeJS.ProcessEnv = process.env,
	task?: string,
): Promise<InstalledAgent> => {
	if (!isHeadless(agent)) {
		throw new CliError({
			code: "AGENT_NO_CLI",
			message: `${AGENT_LABELS[agent]} can't run from the terminal`,
			why: `${AGENT_LABELS[agent]} runs its agent inside the editor only. Paste the task there, or pick an agent with a command line.`,
			fix: rerunWith(task, "claude"),
		});
	}
	const bin = BINARIES[agent];
	const path = await findOnPath(bin, env);
	if (path !== null) return { agent, path };
	throw new CliError({
		code: "AGENT_NOT_INSTALLED",
		message: `${AGENT_LABELS[agent]} isn't installed`,
		why: `Couldn't find ${bin} on your PATH.`,
		fix: INSTALL[agent],
	});
};

export interface AgentLaunch {
	cmd: string;
	args: string[];
	shell: boolean;
	/** The prompt, sent on stdin when it can't travel as an argument. */
	input?: string;
}

// The prompt is free text (newlines, `|`, `&`, backticks), so it never goes through cmd.exe. Windows only runs .cmd and
// .bat shims through it, so for those the prompt goes on stdin, which each of these CLIs documents reading.
const STDIN_TASK = `"Do the task described in the input."`;
const STDIN_ARGS: Record<HeadlessAgent, string[] | null> = {
	// `cat file | claude -p "query"`: piped input plus the query.
	claude: ["-p", STDIN_TASK, "--permission-mode", "acceptEdits"],
	// `codex exec -` reads the whole prompt from stdin.
	codex: ["exec", "--sandbox", "workspace-write", "-"],
	// -p is appended to the stdin input.
	gemini: ["-p", STDIN_TASK, "--approval-mode", "auto_edit"],
	// A piped prompt runs non-interactively; -p would make it ignore stdin.
	copilot: ["--allow-tool=write"],
	// No documented stdin prompt.
	cursor: null,
};

/** How to start `agent` from the binary at `path` without passing the prompt through a shell. */
export const agentLaunch = (
	installed: InstalledAgent,
	prompt: string,
	platform: NodeJS.Platform = process.platform,
	task?: string,
): AgentLaunch => {
	const { agent, path } = installed;
	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(path)) {
		return { cmd: path, args: agentCommand(agent, prompt).args, shell: false };
	}
	const args = STDIN_ARGS[agent];
	if (args === null) {
		throw new CliError({
			code: "AGENT_SHIM_UNSUPPORTED",
			message: `${AGENT_LABELS[agent]} can't be started safely from here on Windows`,
			// Cursor's Windows installer only ships the .cmd shim, so reinstalling can't help.
			why: `${path} is a script Windows only runs through cmd.exe, which would mangle the prompt, and ${BINARIES[agent]} can't read it from stdin. Run this from WSL, or hand the task to another agent.`,
			fix: rerunWith(task, "claude", platform),
		});
	}
	// cmd.exe gets the command line as one string, so the path is quoted for spaces; Windows paths can't contain `"`.
	return { cmd: `"${path}"`, args, shell: true, input: prompt };
};

/**
 * `--agent` wins, then the agents saved in senly.json. Several saved agents prompt when interactive, otherwise the first
 * saved one runs. Resolves null when the prompt is cancelled.
 */
export const pickAgent = async (opts: {
	flag?: string;
	saved: readonly AgentId[];
	interactive: boolean;
	task: string;
	select: (agents: readonly AgentId[]) => Promise<AgentId | null>;
}): Promise<AgentId | null> => {
	if (opts.flag !== undefined) {
		const flag = opts.flag.trim();
		if (isAgentId(flag)) return flag;
		throw new CliError({
			code: "UNKNOWN_AGENT",
			message: `Unknown agent: ${flag}`,
			why: `--agent takes one of: ${HEADLESS_AGENTS.join(", ")}.`,
			fix: rerunWith(opts.task, "claude"),
			exit: EXIT.usage,
		});
	}
	const candidates = opts.saved.filter(isHeadless);
	if (candidates.length === 1) return candidates[0] ?? null;
	if (opts.interactive) {
		return opts.select(candidates.length > 0 ? candidates : HEADLESS_AGENTS);
	}
	// A saved agent without a command line still gets its explanation from ensureInstalled.
	const first = candidates[0] ?? opts.saved[0];
	if (first !== undefined) return first;
	throw new CliError({
		code: "NO_AGENT",
		message: "No coding agent selected",
		why: "senly.json has no agents and --agent wasn't passed.",
		fix: rerunWith(opts.task, "claude"),
		exit: EXIT.usage,
	});
};

const countTables = (schema: unknown): number => {
	if (typeof schema !== "object" || schema === null) return 0;
	if ("tables" in schema && Array.isArray(schema.tables))
		return schema.tables.length;
	return Object.keys(schema).length;
};

/**
 * The facts about this project's billing setup an agent can't cheaply work out itself. A discovery error still yields a
 * summary: fixing a missing or broken billing file is a task an agent can do.
 */
export const summarizeConfig = (
	loaded: LoadedConfig | CliError,
	cwd: string,
): string => {
	if (loaded instanceof CliError) {
		return loaded.code === "CONFIG_NOT_FOUND"
			? "Billing file: not found"
			: `Billing file: fails to load (${loaded.message}: ${loaded.why})`;
	}
	const plugins = loaded.instance.options.plugins ?? [];
	return [
		`Billing file: ${relative(cwd, loaded.path) || loaded.path}`,
		`Base path: ${loaded.basePath}`,
		...(loaded.baseURL === undefined ? [] : [`Base URL: ${loaded.baseURL}`]),
		`Plugins: ${plugins.length > 0 ? plugins.map((plugin) => plugin.id).join(", ") : "none"}`,
		`Tables: ${countTables(loaded.instance.$schema)}`,
	].join("\n");
};

/** The billing file the rules should name, project-relative POSIX: the loaded one, else the one discovery would pick. */
export const billingPathFor = async (
	loaded: LoadedConfig | CliError,
	cwd: string,
	config?: string,
): Promise<string | undefined> =>
	loaded instanceof CliError
		? findBillingPath(cwd, config)
		: relative(cwd, loaded.path).split(sep).join("/");

/** The task first, so the agent reads what to do before the reference material. */
export const buildPrompt = (opts: {
	task: string;
	config: string;
	rules: string;
	skill: string;
}): string =>
	[
		opts.task.trim(),
		"# Senly context",
		`This project's Senly setup:\n\n${opts.config}`,
		opts.rules.trim(),
		(opts.skill.startsWith("---\n")
			? opts.skill.slice(opts.skill.indexOf("\n---\n", 4) + 5)
			: opts.skill
		).trim(),
	].join("\n\n");

/** How to type-check the project: its own script when it has one, otherwise the local tsc. Null when neither exists. */
export const typeCheckCommand = async (
	cwd: string,
	pm: PackageManager,
): Promise<{ cmd: string; args: string[] } | null> => {
	try {
		const pkg: unknown = JSON.parse(
			await readFile(join(cwd, "package.json"), "utf8"),
		);
		const scripts =
			typeof pkg === "object" && pkg !== null && "scripts" in pkg
				? pkg.scripts
				: undefined;
		for (const name of ["check-types", "typecheck", "type-check"]) {
			if (typeof scripts === "object" && scripts !== null && name in scripts)
				return { cmd: pm, args: ["run", name] };
		}
	} catch {
		// No or unreadable package.json: fall back to tsc.
	}
	if (!(await exists(join(cwd, "tsconfig.json"), "file"))) return null;
	// Walk up so a package inside a monorepo finds the hoisted tsc.
	for (let dir = cwd; ; dir = dirname(dir)) {
		const tsc = join(dir, "node_modules", ".bin", "tsc");
		if (await exists(tsc)) return { cmd: tsc, args: ["--noEmit"] };
		if (dirname(dir) === dir) return null;
	}
};

const isGitRepo = async (cwd: string): Promise<boolean> => {
	try {
		const result = await run("git", ["rev-parse", "--is-inside-work-tree"], {
			cwd,
		});
		return result.code === 0 && result.stdout.trim() === "true";
	} catch {
		return false;
	}
};

const pickInteractively = async (
	agents: readonly AgentId[],
): Promise<AgentId | null> => {
	const picked = await select<AgentId>({
		message: "Which agent should do this?",
		options: agents.map((id) => ({ value: id, label: AGENT_LABELS[id] })),
	});
	return isCancel(picked) ? null : picked;
};

const showChanges = async (
	cwd: string,
	output: Output,
): Promise<string | null> => {
	if (!(await isGitRepo(cwd))) return null;
	const diffStat = await run("git", ["--no-pager", "diff", "--stat"], { cwd });
	const summary = diffStat.stdout.trimEnd();
	if (summary === "") {
		output.step("Changes");
		output.info("No changes to tracked files.");
		return summary;
	}
	output.note(summary, "Changes");
	if (!output.json) {
		await run("git", ["--no-pager", "diff"], { cwd, inherit: true });
	}
	return summary;
};

export default defineCommand({
	meta: {
		name: "ai",
		description: "Hand a billing task to your coding agent, with Senly context",
	},
	args: {
		...sharedArgs,
		task: {
			type: "positional",
			description: "What the agent should do, in plain words",
			required: true,
		},
		agent: {
			type: "string",
			description: `Agent to run (${HEADLESS_AGENTS.join(", ")}). Defaults to the one in senly.json`,
			valueHint: "id",
		},
	},
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		const cwd = resolve(args.cwd ?? process.cwd());
		const task = args.task.trim();
		if (task === "") {
			throw new CliError({
				code: "NO_TASK",
				message: "No task given",
				why: "ai needs a task to hand to the agent.",
				fix: cli("ai", quote("add a Pro plan at $20 a month")),
				exit: EXIT.usage,
			});
		}
		output.intro("Hand a task to your coding agent");
		const interactive =
			!args.json &&
			!args.yes &&
			process.stdin.isTTY === true &&
			process.stdout.isTTY === true;

		const picked = await pickAgent({
			flag: args.agent,
			saved: await readSavedAgents(cwd),
			interactive,
			task,
			select: pickInteractively,
		});
		if (picked === null) {
			output.outro("Nothing run.");
			return;
		}
		const installed = await ensureInstalled(picked, process.env, task);
		const { agent } = installed;

		let loaded: LoadedConfig | CliError;
		try {
			loaded = await discoverConfig({ cwd, config: args.config });
		} catch (error) {
			if (
				!(error instanceof CliError) ||
				(error.code !== "CONFIG_NOT_FOUND" &&
					error.code !== "CONFIG_LOAD_FAILED")
			) {
				throw error;
			}
			loaded = error;
		}
		const { packageManager } = await detectProject(cwd);
		const billingPath = await billingPathFor(loaded, cwd, args.config);
		const prompt = buildPrompt({
			task,
			config: summarizeConfig(loaded, cwd),
			rules: senlyBlock(packageManager, billingPath),
			skill: await senlySkill(packageManager, billingPath),
		});
		const launch = agentLaunch(installed, prompt, process.platform, task);

		output.step(`${AGENT_LABELS[agent]} is working`);
		// --json keeps stdout for the result document, so the agent's output is captured instead of streamed.
		const agentRun = await run(launch.cmd, launch.args, {
			cwd,
			inherit: !args.json,
			shell: launch.shell,
			input: launch.input,
		});

		const changes = await showChanges(cwd, output);

		output.step("Checks");
		const checks = await runChecks({ cwd, config: args.config });
		// In --json, renderChecks prints its own result document; ours already carries the checks.
		if (!output.json) renderChecks(checks, output);
		const doctorOk = !checks.some((check) => check.status === "fail");

		const typeCheck = await typeCheckCommand(cwd, packageManager);
		let typesOk: boolean | null = null;
		if (typeCheck !== null) {
			output.step("Type check");
			const result = await run(typeCheck.cmd, typeCheck.args, {
				cwd,
				inherit: !args.json,
			});
			typesOk = result.code === 0;
			if (typesOk) output.success("Types check");
			else output.warn("Type check failed");
		}

		const agentOk = agentRun.code === 0;
		output.step("Summary");
		if (agentOk) output.success(`${AGENT_LABELS[agent]} finished`);
		else
			output.warn(`${AGENT_LABELS[agent]} exited with code ${agentRun.code}`);
		output.info(
			changes === null
				? "Not a git repository, so changes aren't listed."
				: changes === ""
					? "No tracked files changed."
					: (changes.split("\n").at(-1)?.trim() ?? ""),
		);
		if (doctorOk) output.success("Doctor checks pass");
		else output.warn("Doctor found problems");
		if (typesOk === null) output.info("No type check found.");

		if (!agentOk) {
			throw new CliError({
				code: "AGENT_FAILED",
				message: `${AGENT_LABELS[agent]} exited with code ${agentRun.code}`,
				why:
					agentRun.stderr.trim().split("\n").at(-1) ||
					"The agent stopped before finishing the task.",
				fix: rerunWith(task, agent),
			});
		}
		if (!doctorOk || typesOk === false) {
			throw new CliError({
				code: "CHECKS_FAILED",
				message: "The agent finished, but checks fail",
				why: [
					doctorOk ? null : "Doctor found problems.",
					typesOk === false ? "The type check failed." : null,
				]
					.filter(Boolean)
					.join(" "),
				// Doctor failures are often setup (env vars, database) the agent can't fix, so point at the checks themselves.
				fix:
					doctorOk && typeCheck !== null
						? [typeCheck.cmd, ...typeCheck.args].join(" ")
						: cli("doctor"),
			});
		}

		output.outro(`${AGENT_LABELS[agent]} finished and the checks pass`);
		output.result({
			agent,
			exitCode: agentRun.code,
			changes,
			checks,
			typeCheck: typesOk,
			// Empty unless --json, where the agent's output was captured rather than streamed.
			output: agentRun.stdout,
		});
	},
});
