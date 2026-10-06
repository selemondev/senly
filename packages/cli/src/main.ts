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

// Lazy so `--help` and each command load only what they need. Listed in the order a new user runs them.
const subCommands: SubCommandsDef = {
	init: () => import("./commands/init").then((m) => m.default),
	migrate: () => import("./commands/migrate").then((m) => m.default),
	generate: () => import("./commands/generate").then((m) => m.default),
	doctor: () => import("./commands/doctor").then((m) => m.default),
	listen: () => import("./commands/listen").then((m) => m.default),
	trigger: () => import("./commands/trigger").then((m) => m.default),
	agents: () => import("./commands/agents").then((m) => m.default),
	ai: () => import("./commands/ai").then((m) => m.default),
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

/** Follows the command words in `rawArgs` down the tree, for help and usage errors. */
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

/** The first flag in `rawArgs` that `args` doesn't define, as typed. citty would otherwise ignore it. */
const findUnknownFlag = (
	args: ArgsDef,
	rawArgs: string[],
): string | undefined => {
	const known = new Set(["help", "h"]);
	const takesValue = new Set<string>();
	for (const [name, def] of Object.entries(args)) {
		if (def.type === "positional") continue;
		const aliases =
			"alias" in def && def.alias !== undefined ? [def.alias].flat() : [];
		for (const alias of [name, ...aliases]) {
			for (const form of [alias, camelCase(alias), kebabCase(alias)]) {
				known.add(form);
				if (def.type === "boolean") known.add(`no-${form}`);
				else takesValue.add(form);
			}
		}
	}
	for (let index = 0; index < rawArgs.length; index++) {
		const arg = rawArgs[index] ?? "";
		if (arg === "--") return undefined;
		if (!arg.startsWith("-") || arg === "-") continue;
		const [flag = "", value] = arg.replace(/^--?/, "").split("=", 2);
		// `-abc` is three short flags.
		const names = arg.startsWith("--") ? [flag] : [...flag];
		const unknown = names.find((name) => !known.has(name));
		if (unknown !== undefined)
			return arg.startsWith("--") ? `--${unknown}` : `-${unknown}`;
		// A string flag's value is the next word, even one that starts with a dash.
		if (value === undefined && takesValue.has(names.at(-1) ?? "")) index++;
	}
	return undefined;
};

/** Runs the CLI with our exit codes: 2 for usage errors, `CliError.exit` for command failures. */
export const runCli = async (
	root: CommandDef,
	rawArgs: string[],
): Promise<void> => {
	// Node writes to pipes asynchronously, so process.exit (below or in Output.fail) would cut off queued output, e.g. a
	// large `--json` result piped into jq. Blocking pipe writes finish before exit; tsc does the same. The handle is
	// Node-internal; Bun has none and relies on flushOutput instead.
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
		const flag =
			cmd.run === undefined
				? undefined
				: findUnknownFlag((await resolveValue(cmd.args)) ?? {}, rawArgs);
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
		await runCommand(root, { rawArgs });
	} catch (error) {
		// citty throws a CLIError (not exported) for unknown commands and missing or invalid arguments.
		if (error instanceof Error && error.name === "CLIError") {
			const { cmd, parent, path } = await resolveTarget(root, rawArgs);
			if (!json) await showUsage(cmd, parent);
			output.fail(
				new CliError({
					code: "USAGE",
					message: stripVTControlCharacters(error.message),
					why: "The command or its arguments weren't recognised.",
					fix: cli(...path, "--help"),
					exit: EXIT.usage,
				}),
			);
		}
		output.fail(toCliError(error));
	}
	// The user's billing file may open clients (Redis, a database pool) at module scope that keep the event loop alive, so a
	// finished command exits instead of waiting on them, once its output is flushed. Long-running commands never get here.
	await flushOutput();
	process.exit(EXIT.ok);
};
