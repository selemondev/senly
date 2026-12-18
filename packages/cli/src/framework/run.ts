import { resolve } from "node:path";

import pkg from "../../package.json" with { type: "json" };
import { beginRun, cancelError } from "../core/abort";
import { formatDuration } from "../core/duration";
import { type CliError, EXIT, toCliError } from "../core/errors";
import { detectMode, type Mode, type ModeInput } from "../core/mode";
import { createOutput, flushOutput, type Output } from "../core/output";
import { createPrompts, type Prompts } from "../core/prompt";
import {
	currentRuntime,
	describeRuntime,
	execInRuntime,
	REEXEC_ENV,
	type ResolvedRuntime,
	resolveRuntime,
	type RuntimeExec,
	type RuntimeName,
} from "../core/runtime";
import {
	type CliTelemetry,
	defaultTelemetry,
	noteRun,
	takeRunNote,
	telemetryNotice,
} from "../core/telemetry";
import type { firstWelcome } from "../core/welcome";
import {
	type ArgsDef,
	type Command,
	type CommandResult,
	type Context,
	type OptionsDef,
	usesAppRuntime,
} from "./command";
import { describeCommand } from "./describe";
import { renderHelp } from "./help";
import { parseCommand, resolveCommand, unknownCommand } from "./parse";

const SLUG = /^[a-z0-9-]{1,40}$/;
const ERROR_CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_DURATION_MS = 86_400_000;
const ABORT_CLEANUP_GRACE_MS = 2_000;

const finish = async (code: number): Promise<void> => {
	await flushOutput();
	process.exit(code);
};

interface Scan {
	help: boolean;
	version: boolean;
	json: boolean;
	nonInteractive: boolean;
	color: boolean;
	debug: boolean;
}

const scan = (argv: string[]): Scan => {
	const found: Scan = {
		help: false,
		version: false,
		json: false,
		nonInteractive: false,
		color: true,
		debug: false,
	};
	for (const token of argv) {
		if (token === "--") break;
		const switches = /^-[hdvy]+/.exec(token)?.[0];
		if (switches) {
			found.help ||= switches.includes("h");
			found.version ||= switches.includes("v");
			found.debug ||= switches.includes("d");
		} else if (token === "--help") found.help = true;
		else if (token === "--version") found.version = true;
		else if (token === "--json") found.json = true;
		else if (token === "--non-interactive") found.nonInteractive = true;
		else if (token === "--no-color") found.color = false;
		else if (token === "--debug") found.debug = true;
	}
	return found;
};

const helpColumns = (mode: Mode): number =>
	mode.stdout.tty ? mode.stdout.columns : Number.POSITIVE_INFINITY;

interface EmittedDocument {
	warnings?: CommandResult["warnings"];
	next?: CommandResult["next"];
}

const stringOption = (
	value: string | boolean | undefined,
): string | undefined =>
	value === undefined || value === true || value === false ? undefined : value;

const blockWrites = (): void => {
	for (const stream of [process.stdout, process.stderr]) {
		const handle = "_handle" in stream ? stream._handle : undefined;
		if (
			handle instanceof Object &&
			"setBlocking" in handle &&
			handle.setBlocking instanceof Function
		) {
			handle.setBlocking(true);
		}
	}
};

const emit = (output: Output, result: CommandResult): void => {
	const { mode } = output;
	const warnings = result.warnings ?? [];
	if (mode.json) {
		const doc: EmittedDocument = { ...result.json };
		if (warnings.length > 0) doc.warnings = warnings;
		if (result.next !== undefined && result.next.length > 0)
			doc.next = result.next;
		output.document(doc);
		for (const warning of warnings) output.warn(warning.message);
		return;
	}
	for (const warning of warnings) output.warn(warning.message);
	if (result.text !== undefined) output.print(result.text);
	if (mode.interactive && mode.stdout.tty && result.next?.length) {
		output.nextSteps(result.next);
		return;
	}
	for (const step of result.next ?? []) {
		output.command(step.command, `${step.when}:`);
	}
};

export interface RunOptions {
	telemetry?: CliTelemetry;
	welcome?: typeof firstWelcome;
	prompts?: Prompts;
	mode?: Pick<ModeInput, "env" | "stdin" | "stdout" | "stderr" | "stdinInput">;
	runtime?: { current: RuntimeName | null; exec: RuntimeExec };
}

export const runCli = async (
	root: Command,
	argv: string[],
	{
		telemetry = defaultTelemetry,
		welcome,
		prompts,
		mode: terminal,
		runtime,
	}: RunOptions = {},
): Promise<void> => {
	const startedAt = performance.now();
	blockWrites();
	const globals = scan(argv);
	const mode = detectMode({
		json: globals.json,
		nonInteractive: globals.nonInteractive,
		color: globals.color,
		debug: globals.debug,
		...terminal,
	});
	const output = createOutput(mode);
	const lifecycle = beginRun();
	const { signal } = lifecycle.controller;
	const aborted = new Promise<never>((_, reject) => {
		signal.addEventListener(
			"abort",
			() => {
				noteRun({ interrupted: true });
				reject(cancelError(signal));
			},
			{ once: true },
		);
	});
	aborted.catch(() => {});
	takeRunNote();
	let ran: { path: string[]; flags: string[]; cwd?: string } | undefined;
	let failure: CliError | undefined;
	let result: CommandResult | undefined;
	let noticeShown = false;
	try {
		const env = terminal?.env ?? process.env;
		const interactive =
			root.name === "senly" &&
			mode.interactive &&
			mode.stdout.tty &&
			env.TERM !== "dumb";
		const input = prompts ?? createPrompts(mode, signal);
		const showWelcome = async (cwd: string, manager?: string) => {
			const panel = await welcome?.(mode, cwd, env, manager);
			if (panel) {
				output.blank();
				output.progress(panel);
				output.blank();
			}
		};
		let resolved = await resolveCommand(root, argv);
		const guided =
			interactive &&
			!globals.version &&
			!globals.help &&
			!resolved.unknown &&
			!argv.includes("--") &&
			((resolved.cmd.run === undefined &&
				resolved.cmd.commands !== undefined) ||
				(resolved.path[0] === "help" && argv.length === 1));
		if (guided) {
			const { options } = parseCommand(
				resolved.cmd,
				resolved.path,
				resolved.rest,
			);
			const cwd = resolve(stringOption(options.cwd) ?? process.cwd());
			await showWelcome(cwd);
			const { launch } = await import("../core/ui/launcher");
			const action = await launch(
				root,
				input,
				cwd,
				env,
				stringOption(options.config),
				resolved.path[0],
			);
			argv = [...action, ...resolved.rest];
			globals.help = action.includes("--help");
			resolved = await resolveCommand(root, argv);
		}
		const { cmd, path } = resolved;
		if (resolved.unknown !== undefined) {
			throw unknownCommand(path, resolved.unknown, cmd);
		}
		if (globals.version && !globals.help) {
			if (mode.json) output.document({ version: pkg.version });
			else output.print(pkg.version);
			return finish(0);
		}
		if (globals.help || cmd.run === undefined) {
			if (!globals.help) parseCommand(cmd, path, resolved.rest);
			if (mode.json) output.document({ ...describeCommand(cmd, [...path]) });
			else
				output.print(
					renderHelp(cmd, [...path], mode.out, helpColumns(mode)).trimEnd(),
				);
			return finish(0);
		}
		if (path.length > 0) ran = { path, flags: [] };
		const parsed = parseCommand(cmd, path, resolved.rest, interactive);
		if (ran !== undefined) {
			ran = { ...ran, flags: parsed.flags };
		}
		const values = parsed.options;
		const cwdOption = stringOption(values.cwd);
		const cwd = resolve(cwdOption ?? process.cwd());
		if (ran !== undefined) ran.cwd = cwdOption !== undefined ? cwd : undefined;
		if (
			!guided &&
			root.name === "senly" &&
			!["mcp", "completion", "help", "telemetry"].includes(path[0] ?? "") &&
			!env[REEXEC_ENV]
		) {
			await showWelcome(
				path[0] === "init" && parsed.args.dir && !Array.isArray(parsed.args.dir)
					? resolve(cwd, parsed.args.dir)
					: cwd,
				stringOption(values["package-manager"]),
			);
		}
		if (
			!mode.json &&
			path[0] !== "telemetry" &&
			(await telemetry.shouldShowNotice())
		) {
			for (const line of telemetryNotice(mode.interactive).split("\n")) {
				output.progress(line);
			}
			output.blank();
			await telemetry.markNoticeShown();
			noticeShown = true;
		}
		let appRuntime: ResolvedRuntime | null = null;
		if (usesAppRuntime(cmd)) {
			const env = terminal?.env ?? process.env;
			const here = runtime === undefined ? currentRuntime() : runtime.current;
			const inherited = env[REEXEC_ENV];
			if (inherited !== undefined && here !== null) {
				appRuntime = { name: here, source: inherited };
			} else {
				const target = await resolveRuntime({
					flag: stringOption(values.runtime),
					env,
					cwd,
				});
				if (target.name !== here) {
					lifecycle.end();
					return finish(
						await (runtime?.exec ?? execInRuntime)(
							target.name,
							argv,
							target.source,
						),
					);
				}
				appRuntime = target;
			}
		}
		const framed =
			interactive &&
			!["help", "completion", "mcp", "init", "studio", "listen"].includes(
				path[0] ?? "",
			) &&
			path.join(" ") !== "agents run";
		if (framed) output.intro(`Senly · ${path.join(" ")}`);
		if (appRuntime && cmd.runtimeRow !== false)
			output.rows([["Runtime", describeRuntime(appRuntime)]]);
		if (interactive) {
			for (const [name, arg] of Object.entries(cmd.args ?? {})) {
				if (parsed.args[name] === undefined && arg.prompt)
					parsed.args[name] = await arg.prompt(input);
			}
		}
		const context: Context<OptionsDef, ArgsDef> = {
			startedAt,
			// SAFETY: parseCommand builds options from this command's own definitions and includes all GlobalValues.
			options: values as Context<OptionsDef, ArgsDef>["options"],
			args: parsed.args,
			path,
			argv,
			cwd,
			root,
			output,
			mode,
			signal,
			runtime: appRuntime,
			prompts: input,
		};
		const running = Promise.resolve().then(() => cmd.run!(context));
		running.catch(() => {});
		try {
			result = (await Promise.race([running, aborted])) ?? undefined;
		} catch (error) {
			if (signal.aborted) {
				let timer: ReturnType<typeof setTimeout> | undefined;
				await Promise.race([
					running.then(
						() => {},
						() => {},
					),
					new Promise<void>((resolve) => {
						timer = setTimeout(resolve, ABORT_CLEANUP_GRACE_MS);
						timer.unref?.();
					}),
				]);
				if (timer !== undefined) clearTimeout(timer);
			}
			throw error;
		}
		if (result !== undefined) emit(output, result);
		if (framed)
			output.outro(
				`Finished in ${formatDuration(performance.now() - startedAt)}`,
			);
	} catch (error) {
		failure = toCliError(error);
		if (mode.debug && error instanceof Error && error.stack !== undefined) {
			output.debug(error.stack);
		}
		output.fail(failure);
	} finally {
		lifecycle.end();
	}
	await flushOutput();
	const note = takeRunNote();
	if (
		ran !== undefined &&
		!noticeShown &&
		note.interrupted !== true &&
		!(await telemetry.shouldShowNotice())
	) {
		await telemetry.send(
			{
				command: ran.path[0] ?? "",
				subcommand: ran.path[1] ?? null,
				flags: ran.flags.filter((name) => SLUG.test(name)),
				framework: note.framework ?? null,
				database: note.database ?? null,
				redis: note.redis ?? null,
				packageManager: note.packageManager ?? null,
				agents: note.agents ?? [],
				outcome:
					failure === undefined
						? (note.outcome ?? "success")
						: failure.class === "canceled" ||
							  failure.class === "terminated" ||
							  failure.class === "hangup"
							? "cancelled"
							: "failure",
				errorCode:
					failure === undefined
						? null
						: ERROR_CODE.test(failure.reason.toUpperCase())
							? failure.reason.toUpperCase()
							: "INTERNAL_ERROR",
				durationMs: Math.min(
					Math.round(performance.now() - startedAt),
					MAX_DURATION_MS,
				),
			},
			ran.cwd,
		);
	}
	return finish(
		failure?.exit ??
			result?.exit ??
			(note.outcome === "failure" ? EXIT.failure : EXIT.ok),
	);
};
