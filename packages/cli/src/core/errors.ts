import { palette } from "./color";
import { cli } from "./runner";

export const EXIT = { ok: 0, failure: 1, usage: 2, refused: 3 } as const;

type ErrorExit = 1 | 2 | 3;

export class CliError extends Error {
	readonly code: string;
	readonly why: string;
	readonly fix: string;
	readonly exit: ErrorExit;

	constructor(input: {
		code: string;
		message: string;
		why: string;
		fix: string;
		exit?: ErrorExit;
	}) {
		super(input.message);
		this.name = "CliError";
		this.code = input.code;
		this.why = input.why;
		this.fix = input.fix;
		this.exit = input.exit ?? EXIT.failure;
	}
}

export const renderError = (
	error: CliError,
	opts: { json: boolean; color?: boolean },
): string => {
	if (opts.json) {
		const { code, message, why, fix } = error;
		return `${JSON.stringify({ ok: false, error: { code, message, why, fix } })}\n`;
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
