import { palette, type Palette } from "./color";

export interface TerminalStream {
	isTTY?: boolean;
	columns?: number;
}

export interface ModeInput {
	json: boolean;
	nonInteractive: boolean;
	color: boolean;
	debug: boolean;
	stdinInput?: boolean;
	env?: NodeJS.ProcessEnv;
	stdin?: TerminalStream;
	stdout?: TerminalStream;
	stderr?: TerminalStream;
}

export type NonInteractiveReason =
	| "flag"
	| "json"
	| "ci"
	| "agent"
	| "stdin-input"
	| "no-terminal";

export interface Glyphs {
	ok: string;
	warn: string;
	error: string;
	ask: string;
}

const UNICODE_GLYPHS: Glyphs = { ok: "✓", warn: "!", error: "✗", ask: "?" };
const PLAIN_GLYPHS: Glyphs = { ok: "+", warn: "!", error: "x", ask: "?" };

export interface Mode {
	interactive: boolean;
	reason: NonInteractiveReason | null;
	json: boolean;
	debug: boolean;
	agent: string | null;
	ci: boolean;
	glyphs: Glyphs;
	stdin: { tty: boolean };
	stdout: { tty: boolean; color: boolean; columns: number };
	stderr: { tty: boolean; color: boolean; columns: number; animate: boolean };
	out: Palette;
	err: Palette;
}

const AGENT_VARIABLES = [
	"AI_AGENT",
	"AUGMENT_AGENT",
	"CLAUDECODE",
	"CLAUDE_CODE",
	"CODEX_SANDBOX",
	"CODEX_THREAD_ID",
	"COPILOT_MODEL",
	"CURSOR_AGENT",
	"GEMINI_CLI",
	"OPENCODE",
	"REPL_ID",
] as const;

const DEFAULT_COLUMNS = 80;

const truthy = (value: string | undefined): boolean =>
	value !== undefined && value !== "" && value !== "0" && value !== "false";

export const detectAgent = (env: NodeJS.ProcessEnv): string | null => {
	const named = AGENT_VARIABLES.find((name) => truthy(env[name]));
	return named ?? null;
};

const colorFor = (
	env: NodeJS.ProcessEnv,
	flag: boolean,
	stream: TerminalStream,
): boolean => {
	if (!flag || env.NO_COLOR) return false;
	const force = env.FORCE_COLOR;
	if (force !== undefined) return force !== "0" && force !== "false";
	return stream.isTTY === true && env.TERM !== "dumb";
};

const reasonOf = (
	input: ModeInput,
	env: NodeJS.ProcessEnv,
	agent: string | null,
	stdin: TerminalStream,
	stderr: TerminalStream,
): NonInteractiveReason | null => {
	if (input.nonInteractive) return "flag";
	if (input.json) return "json";
	if (truthy(env.CI)) return "ci";
	if (agent !== null) return "agent";
	if (input.stdinInput === true) return "stdin-input";
	if (stdin.isTTY !== true || stderr.isTTY !== true) return "no-terminal";
	return null;
};

export const detectMode = (input: ModeInput): Mode => {
	const env = input.env ?? process.env;
	const stdin = input.stdin ?? process.stdin;
	const stdout = input.stdout ?? process.stdout;
	const stderr = input.stderr ?? process.stderr;
	const agent = detectAgent(env);
	const reason = reasonOf(input, env, agent, stdin, stderr);
	const outColor = colorFor(env, input.color, stdout);
	const errColor = colorFor(env, input.color, stderr);
	return {
		interactive: reason === null,
		reason,
		json: input.json,
		debug: input.debug,
		agent,
		ci: truthy(env.CI),
		glyphs: env.TERM === "dumb" ? PLAIN_GLYPHS : UNICODE_GLYPHS,
		stdin: { tty: stdin.isTTY === true },
		stdout: {
			tty: stdout.isTTY === true,
			color: outColor,
			columns: stdout.columns || DEFAULT_COLUMNS,
		},
		stderr: {
			tty: stderr.isTTY === true,
			animate: reason === null && env.TERM !== "dumb" && !truthy(env.NO_MOTION),
			color: errColor,
			columns: stderr.columns || DEFAULT_COLUMNS,
		},
		out: palette(outColor),
		err: palette(errColor),
	};
};
