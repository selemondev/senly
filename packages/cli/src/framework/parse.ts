import { parseArgs } from "node:util";

import { CliError } from "../core/errors";
import { cli } from "../core/runner";
import {
	type ArgsDef,
	type Command,
	GLOBAL_OPTIONS,
	RUNTIME_OPTION,
	usesAppRuntime,
	type OptionsDef,
} from "./command";

export type Value = string | boolean | undefined;

export interface Parsed {
	options: Record<string, Value>;
	args: Record<string, string | string[] | undefined>;
	flags: string[];
}

export interface Resolved {
	cmd: Command;
	path: string[];
	rest: string[];
	unknown: string | undefined;
}

const VALUE_GLOBALS = new Set(
	Object.entries(GLOBAL_OPTIONS).flatMap(([name, def]) =>
		def.type === "string" ? [`--${name}`] : [],
	),
);

interface ParseOptionSpec {
	type: "string" | "boolean";
	short?: string;
}

export const optionsOf = (cmd: Command): OptionsDef => {
	const defs: OptionsDef = {};
	Object.assign(defs, GLOBAL_OPTIONS);
	if (usesAppRuntime(cmd)) defs.runtime = RUNTIME_OPTION;
	if (cmd.options !== undefined) Object.assign(defs, cmd.options);
	return defs;
};

export const helpLine = (path: string[]): string =>
	path[0] === "help" ? cli("help", "--help") : cli("help", ...path);

const distance = (a: string, b: string): number => {
	const row = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		let diagonal = row[0] ?? 0;
		row[0] = i;
		for (let j = 1; j <= b.length; j++) {
			const above = row[j] ?? 0;
			row[j] = Math.min(
				above + 1,
				(row[j - 1] ?? 0) + 1,
				diagonal + (a[i - 1] === b[j - 1] ? 0 : 1),
			);
			diagonal = above;
		}
	}
	return row[b.length] ?? 0;
};

export const closest = (
	input: string,
	candidates: readonly string[],
): string | undefined => {
	const limit = Math.max(1, Math.min(3, Math.floor(input.length / 3)));
	let best: string | undefined;
	let bestDistance = limit + 1;
	for (const candidate of candidates) {
		const gap = distance(input, candidate);
		if (gap < bestDistance) {
			best = candidate;
			bestDistance = gap;
		}
	}
	return best;
};

export const resolveCommand = async (
	root: Command,
	argv: string[],
): Promise<Resolved> => {
	let cmd = root;
	const path: string[] = [];
	const consumed = new Set<number>();
	let unknown: string | undefined;
	for (let index = 0; index < argv.length; index++) {
		const token = argv[index] ?? "";
		if (token === "--") break;
		if (token.startsWith("-") && token !== "-") {
			if (VALUE_GLOBALS.has(token)) index++;
			continue;
		}
		const children = cmd.commands;
		if (children === undefined) break;
		const entry =
			(Object.hasOwn(children, token) ? children[token] : undefined) ??
			Object.values(children).find((child) => child.aliases?.includes(token));
		if (entry === undefined) {
			if (cmd.run === undefined) unknown = token;
			break;
		}
		cmd = await entry.load();
		path.push(cmd.name);
		consumed.add(index);
	}
	return {
		cmd,
		path,
		rest: argv.filter((_, index) => !consumed.has(index)),
		unknown,
	};
};

export const unknownCommand = (
	path: string[],
	unknown: string,
	cmd: Command,
): CliError => {
	const near = closest(
		unknown,
		Object.entries(cmd.commands ?? {}).flatMap(([name, entry]) =>
			entry.hidden === true ? [] : [name, ...(entry.aliases ?? [])],
		),
	);
	return new CliError({
		reason: "unknown_command",
		message: `Unknown command ${unknown} for ${cli(...path)}.`,
		rows: near === undefined ? [] : [["Did you mean", near]],
		fix: { text: "List the commands with:", command: helpLine(path) },
		data: { command: unknown },
	});
};

const usage = (
	path: string[],
	message: string,
	reason: "unknown_option" | "invalid_arguments",
	rows: [string, string][] = [],
): CliError =>
	new CliError({
		reason,
		message,
		rows,
		fix: { text: "See the options with:", command: helpLine(path) },
	});

const optionIn = (message: string): string =>
	/'(--?[\w-]+)/.exec(message)?.[1] ?? "option";

export const parseCommand = (
	cmd: Command,
	path: string[],
	rest: string[],
	deferPrompts = false,
): Parsed => {
	const defs = optionsOf(cmd);
	const spec = Object.fromEntries(
		Object.entries(defs).map<[string, ParseOptionSpec]>(([name, def]) => {
			const entry: ParseOptionSpec = { type: def.type };
			if (def.short !== undefined) entry.short = def.short;
			return [name, entry];
		}),
	);
	const where = cli(...path);
	let parsed: ReturnType<
		typeof parseArgs<{
			options: typeof spec;
			tokens: true;
			allowPositionals: true;
			allowNegative: true;
			strict: true;
		}>
	>;
	try {
		parsed = parseArgs({
			args: rest,
			options: spec,
			allowPositionals: true,
			allowNegative: true,
			strict: true,
			tokens: true,
		});
	} catch (error) {
		const code = error instanceof Error && "code" in error ? error.code : "";
		const message = error instanceof Error ? error.message : String(error);
		const name = optionIn(message);
		if (code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
			const long = name.startsWith("--") ? name.slice(2) : undefined;
			const names = Object.entries(defs).flatMap(([key, def]) =>
				def.hidden === true
					? []
					: def.type === "boolean"
						? [key, `no-${key}`]
						: [key],
			);
			const near = long === undefined ? undefined : closest(long, names);
			throw usage(
				path,
				`Unknown option ${name} for ${where}.`,
				"unknown_option",
				near === undefined ? [] : [["Did you mean", `--${near}`]],
			);
		}
		if (message.includes("does not take an argument")) {
			throw usage(
				path,
				`Option ${name} for ${where} doesn't take a value.`,
				"invalid_arguments",
			);
		}
		throw usage(
			path,
			`Option ${name} for ${where} needs a value.`,
			"invalid_arguments",
		);
	}

	const options: Record<string, Value> = {};
	for (const [name, def] of Object.entries(defs)) {
		const given = parsed.values[name];
		options[name] =
			given ?? (def.type === "boolean" ? (def.default ?? false) : def.default);
	}
	options.color = parsed.values.color ?? true;

	const flags = [
		...new Set(
			parsed.tokens.flatMap((token) =>
				token.kind === "option" ? [token.name] : [],
			),
		),
	];

	const args: Parsed["args"] = {};
	const defsArgs: ArgsDef = cmd.args ?? {};
	const positionals = [...parsed.positionals];
	for (const [name, def] of Object.entries(defsArgs)) {
		if (def.variadic === true) {
			args[name] = positionals.splice(0);
		} else {
			args[name] = positionals.shift();
		}
	}
	if (positionals.length > 0) {
		throw usage(
			path,
			`Unexpected argument ${positionals[0] ?? ""} for ${where}.`,
			"invalid_arguments",
		);
	}
	const missing = [
		...Object.entries(defsArgs).flatMap(([name, def]) =>
			def.required === true &&
			!(deferPrompts && def.prompt && args[name] === undefined) &&
			(args[name] === undefined || args[name]?.length === 0)
				? [`<${name}>`]
				: [],
		),
		...Object.entries(defs).flatMap(([name, def]) =>
			def.required === true && options[name] === undefined ? [`--${name}`] : [],
		),
	];
	if (missing.length > 0) {
		throw usage(
			path,
			`Missing ${missing.join(", ")} for ${where}.`,
			"invalid_arguments",
		);
	}
	return { options, args, flags };
};
