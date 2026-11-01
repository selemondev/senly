import type { AgentGuidance } from "@senly/core/errors";

import { palette } from "./color";
import { CLI_ERROR_AGENT, type CliErrorCode } from "./error-agents";
import { cli } from "./runner";

export const EXIT = { ok: 0, failure: 1, usage: 2, refused: 3 } as const;

type ErrorExit = 1 | 2 | 3;

type CliErrorInput = {
	message: string;
	why: string;
	fix: string;
	exit?: ErrorExit;
} & (
	| { code: CliErrorCode; agent?: AgentGuidance | undefined }
	| { code: string; agent: AgentGuidance }
);

export class CliError extends Error {
	readonly code: string;
	readonly why: string;
	readonly fix: string;
	readonly exit: ErrorExit;
	readonly agent: AgentGuidance;

	constructor(input: CliErrorInput) {
		super(input.message);
		this.name = "CliError";
		this.code = input.code;
		this.why = input.why;
		this.fix = input.fix;
		this.exit = input.exit ?? EXIT.failure;
		// SAFETY: CliErrorInput only leaves agent out when code is a CliErrorCode.
		this.agent = input.agent ?? CLI_ERROR_AGENT[input.code as CliErrorCode];
	}
}

export const renderError = (
	error: CliError,
	opts: { json: boolean; color?: boolean },
): string => {
	if (opts.json) {
		const { code, message, why, fix, agent } = error;
		return `${JSON.stringify({ ok: false, error: { code, message, why, fix, agent } })}\n`;
	}
	const c = palette(opts.color ?? false);
	return `${c.red(error.message)}\n${error.why}\n${c.dim("fix:")} ${error.fix}`;
};

export const toCliError = (error: unknown): CliError => {
	if (error instanceof CliError) return error;
	const why = error instanceof Error ? error.message : String(error);
	return new CliError({
		code: "UNEXPECTED",
		message: "The command failed (UNEXPECTED)",
		why,
		fix: cli("doctor"),
	});
};
