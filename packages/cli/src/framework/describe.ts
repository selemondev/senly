import {
	type ArgsDef,
	type Command,
	GLOBAL_OPTIONS,
	type OptionDef,
	type OptionsDef,
	RUNTIME_OPTION,
	usesAppRuntime,
} from "./command";
import type { JsonSchema } from "./schema";

export interface ArgumentDoc {
	name: string;
	summary: string;
	required: boolean;
	variadic: boolean;
}

export interface OptionDoc {
	name: string;
	short: string | null;
	type: "string" | "boolean";
	hint: string | null;
	default: string | boolean | null;
	negatable: boolean;
	negated: boolean;
	required: boolean;
	summary: string;
}

export interface SubcommandDoc {
	name: string;
	summary: string;
	aliases: string[];
}

export interface CommandDoc {
	path: string[];
	summary: string;
	group: string | null;
	aliases: string[];
	usage: string;
	arguments: ArgumentDoc[];
	options: OptionDoc[];
	commands: SubcommandDoc[];
	examples: string[];
	notes: string[];
	result: JsonSchema | null;
}

export interface HelpDocument {
	globalOptions: OptionDoc[];
	commands: CommandDoc[];
}

const optionDoc = (name: string, def: OptionDef): OptionDoc => ({
	name,
	short: def.short ?? null,
	type: def.type,
	hint: def.type === "string" ? (def.hint ?? "<VALUE>") : null,
	default: def.default ?? null,
	negatable: def.negatable === true,
	negated: def.negated === true,
	required: def.required === true,
	summary: def.summary,
});

const optionDocs = (defs: OptionsDef): OptionDoc[] =>
	Object.entries(defs)
		.filter(([, def]) => def.hidden !== true)
		.map(([name, def]) => optionDoc(name, def))
		.toSorted((a, b) => a.name.localeCompare(b.name));

export const globalOptionDocs = (): OptionDoc[] => optionDocs(GLOBAL_OPTIONS);

const argumentDocs = (args: ArgsDef): ArgumentDoc[] =>
	Object.entries(args).map(([name, def]) => ({
		name,
		summary: def.summary,
		required: def.required === true,
		variadic: def.variadic === true,
	}));

const usageOf = (path: string[], cmd: Command): string => {
	const parts = [...path];
	if (cmd.commands !== undefined)
		parts.push(cmd.run === undefined ? "<command>" : "[command]");
	for (const [name, def] of Object.entries(cmd.args ?? {})) {
		const dots = def.variadic === true ? "..." : "";
		parts.push(def.required === true ? `<${name}${dots}>` : `[${name}${dots}]`);
	}
	parts.push("[options]");
	return parts.join(" ");
};

export const describeCommand = (
	cmd: Command,
	path: string[],
	meta: { group?: string; aliases?: string[] } = {},
): CommandDoc => {
	const options: OptionsDef = {};
	if (usesAppRuntime(cmd)) options.runtime = RUNTIME_OPTION;
	if (cmd.options !== undefined) Object.assign(options, cmd.options);
	return {
		path,
		summary: cmd.summary,
		group: meta.group ?? cmd.group ?? null,
		aliases: meta.aliases ?? [],
		usage: usageOf(path, cmd),
		arguments: argumentDocs(cmd.args ?? {}),
		options: optionDocs(options),
		commands: Object.entries(cmd.commands ?? {})
			.filter(([, entry]) => entry.hidden !== true)
			.map(([name, entry]) => ({
				name,
				summary: entry.summary,
				aliases: entry.aliases ?? [],
			})),
		examples: cmd.examples ?? [],
		notes: cmd.notes ?? [],
		result: cmd.result ?? null,
	};
};

const collect = async (
	cmd: Command,
	path: string[],
	meta: { group?: string; aliases?: string[] },
	into: CommandDoc[],
): Promise<void> => {
	into.push(describeCommand(cmd, path, meta));
	for (const [name, entry] of Object.entries(cmd.commands ?? {})) {
		if (entry.hidden === true) continue;
		const child = await entry.load();
		await collect(
			child,
			[...path, name],
			{ group: entry.group, aliases: entry.aliases },
			into,
		);
	}
};

export const describeAll = async (root: Command): Promise<HelpDocument> => {
	const commands: CommandDoc[] = [];
	for (const [name, entry] of Object.entries(root.commands ?? {})) {
		if (entry.hidden === true) continue;
		await collect(
			await entry.load(),
			[name],
			{ group: entry.group, aliases: entry.aliases },
			commands,
		);
	}
	return { globalOptions: globalOptionDocs(), commands };
};

const WORD = /[a-z0-9]+/g;

const words = (text: string): string[] => text.toLowerCase().match(WORD) ?? [];

export interface SearchHit {
	command: string;
	summary: string;
	score: number;
}

export const searchCommands = (
	document: HelpDocument,
	query: string,
	limit = 10,
): SearchHit[] => {
	const terms = words(query);
	if (terms.length === 0) return [];
	const hits: SearchHit[] = [];
	for (const doc of document.commands) {
		const path = words(doc.path.join(" "));
		const aliases = doc.aliases.flatMap(words);
		const summary = words(doc.summary);
		const detail = [
			...doc.options.flatMap((option) => [
				...words(option.name),
				...words(option.summary),
			]),
			...doc.arguments.flatMap((arg) => [
				...words(arg.name),
				...words(arg.summary),
			]),
			...doc.examples.flatMap(words),
		];
		let score = 0;
		for (const term of terms) {
			if (path.includes(term)) score += 10;
			else if (aliases.includes(term)) score += 6;
			if (summary.includes(term)) score += 4;
			if (detail.includes(term)) score += 1;
		}
		if (score > 0)
			hits.push({ command: doc.path.join(" "), summary: doc.summary, score });
	}
	return hits
		.toSorted((a, b) => b.score - a.score || a.command.localeCompare(b.command))
		.slice(0, limit);
};
