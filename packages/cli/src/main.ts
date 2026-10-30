import { stripVTControlCharacters } from "node:util";

import {
	type ArgsDef,
	type CommandDef,
	defineCommand,
	runCommand,
	showUsage,
	type SubCommandsDef,
} from "citty";

import pkg from "../package.json" with { type: "json" };
import { CliError, EXIT, toCliError } from "./core/errors";
import { createOutput, flushOutput } from "./core/output";
import { cli } from "./core/runner";
import {
	type CliTelemetry,
	defaultTelemetry,
	takeRunNote,
	telemetryNotice,
} from "./core/telemetry";

// Lazy so `--help` and each command load only what they need. Listed in the order a new user runs them.
const subCommands: SubCommandsDef = {
	init: () => import("./commands/init").then((m) => m.default),
	migrate: () => import("./commands/migrate").then((m) => m.default),
	generate: () => import("./commands/generate").then((m) => m.default),
	doctor: () => import("./commands/doctor").then((m) => m.default),
	listen: () => import("./commands/listen").then((m) => m.default),
	trigger: () => import("./commands/trigger").then((m) => m.default),
	clock: () => import("./commands/clock").then((m) => m.default),
	agents: () => import("./commands/agents").then((m) => m.default),
	ai: () => import("./commands/ai").then((m) => m.default),
	telemetry: () => import("./commands/telemetry").then((m) => m.default),
};

export const main = defineCommand({
	meta: {
		name: cli(),
		version: pkg.version,
		description: "Set up, migrate and debug Senly billing",
	},
	subCommands,
});

// Mirrors citty's Resolvable<T>: a value, a promise, or a (lazy) function returning either.
const resolveValue = async <T>(
	value: T | Promise<T> | (() => T | Promise<T>),
): Promise<T> =>
	// SAFETY: citty never resolves to a function (commands and subcommand maps are objects), so a function here is the lazy form.
	typeof value === "function" ? (value as () => T | Promise<T>)() : value;

const resolveTarget = async (
	root: CommandDef,
	rawArgs: string[],
): Promise<{ cmd: CommandDef; parent?: CommandDef; path: string[] }> => {
	let cmd = root;
	let parent: CommandDef | undefined;
	const path: string[] = [];
	for (const arg of rawArgs) {
		if (arg.startsWith("-")) continue;
		const children = await resolveValue(cmd.subCommands);
		const child = children?.[arg];
		if (child === undefined) break;
		parent = cmd;
		cmd = await resolveValue(child);
		path.push(arg);
	}
	return { cmd, parent, path };
};

const camelCase = (name: string): string =>
	name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

const kebabCase = (name: string): string =>
	name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

type FlagScan = {
	/** Kebab-case names of the defined flags passed, in order, without their values. */
	flags: string[];
	/** The first flag in `rawArgs` that `args` doesn't define, as typed. citty would otherwise ignore it. */
	unknown: string | undefined;
	cwd: string | undefined;
};

const scanFlags = (args: ArgsDef, rawArgs: string[]): FlagScan => {
	const canonical = new Map([
		["help", "help"],
		["h", "help"],
	]);
	const takesValue = new Set<string>();
	for (const [name, def] of Object.entries(args)) {
		if (def.type === "positional") continue;
		const aliases =
			"alias" in def && def.alias !== undefined ? [def.alias].flat() : [];
		for (const alias of [name, ...aliases]) {
			for (const form of [alias, camelCase(alias), kebabCase(alias)]) {
				canonical.set(form, kebabCase(name));
				if (def.type === "boolean")
					canonical.set(`no-${form}`, kebabCase(name));
				else takesValue.add(form);
			}
		}
	}
	const flags = new Set<string>();
	let cwd: string | undefined;
	for (let index = 0; index < rawArgs.length; index++) {
		const arg = rawArgs[index] ?? "";
		if (arg === "--") break;
		if (!arg.startsWith("-") || arg === "-") continue;
		const body = arg.replace(/^--?/, "");
		const equals = body.indexOf("=");
		const flag = equals === -1 ? body : body.slice(0, equals);
		const names = arg.startsWith("--") ? [flag] : [...flag];
		for (const name of names) {
			const known = canonical.get(name);
			if (known === undefined) {
				const unknown = arg.startsWith("--") ? `--${name}` : `-${name}`;
				return { flags: [...flags], unknown, cwd };
			}
			flags.add(known);
		}
		const last = names.at(-1) ?? "";
		// A string flag's value is the next word, even one that starts with a dash.
		const value =
			equals !== -1
				? body.slice(equals + 1)
				: takesValue.has(last)
					? rawArgs[++index]
					: undefined;
		if (canonical.get(last) === "cwd") cwd = value;
	}
	return { flags: [...flags], unknown: undefined, cwd };
};

const SLUG = /^[a-z0-9-]{1,40}$/;
const ERROR_CODE = /^[A-Z0-9_]{1,64}$/;
const MAX_DURATION_MS = 86_400_000;

export const runCli = async (
	root: CommandDef,
	rawArgs: string[],
	{ telemetry = defaultTelemetry }: { telemetry?: CliTelemetry } = {},
): Promise<void> => {
	const startedAt = performance.now();
	// Node writes to pipes asynchronously, so process.exit below would cut off queued output, e.g. a large `--json` result
	// piped into jq. Blocking pipe writes finish before exit; tsc does the same. The handle is Node-internal; Bun has none
	// and relies on flushOutput instead.
	for (const stream of [process.stdout, process.stderr]) {
		const handle = "_handle" in stream ? stream._handle : undefined;
		if (
			typeof handle === "object" &&
			handle !== null &&
			"setBlocking" in handle &&
			typeof handle.setBlocking === "function"
		) {
			handle.setBlocking(true);
		}
	}
	const json = rawArgs.includes("--json");
	const output = createOutput({ json });
	takeRunNote();
	let ran: { path: string[]; flags: string[]; cwd?: string } | undefined;
	let failure: CliError | undefined;
	let noticeShown = false;
	try {
		if (
			rawArgs.length === 0 ||
			rawArgs.includes("--help") ||
			rawArgs.includes("-h")
		) {
			const { cmd, parent } = await resolveTarget(root, rawArgs);
			await showUsage(cmd, parent);
			return;
		}
		if (
			rawArgs.length === 1 &&
			(rawArgs[0] === "--version" || rawArgs[0] === "-v")
		) {
			process.stdout.write(`${pkg.version}\n`);
			return;
		}
		const { cmd, parent, path } = await resolveTarget(root, rawArgs);
		// Commands without `run` only route to subcommands; citty reports anything unknown there.
		const scan =
			cmd.run === undefined
				? undefined
				: scanFlags((await resolveValue(cmd.args)) ?? {}, rawArgs);
		if (path.length > 0)
			ran = { path, flags: scan?.flags ?? [], cwd: scan?.cwd };
		const flag = scan?.unknown;
		if (flag !== undefined) {
			if (!json) await showUsage(cmd, parent);
			throw new CliError({
				code: "UNKNOWN_FLAG",
				message: `Unknown flag ${flag}`,
				why: `${[cli(), ...path].join(" ")} doesn't take ${flag}.`,
				fix: cli(...path, "--help"),
				exit: EXIT.usage,
			});
		}
		if (
			!json &&
			path[0] !== "telemetry" &&
			(await telemetry.shouldShowNotice())
		) {
			process.stderr.write(`${telemetryNotice()}\n\n`);
			await telemetry.markNoticeShown();
			noticeShown = true;
		}
		await runCommand(root, { rawArgs });
	} catch (error) {
		// citty throws a CLIError (not exported) for unknown commands and missing or invalid arguments.
		if (error instanceof Error && error.name === "CLIError") {
			const { cmd, parent, path } = await resolveTarget(root, rawArgs);
			if (!json) await showUsage(cmd, parent);
			failure = new CliError({
				code: "USAGE",
				message: stripVTControlCharacters(error.message),
				why: "The command or its arguments weren't recognised.",
				fix: cli(...path, "--help"),
				exit: EXIT.usage,
			});
		} else {
			failure = toCliError(error);
		}
		output.printError(failure);
	}
	// The user's billing file may open clients (Redis, a database pool) at module scope that keep the event loop alive, so a
	// finished command exits instead of waiting on them, once its output is flushed. Long-running commands never get here.
	await flushOutput();
	const note = takeRunNote();
	// The run that prints the notice sends nothing; an interrupted run exits without waiting on the network.
	if (ran !== undefined && !noticeShown && note.interrupted !== true) {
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
						: failure.code === "CANCELLED"
							? "cancelled"
							: "failure",
				errorCode:
					failure === undefined
						? null
						: ERROR_CODE.test(failure.code)
							? failure.code
							: "UNEXPECTED",
				durationMs: Math.min(
					Math.round(performance.now() - startedAt),
					MAX_DURATION_MS,
				),
			},
			ran.cwd,
		);
	}
	process.exit(
		failure?.exit ?? (note.outcome === "failure" ? EXIT.failure : EXIT.ok),
	);
};
