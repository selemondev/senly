import type { Palette } from "../core/color";
import { CLI_DOCS_URL } from "../core/links";
import { cli } from "../core/runner";
import { wrapLine, wrapText } from "../core/wrap";
import {
	type ArgsDef,
	type Command,
	type CommandEntry,
	GLOBAL_OPTIONS,
	HELP_GROUPS,
	type OptionDef,
	type OptionsDef,
	RUNTIME_OPTION,
	usesAppRuntime,
} from "./command";

const INDENT = "  ";
const GAP = 3;

export const optionLabel = (name: string, def: OptionDef): string => {
	const short = def.short === undefined ? "" : `-${def.short}, `;
	if (def.negated === true) return `--no-${name}`;
	const long = def.negatable === true ? `--${name}, --no-${name}` : `--${name}`;
	const hint = def.type === "string" ? ` ${def.hint ?? "<VALUE>"}` : "";
	return `${short}${long}${hint}`;
};

const describeOption = (def: OptionDef): string =>
	def.default === undefined || def.default === false
		? def.summary
		: `${def.summary} (default: ${String(def.default)})`;

const argLabel = (
	name: string,
	required: boolean | undefined,
	variadic: boolean | undefined,
): string => {
	const dots = variadic === true ? "..." : "";
	return required === true ? `<${name}${dots}>` : `[${name}${dots}]`;
};

export const helpTable = (
	rows: [string, string][],
	columns: number,
	minWidth = 0,
): string[] => {
	const width =
		Math.max(minWidth, ...rows.map(([label]) => label.length)) + GAP;
	const room = columns - INDENT.length - width;
	return rows.flatMap(([label, text]) => {
		if (room < 20) {
			return [
				`${INDENT}${label}`,
				...wrapText(text, columns - INDENT.length * 2).map(
					(row) => `${INDENT}${INDENT}${row}`,
				),
			];
		}
		const [first = "", ...rest] = wrapLine(text, room);
		return [
			`${INDENT}${label.padEnd(width)}${first}`.trimEnd(),
			...rest.map((row) => `${INDENT}${" ".repeat(width)}${row}`),
		];
	});
};

const usageLine = (path: string[], cmd: Command): string => {
	const parts = [cli(...path)];
	if (cmd.commands !== undefined)
		parts.push(cmd.run === undefined ? "<command>" : "[command]");
	for (const [name, def] of Object.entries(cmd.args ?? {})) {
		parts.push(argLabel(name, def.required, def.variadic));
	}
	parts.push("[options]");
	return parts.join(" ");
};

const section = (c: Palette, title: string, body: string[]): string[] =>
	body.length === 0 ? [] : ["", c.magenta(title), ...body];

const commandRows = (
	commands: Record<string, CommandEntry>,
	group: string | undefined,
): [string, string][] =>
	Object.entries(commands).flatMap(([name, entry]) =>
		entry.hidden === true || (group !== undefined && entry.group !== group)
			? []
			: [[name, entry.summary] satisfies [string, string]],
	);

export const renderHelp = (
	cmd: Command,
	path: string[],
	c: Palette,
	columns = Number.POSITIVE_INFINITY,
): string => {
	const lines: string[] = [
		...wrapText(cmd.summary, columns),
		"",
		c.magenta("Usage"),
		...wrapLine(`${INDENT}${usageLine(path, cmd)}`, columns, 4),
	];

	if (cmd.commands !== undefined) {
		const grouped = path.length === 0;
		const commands = commandRows(cmd.commands, undefined);
		const minWidth = Math.max(0, ...commands.map(([name]) => name.length));
		const body = grouped
			? HELP_GROUPS.flatMap((group) => {
					const rows = commandRows(cmd.commands ?? {}, group);
					return rows.length === 0
						? []
						: [
								"",
								`${INDENT}${c.bold(group)}`,
								...helpTable(rows, columns, minWidth),
							];
				})
			: helpTable(commands, columns);
		lines.push(...section(c, "Commands", grouped ? body.slice(1) : body));
	}

	const args: ArgsDef = cmd.args ?? {};
	lines.push(
		...section(
			c,
			"Arguments",
			helpTable(
				Object.entries(args).map(([name, def]) => [
					argLabel(name, def.required, def.variadic),
					def.summary,
				]),
				columns,
			),
		),
	);

	const optionDefs: OptionsDef = {};
	if (usesAppRuntime(cmd)) optionDefs.runtime = RUNTIME_OPTION;
	if (cmd.options !== undefined) Object.assign(optionDefs, cmd.options);
	const options = Object.entries(optionDefs)
		.filter(([, def]) => def.hidden !== true)
		.sort(([a], [b]) => a.localeCompare(b));
	lines.push(
		...section(
			c,
			"Options",
			helpTable(
				options.map(([name, def]) => [
					optionLabel(name, def),
					describeOption(def),
				]),
				columns,
			),
		),
	);

	const examples =
		path.length === 0
			? [cli("init"), cli("doctor"), cli("help", "search", "webhook")]
			: (cmd.examples ?? []).map((example) =>
					example.replace(/^npx @senly\/cli(?= |$)/, cli()),
				);
	lines.push(
		...section(
			c,
			"Examples",
			examples.map((example) => INDENT + c.cyan(example)),
		),
	);
	const globals = Object.entries(GLOBAL_OPTIONS).sort(([a], [b]) =>
		a.localeCompare(b),
	);
	lines.push(
		...section(
			c,
			"Global Options",
			helpTable(
				globals.map(([name, def]) => [
					optionLabel(name, def),
					describeOption(def),
				]),
				columns,
			),
		),
	);

	lines.push(
		...section(
			c,
			"Notes",
			(cmd.notes ?? []).flatMap((note) =>
				wrapLine(`${INDENT}${note}`, columns),
			),
		),
	);
	lines.push(...section(c, "Learn more", [`${INDENT}${CLI_DOCS_URL}`]));
	return `${lines.join("\n")}\n`;
};
