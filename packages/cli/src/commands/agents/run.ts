import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, dirname, join, relative, sep } from "node:path";

import { reportCancel, runSignal } from "../../core/abort";
import { discoverConfig, type LoadedConfig } from "../../core/config";
import { canceled, CliError } from "../../core/errors";
import { run, type RunResult, spawnCommand } from "../../core/exec";
import type { Output } from "../../core/output";
import { detectProject, exists, type PackageManager } from "../../core/project";
import { plain } from "../../core/redact";
import { cli, projectFlags, quote } from "../../core/runner";
import { noteRun } from "../../core/telemetry";
import { defineCommand } from "../../framework/command";
import { t } from "../../framework/schema";
import { CHECK_STATUSES, runChecks, TONES } from "../doctor";
import { senlyBlock, senlySkill } from "./block";
import { createTemporaryMcpConfig, sanitizeAgentEnvironment } from "./mcp";
import {
	AGENT_LABELS,
	type AgentId,
	findBillingPath,
	isAgentId,
	readSavedAgents,
} from "./targets";

type HeadlessAgent = Exclude<AgentId, "zed">;

export const HEADLESS_AGENTS: readonly HeadlessAgent[] = [
	"claude",
	"codex",
	"cursor",
	"gemini",
	"copilot",
];

const isHeadless = (agent: AgentId): agent is HeadlessAgent => agent !== "zed";

const BINARIES: Record<HeadlessAgent, string> = {
	claude: "claude",
	codex: "codex",
	cursor: "cursor-agent",
	gemini: "gemini",
	copilot: "copilot",
};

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

export function agentCommand(
	agent: HeadlessAgent,
	prompt: string,
	mcpConfigPath?: string,
): AgentCommand;
export function agentCommand(
	agent: AgentId,
	prompt: string,
	mcpConfigPath?: string,
): AgentCommand | null;
export function agentCommand(
	agent: AgentId,
	prompt: string,
	mcpConfigPath?: string,
): AgentCommand | null {
	switch (agent) {
		case "claude":
			return {
				bin: BINARIES.claude,
				args: [
					"-p",
					prompt,
					"--permission-mode",
					"acceptEdits",
					...(mcpConfigPath !== undefined
						? ["--mcp-config", mcpConfigPath]
						: []),
				],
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
			return { bin: BINARIES.cursor, args: ["-p", "--force", prompt] };
		case "copilot":
			return {
				bin: BINARIES.copilot,
				args: ["-p", prompt, "--allow-tool=write"],
			};
		case "zed":
			return null;
	}
}

interface AgentTask {
	task: string;
	path?: readonly string[];
	flags?: readonly string[];
}

const rerunWith = (
	{ task, path = ["agents", "run"], flags = [] }: AgentTask,
	agent: HeadlessAgent,
	platform: NodeJS.Platform = process.platform,
): string => cli(...path, quote(task, platform), "--agent", agent, ...flags);

const isExecutable = async (path: string): Promise<boolean> => {
	try {
		if (!(await stat(path)).isFile()) return false;
		await access(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
};

const findOnPath = async (
	bin: string,
	env: NodeJS.ProcessEnv,
): Promise<string | null> => {
	const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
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
	path: string;
}

export const ensureInstalled = async (
	agent: AgentId,
	env: NodeJS.ProcessEnv = process.env,
	invocation: AgentTask = { task: "<task>" },
): Promise<InstalledAgent> => {
	if (!isHeadless(agent)) {
		throw new CliError({
			reason: "agent_no_cli",
			message: `Can't run ${AGENT_LABELS[agent]} from the terminal. It runs its agent inside the editor only.`,
			why: "Paste the task there, or pick an agent with a command line.",
			fix: {
				text: "Hand the task to an agent with a command line:",
				command: rerunWith(invocation, "claude"),
			},
		});
	}
	const bin = BINARIES[agent];
	const path = await findOnPath(bin, env);
	if (path !== null) return { agent, path };
	throw new CliError({
		reason: "agent_not_installed",
		message: `Can't run ${AGENT_LABELS[agent]}. It isn't installed.`,
		rows: [["Looked for", `${bin} on the PATH`]],
		fix: {
			text: `Install ${AGENT_LABELS[agent]}, then run:`,
			command: INSTALL[agent],
		},
		data: { agent },
	});
};

export interface AgentLaunch {
	cmd: string;
	args: string[];
	input?: string;
}

const STDIN_TASK = "Do the task described in the input.";
const STDIN_ARGS: Record<HeadlessAgent, string[] | null> = {
	claude: ["-p", STDIN_TASK, "--permission-mode", "acceptEdits"],
	codex: ["exec", "--sandbox", "workspace-write", "-"],
	gemini: ["-p", STDIN_TASK, "--approval-mode", "auto_edit"],
	copilot: ["--allow-tool=write"],
	cursor: null,
};

export const agentLaunch = (
	installed: InstalledAgent,
	prompt: string,
	platform: NodeJS.Platform = process.platform,
	invocation: AgentTask = { task: "<task>" },
	mcpConfigPath?: string,
): AgentLaunch => {
	const { agent, path } = installed;
	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(path)) {
		return {
			cmd: path,
			args: agentCommand(agent, prompt, mcpConfigPath).args,
		};
	}
	const baseArgs = STDIN_ARGS[agent];
	if (baseArgs === null) {
		throw new CliError({
			reason: "agent_shim_unsupported",
			message: `Can't start ${AGENT_LABELS[agent]} from here. It's a script Windows only runs through cmd.exe.`,
			why: `cmd.exe would mangle the prompt, and ${BINARIES[agent]} can't read it from stdin. Run this from WSL, or hand the task to another agent.`,
			rows: [["Script", path]],
			fix: {
				text: "Hand the task to another agent:",
				command: rerunWith(invocation, "claude", platform),
			},
		});
	}
	const args =
		agent === "claude" && mcpConfigPath !== undefined
			? [...baseArgs, "--mcp-config", mcpConfigPath]
			: baseArgs;
	return { cmd: path, args, input: prompt };
};

export const pickAgent = async (
	opts: AgentTask & {
		flag?: string;
		saved: readonly AgentId[];
		interactive: boolean;
		select: (agents: readonly AgentId[]) => Promise<AgentId | null>;
	},
): Promise<AgentId | null> => {
	if (opts.flag !== undefined) {
		const flag = opts.flag.trim();
		if (isAgentId(flag)) return flag;
		throw new CliError({
			reason: "unknown_agent",
			message: `Can't select agent ${plain(flag)}. It isn't a known agent.`,
			rows: [["Agents", HEADLESS_AGENTS.join(", ")]],
			fix: {
				text: "Pick one of them, then run:",
				command: rerunWith(opts, "claude"),
			},
			data: { agent: flag },
		});
	}
	const candidates = opts.saved.filter(isHeadless);
	if (candidates.length === 1) return candidates[0] ?? null;
	if (opts.interactive) {
		return opts.select(candidates.length > 0 ? candidates : HEADLESS_AGENTS);
	}
	const first = candidates[0] ?? opts.saved[0];
	if (first !== undefined) return first;
	throw new CliError({
		reason: "missing_agent",
		message: "Can't run the task. No coding agent is selected.",
		why: "senly.json has no agents and --agent wasn't passed.",
		fix: {
			text: "Pass an agent, then run:",
			command: rerunWith(opts, "claude"),
		},
	});
};

// STRUCTURAL: inspects an opaque user-exported Senly $schema whose shape varies by schema representation.
const countTables = (schema: unknown): number => {
	if (!(schema instanceof Object) || schema instanceof Function) return 0;
	if ("tables" in schema && Array.isArray(schema.tables))
		return schema.tables.length;
	return Object.keys(schema).length;
};

export const summarizeConfig = (
	loaded: LoadedConfig | CliError,
	cwd: string,
): string => {
	if (loaded instanceof CliError) {
		return loaded.reason === "config_not_found"
			? "Billing file: not found"
			: `Billing file: fails to load (${[
					loaded.message,
					...loaded.rows.map(([label, value]) => `${label}: ${value}`),
				].join(" ")})`;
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

export const billingPathFor = async (
	loaded: LoadedConfig | CliError,
	cwd: string,
	config?: string,
): Promise<string | undefined> =>
	loaded instanceof CliError
		? findBillingPath(cwd, config)
		: relative(cwd, loaded.path).split(sep).join("/");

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

export const typeCheckCommand = async (
	cwd: string,
	pm: PackageManager,
): Promise<{ cmd: string; args: string[] } | null> => {
	try {
		const pkg: unknown = JSON.parse(
			await readFile(join(cwd, "package.json"), "utf8"),
		);
		const scripts =
			pkg instanceof Object && !Array.isArray(pkg) && "scripts" in pkg
				? pkg.scripts
				: undefined;
		for (const name of ["check-types", "typecheck", "type-check"]) {
			if (
				scripts instanceof Object &&
				!Array.isArray(scripts) &&
				name in scripts
			)
				return { cmd: pm, args: ["run", name] };
		}
	} catch {}
	if (!(await exists(join(cwd, "tsconfig.json"), "file"))) return null;
	for (let dir = cwd; ; dir = dirname(dir)) {
		const tsc = join(dir, "node_modules", ".bin", "tsc");
		if (await exists(tsc)) return { cmd: tsc, args: ["--noEmit"] };
		if (dirname(dir) === dir) return null;
	}
};

const withProgress = async <T>(
	output: Output,
	label: string,
	task: (onOutput: () => void) => Promise<T>,
): Promise<T> => {
	const spin = output.spinner();
	const signal = runSignal();
	signal.throwIfAborted();
	spin.start(label);
	signal.addEventListener("abort", spin.clear, { once: true });
	try {
		const result = await task(spin.clear);
		await spin.finishCycle();
		signal.throwIfAborted();
		return result;
	} finally {
		signal.removeEventListener("abort", spin.clear);
		spin.clear();
	}
};

const forwarded = (
	cmd: string,
	args: string[],
	opts: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		input?: string;
		stdin: boolean;
		onOutput: () => void;
	},
): Promise<RunResult> => {
	const { promise, resolve, reject } = Promise.withResolvers<RunResult>();
	const child = spawnCommand(cmd, args, {
		cwd: opts.cwd,
		env: opts.env,
		stdio: [
			opts.input !== undefined ? "pipe" : opts.stdin ? "inherit" : "ignore",
			"pipe",
			"pipe",
		],
		signal: runSignal(),
	});
	if (opts.input !== undefined) {
		child.stdin?.on("error", () => {});
		child.stdin?.end(opts.input);
	}
	let stdout = "";
	let stderr = "";
	child.stdout?.once("data", opts.onOutput);
	child.stderr?.once("data", opts.onOutput);
	child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
		stdout += chunk;
		process.stderr.write(chunk);
	});
	child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
		stderr += chunk;
		process.stderr.write(chunk);
	});
	child.on("error", (error: NodeJS.ErrnoException) => {
		reject(
			error.code === "ENOENT"
				? new CliError({
						reason: "command_not_found",
						message: `Couldn't find ${cmd} on the PATH.`,
						fix: { text: `Install ${cmd}, then run the command again.` },
						data: { command: cmd },
					})
				: error,
		);
	});
	child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
	return promise;
};

const showChanges = async (
	cwd: string,
	output: Output,
): Promise<string | null> => {
	const untracked = await run(
		"git",
		["ls-files", "--others", "--exclude-standard", "--full-name", "--", ":/"],
		{ cwd },
	).catch(() => null);
	if (!untracked || untracked.code !== 0) return null;
	const head = await run("git", ["rev-parse", "--verify", "HEAD"], { cwd });
	const diffArgs = [
		"--no-pager",
		"diff",
		head.code === 0 ? "HEAD" : "--cached",
	];
	const diffStat = await run("git", [...diffArgs, "--stat"], { cwd });
	const stat = plain(diffStat.stdout.trimEnd());
	const files = plain(untracked.stdout).split("\n").filter(Boolean);
	const lines = stat ? stat.split("\n") : [];
	const totals = lines.pop();
	const summary = [
		...lines,
		...files.map((file) => `?? ${file}`),
		[
			totals,
			files.length
				? `${files.length} untracked file${files.length === 1 ? "" : "s"}`
				: "",
		]
			.filter(Boolean)
			.join(", "),
	].join("\n");
	if (summary) output.note(summary, "Changes");
	if (stat && !output.json) {
		const diff = await run("git", ["--no-pager", "diff"], { cwd });
		if (diff.stdout) output.info(plain(diff.stdout.trimEnd()));
	}
	return summary;
};

const runAgent = defineCommand({
	name: "run",
	summary: "Hand a billing task to a coding agent",
	args: {
		task: {
			summary: "What the agent should do, in plain words",
			required: true,
		},
	},
	options: {
		agent: {
			type: "string",
			hint: "<NAME>",
			summary: `Run this agent (${HEADLESS_AGENTS.join(", ")}); defaults to the one in senly.json`,
		},
	},
	examples: [
		'npx @senly/cli agents run "add a Pro plan at $20 a month"',
		'npx @senly/cli agents run "add a yearly plan" --agent claude',
	],
	notes: [
		"The agent receives the task, the billing file summary, the Senly rules and the Senly skill.",
		"The agent's output goes to stderr. Doctor and type checks run after it finishes.",
	],
	context: ["billing-file", "project"],
	result: t.object({
		task: t.object({
			agent: t.enum(HEADLESS_AGENTS),
			exitCode: t.integer("Exit code of the agent"),
			changes: t.nullable(
				t.string(
					"Git diff stats and untracked file names, null outside a Git repository",
				),
			),
			checks: t.array(
				t.object({
					id: t.string(),
					status: t.enum(CHECK_STATUSES),
					message: t.string(),
				}),
			),
			typeCheck: t.nullable(t.boolean("Whether the type check passed")),
			output: t.string("Text the agent printed on stdout"),
		}),
		outcome: t.enum(["completed"]),
	}),
	run: async ({ args, options, cwd, output, mode, prompts, path }) => {
		const task = args.task.trim();
		const flags = projectFlags(options);
		if (task === "") {
			throw new CliError({
				reason: "missing_task",
				message: "Can't run the agent. No task is given.",
				fix: {
					text: "Pass the task, then run:",
					command: cli(
						...path,
						quote("add a Pro plan at $20 a month"),
						...flags,
					),
				},
			});
		}

		const invocation = { task, path, flags };
		const picked = await pickAgent({
			...invocation,
			flag: options.agent,
			saved: await readSavedAgents(cwd),
			interactive: mode.interactive,
			select: (agents) =>
				prompts.select<AgentId>({
					option: "--agent",
					hint: "<NAME>",
					rerun: cli(...path, quote(task), ...flags),
					message: "Which agent should do this?",
					options: agents.map((id) => ({ value: id, label: AGENT_LABELS[id] })),
				}),
		});
		if (picked === null) throw canceled("No agent was run.");
		noteRun({ agents: [picked] });
		const installed = await ensureInstalled(picked, process.env, invocation);
		const { agent } = installed;

		const agentEnv = sanitizeAgentEnvironment(process.env);
		const loadConfig = async () => {
			try {
				return await discoverConfig({ cwd, config: options.config });
			} catch (error) {
				if (
					error instanceof CliError &&
					(error.reason === "config_not_found" ||
						error.reason === "invalid_config")
				)
					return error;
				throw error;
			}
		};
		const loaded = mode.interactive
			? await withProgress(output, "Reading billing configuration…", loadConfig)
			: await loadConfig();
		if (mode.interactive) {
			if (loaded instanceof CliError) output.warn(plain(loaded.message));
			else output.success(`Loaded ${plain(relative(cwd, loaded.path))}`);
		}
		const { packageManager } = await detectProject(cwd);
		const billingPath = await billingPathFor(loaded, cwd, options.config);
		const prompt = buildPrompt({
			task,
			config: summarizeConfig(loaded, cwd),
			rules: senlyBlock(packageManager, billingPath),
			skill: await senlySkill(packageManager, billingPath),
		});

		const baseUrl = loaded instanceof CliError ? undefined : loaded.baseURL;
		const mcpHandle =
			agent === "claude"
				? await createTemporaryMcpConfig(packageManager, {
						cwd,
						baseUrl,
						sourceEnv: process.env,
					})
				: null;

		const launch = agentLaunch(
			installed,
			prompt,
			process.platform,
			invocation,
			mcpHandle?.path,
		);

		const name = AGENT_LABELS[agent];
		reportCancel({ state: `Review the project for edits from ${name}.` });
		let agentRun: RunResult;
		try {
			agentRun = await withProgress(output, `${name} is working…`, (onOutput) =>
				forwarded(launch.cmd, launch.args, {
					cwd,
					env: agentEnv,
					stdin: mode.stdin.tty,
					input: launch.input,
					onOutput,
				}),
			);
		} finally {
			await mcpHandle?.cleanup();
		}

		const agentOk = agentRun.code === 0;
		const reportAgent = () => {
			if (agentOk) output.success(`${name} finished`);
			else output.warn(`${name} exited with code ${agentRun.code}`);
		};
		if (mode.interactive) reportAgent();
		const changes = await showChanges(cwd, output);

		const checks = await withProgress(output, "Running the checks…", () =>
			runChecks({ cwd, config: options.config }),
		);
		for (const check of checks) {
			output.rows([[check.id, plain(check.message)]], TONES[check.status]);
		}
		const doctorOk = !checks.some((check) => check.status === "fail");
		const reportDoctor = () => {
			if (doctorOk) output.success("Doctor checks pass");
			else output.warn("Doctor found problems");
		};
		if (mode.interactive) reportDoctor();

		const typeCheck = await typeCheckCommand(cwd, packageManager);
		let typesOk: boolean | null = null;
		if (typeCheck !== null) {
			const result = await withProgress(
				output,
				"Running the type check…",
				(onOutput) =>
					forwarded(typeCheck.cmd, typeCheck.args, {
						cwd,
						env: agentEnv,
						stdin: false,
						onOutput,
					}),
			);
			typesOk = result.code === 0;
			if (typesOk) output.success("Types check");
			else output.warn("Type check failed");
		}

		if (!mode.interactive) reportAgent();
		output.progress(
			changes === null
				? "Not a git repository, so changes aren't listed."
				: changes === ""
					? "No files changed."
					: (changes.split("\n").at(-1)?.trim() ?? ""),
		);
		if (!mode.interactive) reportDoctor();
		if (typesOk === null) output.progress("No type check found.");

		if (!agentOk) {
			throw new CliError({
				reason: "agent_failed",
				message: `Failed to run ${AGENT_LABELS[agent]}. It exited with code ${agentRun.code}.`,
				rows: [
					[
						"Cause",
						plain(
							agentRun.stderr.trim().split("\n").at(-1) ||
								"The agent stopped before finishing the task.",
						),
					],
				],
				fix: { text: "Run it again:", command: rerunWith(invocation, agent) },
				data: { agent, exitCode: agentRun.code },
			});
		}
		if (!doctorOk || typesOk === false) {
			throw new CliError({
				reason: "checks_failed",
				message: `Checks fail after ${AGENT_LABELS[agent]} finished.`,
				rows: [
					["Doctor", doctorOk ? "passes" : "found problems"],
					[
						"Type check",
						typesOk === null ? "skipped" : typesOk ? "passes" : "failed",
					],
				],
				fix: {
					text: "Run the failing check:",
					command:
						doctorOk && typeCheck !== null
							? [typeCheck.cmd, ...typeCheck.args].join(" ")
							: cli("doctor", ...flags),
				},
				data: { agent, doctor: doctorOk, typeCheck: typesOk },
			});
		}

		output.success(
			typesOk === null
				? `${name} finished. Doctor checks pass. Type check skipped.`
				: `${name} finished and the checks pass`,
		);
		return {
			json: {
				task: {
					agent,
					exitCode: agentRun.code,
					changes,
					checks: checks.map((check) => ({
						id: check.id,
						status: check.status,
						message: plain(check.message),
					})),
					typeCheck: typesOk,
					output: plain(agentRun.stdout),
				},
				outcome: "completed",
			},
		};
	},
});

export default runAgent;

export const ai = {
	...runAgent,
	name: "ai",
	examples: [
		'npx @senly/cli ai "Add a Pro plan at KES 2,500 per month"',
		'npx @senly/cli ai "Add a yearly plan" --agent codex',
	],
};
