import type { NextStep } from "../core/errors";
import type { Mode } from "../core/mode";
import type { Output } from "../core/output";
import type { Prompts } from "../core/prompt";
import type { ResolvedRuntime } from "../core/runtime";
import type { JsonSchema } from "./schema";

export interface OptionDef {
	type: "string" | "boolean";
	short?: string;
	summary: string;
	hint?: string;
	default?: string | boolean;
	negatable?: boolean;
	negated?: boolean;
	required?: boolean;
	hidden?: boolean;
}

export type OptionsDef = Record<string, OptionDef>;

export interface ArgDef {
	prompt?: (prompts: Prompts) => Promise<string>;
	summary: string;
	required?: boolean;
	variadic?: boolean;
}

export type ArgsDef = Record<string, ArgDef>;

export type ContextKind = "billing-file" | "database" | "app" | "project";

export const HELP_GROUPS = [
	"Set up",
	"Database",
	"Test payments",
	"Coding agents",
	"Settings",
] as const;

export type HelpGroup = (typeof HELP_GROUPS)[number];

export interface GlobalValues {
	help: boolean;
	version: boolean;
	json: boolean;
	cwd: string | undefined;
	config: string | undefined;
	debug: boolean;
	color: boolean;
	"non-interactive": boolean;
}

export type ParsedOptions<O extends OptionsDef> = {
	[K in keyof O]: O[K]["type"] extends "boolean"
		? boolean
		: "boolean" extends O[K]["type"]
			? string | boolean | undefined
			: O[K] extends { required: true }
				? string
				: O[K] extends { default: string }
					? string
					: string | undefined;
};

export type ParsedArgs<A extends ArgsDef> = {
	[K in keyof A]: A[K] extends { variadic: true }
		? string[]
		: A[K] extends { required: true }
			? string
			: boolean extends A[K]["variadic"]
				? string | string[] | undefined
				: string | undefined;
};

export interface Warning {
	reason: string;
	message: string;
}

export interface CommandResult {
	json: object;
	text?: string;
	next?: NextStep[];
	warnings?: Warning[];
	exit?: 0 | 1;
}

export interface Context<O extends OptionsDef, A extends ArgsDef> {
	startedAt: number;
	options: ParsedOptions<O> & GlobalValues;
	args: ParsedArgs<A>;
	path: string[];
	argv: string[];
	cwd: string;
	root: Command;
	output: Output;
	mode: Mode;
	signal: AbortSignal;
	runtime: ResolvedRuntime | null;
	prompts: Prompts;
}

export interface CommandEntry {
	summary: string;
	group?: HelpGroup;
	hidden?: boolean;
	aliases?: string[];
	load: () => Promise<Command>;
}

export interface CommandDef<O extends OptionsDef, A extends ArgsDef> {
	name: string;
	summary: string;
	group?: HelpGroup;
	hidden?: boolean;
	args?: A;
	options?: O;
	examples?: string[];
	notes?: string[];
	context?: ContextKind[];
	runtimeRow?: boolean;
	result?: JsonSchema;
	commands?: Record<string, CommandEntry>;
	run?(ctx: Context<O, A>): Promise<CommandResult | void>;
}

export type Command = CommandDef<OptionsDef, ArgsDef>;

export const defineCommand = <
	const O extends OptionsDef = Record<never, OptionDef>,
	const A extends ArgsDef = Record<never, ArgDef>,
>(
	def: CommandDef<O, A>,
): Command => def;

export const usesAppRuntime = (cmd: Command): boolean =>
	cmd.context?.includes("billing-file") === true;

export const RUNTIME_OPTION: OptionDef = {
	type: "string",
	hint: "<RUNTIME>",
	summary: "Run in node or bun instead of the app's runtime",
};

export const GLOBAL_OPTIONS = {
	help: { type: "boolean", short: "h", summary: "Show help; do no work" },
	version: { type: "boolean", short: "v", summary: "Print the version" },
	json: { type: "boolean", summary: "Print one JSON document on stdout" },
	cwd: { type: "string", hint: "<DIR>", summary: "Working folder" },
	config: { type: "string", hint: "<FILE>", summary: "Billing file" },
	debug: {
		type: "boolean",
		short: "d",
		summary: "Print diagnostics on stderr, secrets removed",
	},
	color: { type: "boolean", negated: true, summary: "Turn color off" },
	"non-interactive": {
		type: "boolean",
		summary: "Never ask; fail and name the missing input",
	},
} as const satisfies OptionsDef;
