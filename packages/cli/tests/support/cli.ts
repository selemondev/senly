import { vi } from "vitest";

import type { Prompts } from "../../src/core/prompt";
import type { CliTelemetry } from "../../src/core/telemetry";
import type { Command } from "../../src/framework/command";
import { main, runCli } from "../../src/main";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

export const AMBIENT_ENV = [
	"CI",
	"NO_COLOR",
	"FORCE_COLOR",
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
];

export const silentTelemetry: CliTelemetry = {
	shouldShowNotice: async () => false,
	markNoticeShown: async () => {},
	send: async () => {},
};

export interface CliRun {
	code: number;
	stdout: string;
	stderr: string;
}

export interface RunOptions {
	terminal?: boolean;
	env?: Record<string, string | undefined>;
	prompts?: Prompts;
	telemetry?: CliTelemetry;
	stdinInput?: boolean;
	root?: Command;
}

export const runMain = async (
	argv: string[],
	options: RunOptions = {},
): Promise<CliRun> => {
	const out: string[] = [];
	const err: string[] = [];
	const writeOut = vi
		.spyOn(process.stdout, "write")
		.mockImplementation((chunk) => {
			out.push(String(chunk));
			return true;
		});
	const writeErr = vi
		.spyOn(process.stderr, "write")
		.mockImplementation((chunk) => {
			err.push(String(chunk));
			return true;
		});
	const exit = vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const name of AMBIENT_ENV) delete env[name];
	env.SENLY_RUNTIME = process.versions.bun === undefined ? "node" : "bun";
	for (const [name, value] of Object.entries(options.env ?? {})) {
		if (value === undefined) delete env[name];
		else env[name] = value;
	}
	const terminal = options.terminal === true;
	let code = -1;
	try {
		await runCli(options.root ?? main, argv, {
			telemetry: options.telemetry ?? silentTelemetry,
			welcome: async () => undefined,
			prompts: options.prompts,
			mode: {
				env,
				stdinInput: options.stdinInput,
				stdin: { isTTY: terminal },
				stdout: { isTTY: terminal, columns: 80 },
				stderr: { isTTY: terminal, columns: 80 },
			},
		});
	} catch (error) {
		if (!(error instanceof ExitCalled)) throw error;
		code = error.code;
	} finally {
		writeOut.mockRestore();
		writeErr.mockRestore();
		exit.mockRestore();
	}
	return { code, stdout: out.join(""), stderr: err.join("") };
};

export type PromptAnswer = boolean | string | string[];

export interface Asked {
	kind: keyof Prompts;
	message: string;
}

export interface FakePrompts {
	prompts: Prompts;
	asked: Asked[];
}

export const fakePrompts = (answers: PromptAnswer[] = []): FakePrompts => {
	const asked: Asked[] = [];
	const next = (
		kind: keyof Prompts,
		input: { message: string },
	): PromptAnswer => {
		asked.push({ kind, message: input.message });
		const answer = answers.shift();
		if (answer === undefined) {
			throw new Error(`Unexpected ${kind} prompt: ${input.message}`);
		}
		return answer;
	};
	// SAFETY: tests queue answers of the type each prompt returns.
	const prompts = {
		confirm: async (input) => next("confirm", input),
		select: async (input) => next("select", input),
		autocomplete: async (input) => next("autocomplete", input),
		multiselect: async (input) => next("multiselect", input),
		text: async (input) => next("text", input),
		password: async (input) => next("password", input),
	} as Prompts;
	return { prompts, asked };
};
