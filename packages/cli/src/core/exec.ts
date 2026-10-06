import { spawn } from "node:child_process";

import { CliError } from "./errors";

export interface RunResult {
	code: number;
	stdout: string;
	stderr: string;
}

type RunStdio = [
	"inherit" | "pipe" | "ignore",
	"inherit" | "pipe",
	"inherit" | "pipe",
];

/**
 * The child's stdio for `run`. `inherit` hands over the terminal, stdin included, so interactive create commands can
 * prompt; `input` always pipes stdin.
 */
export const runStdio = (opts: {
	inherit?: boolean;
	input?: string;
}): RunStdio => {
	const output = opts.inherit ? "inherit" : "pipe";
	const input =
		opts.input !== undefined ? "pipe" : opts.inherit ? "inherit" : "ignore";
	return [input, output, output];
};

/**
 * Runs a command to completion. `inherit` streams it to and from the terminal (stdout/stderr come back empty);
 * otherwise both are captured. `input` is written to the child's stdin. A non-zero exit resolves; only a missing binary
 * rejects.
 */
export const run = (
	cmd: string,
	args: string[],
	opts: {
		cwd: string;
		inherit?: boolean;
		env?: NodeJS.ProcessEnv;
		input?: string;
		/** Defaults to true on Windows only. Node passes args to the shell unquoted, so never combine it with free text. */
		shell?: boolean;
	},
): Promise<RunResult> =>
	// Executor form: Promise.withResolvers needs Node 22, and the CLI supports Node 20.
	new Promise((resolvePromise, reject) => {
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			stdio: runStdio(opts),
			// npx, pnpm and friends are .cmd shims on Windows, which only start through a shell.
			shell: opts.shell ?? process.platform === "win32",
		});
		if (opts.input !== undefined) {
			// A child that exits without reading its input would otherwise surface EPIPE as an unhandled error.
			child.stdin?.on("error", () => {});
			child.stdin?.end(opts.input);
		}
		let stdout = "";
		let stderr = "";
		child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			reject(
				error.code === "ENOENT"
					? new CliError({
							code: "COMMAND_NOT_FOUND",
							message: `${cmd} isn't installed`,
							why: `Couldn't find ${cmd} on your PATH.`,
							fix: `Install ${cmd}, then run the command again`,
						})
					: error,
			);
		});
		child.on("close", (code) =>
			resolvePromise({ code: code ?? 1, stdout, stderr }),
		);
	});
