import type { ArgsDef } from "citty";

/** The flags every command accepts. Spread into a command's `args`. */
export const sharedArgs = {
	json: {
		type: "boolean",
		description: "Print machine-readable JSON (no colour, no prompts)",
		default: false,
	},
	yes: {
		type: "boolean",
		alias: "y",
		description: "Accept the defaults without prompting",
		default: false,
	},
	cwd: {
		type: "string",
		description: "Run in this directory instead of the current one",
		valueHint: "dir",
	},
	config: {
		type: "string",
		description: "Path to your billing file (default: src/billing.ts)",
		valueHint: "path",
	},
} as const satisfies ArgsDef;
