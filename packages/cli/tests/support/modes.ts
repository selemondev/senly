import { vi } from "vitest";

import { canceled } from "../../src/core/errors";
import { detectMode } from "../../src/core/mode";
import { createPrompts, type Prompts } from "../../src/core/prompt";
import type { Command } from "../../src/framework/command";
import { main, runCli } from "../../src/main";
import { AMBIENT_ENV, silentTelemetry } from "./cli";

export interface ModeCase {
	name: string;
	interactive: boolean;
	tty: { stdin: boolean; stdout: boolean; stderr: boolean };
	env: Record<string, string>;
	flags: string[];
}

export const MODES: ModeCase[] = [
	{
		name: "a terminal",
		interactive: true,
		tty: { stdin: true, stdout: true, stderr: true },
		env: {},
		flags: [],
	},
	{
		name: "stdout redirected",
		interactive: true,
		tty: { stdin: true, stdout: false, stderr: true },
		env: {},
		flags: [],
	},
	{
		name: "stdin piped",
		interactive: false,
		tty: { stdin: false, stdout: true, stderr: true },
		env: {},
		flags: [],
	},
	{
		name: "--json",
		interactive: false,
		tty: { stdin: true, stdout: true, stderr: true },
		env: {},
		flags: ["--json"],
	},
	{
		name: "--non-interactive",
		interactive: false,
		tty: { stdin: true, stdout: true, stderr: true },
		env: {},
		flags: ["--non-interactive"],
	},
	{
		name: "CI=1",
		interactive: false,
		tty: { stdin: true, stdout: true, stderr: true },
		env: { CI: "1" },
		flags: [],
	},
	{
		name: "a coding agent",
		interactive: false,
		tty: { stdin: true, stdout: true, stderr: true },
		env: { CLAUDECODE: "1" },
		flags: [],
	},
];

export interface ModeRun {
	code: number;
	stdout: string;
	stderr: string;
	prompted: string[];
}

export interface RunInModeOptions {
	answers?: unknown[];
	env?: Record<string, string | undefined>;
	columns?: number;
	flags?: string[];
	tty?: Partial<ModeCase["tty"]>;
	root?: Command;
}

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

const recordingPrompts = (
	mode: ReturnType<typeof detectMode>,
	answers: unknown[],
	prompted: string[],
): Prompts => {
	const real = createPrompts(mode);
	const next = <T>(message: string): T => {
		prompted.push(message);
		if (answers.length === 0) throw canceled();
		// SAFETY: tests queue answers matching the return type of each prompt in call order.
		return answers.shift() as T;
	};
	return {
		confirm: async (input) =>
			mode.interactive ? next<boolean>(input.message) : real.confirm(input),
		select: async (input) =>
			mode.interactive
				? next<(typeof input.options)[number]["value"]>(input.message)
				: real.select(input),
		autocomplete: async (input) =>
			mode.interactive
				? next<(typeof input.options)[number]["value"]>(input.message)
				: real.autocomplete(input),
		multiselect: async (input) =>
			mode.interactive
				? next<(typeof input.options)[number]["value"][]>(input.message)
				: real.multiselect(input),
		text: async (input) =>
			mode.interactive ? next<string>(input.message) : real.text(input),
		password: async (input) =>
			mode.interactive ? next<string>(input.message) : real.password(input),
	};
};

export const runInMode = async (
	argv: string[],
	mode: ModeCase,
	options: RunInModeOptions = {},
): Promise<ModeRun> => {
	const out: string[] = [];
	const err: string[] = [];
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		out.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		err.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const name of AMBIENT_ENV) delete env[name];
	env.SENLY_RUNTIME = process.versions.bun === undefined ? "node" : "bun";
	env.TERM = "xterm-256color";
	for (const [name, value] of Object.entries({
		...mode.env,
		...options.env,
	})) {
		if (value === undefined) delete env[name];
		else env[name] = value;
	}
	const tty = { ...mode.tty, ...options.tty };
	const columns = options.columns ?? 80;
	const stream = (isTTY: boolean) => ({ isTTY, columns });
	const args = [...argv, ...mode.flags, ...(options.flags ?? [])];
	const terminal = {
		env,
		stdin: stream(tty.stdin),
		stdout: stream(tty.stdout),
		stderr: stream(tty.stderr),
	};
	const prompted: string[] = [];
	const detected = detectMode({
		json: args.includes("--json"),
		nonInteractive: args.includes("--non-interactive"),
		color: !args.includes("--no-color"),
		debug: false,
		...terminal,
	});
	let code = -1;
	try {
		await runCli(options.root ?? main, args, {
			telemetry: silentTelemetry,
			prompts: recordingPrompts(
				detected,
				[...(options.answers ?? [])],
				prompted,
			),
			mode: terminal,
		});
	} catch (error) {
		if (!(error instanceof ExitCalled)) throw error;
		code = error.code;
	} finally {
		vi.restoreAllMocks();
	}
	return { code, stdout: out.join(""), stderr: err.join(""), prompted };
};
