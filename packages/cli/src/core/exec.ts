import { spawn as nativeSpawn } from "node:child_process";

import crossSpawn from "cross-spawn";

import { runSignal } from "./abort";
import { CliError } from "./errors";

export const spawnCommand =
	process.platform === "win32" ? crossSpawn : nativeSpawn;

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

export const runStdio = (opts: {
	inherit?: boolean;
	input?: string;
}): RunStdio => {
	const output = opts.inherit ? "inherit" : "pipe";
	const input =
		opts.input !== undefined ? "pipe" : opts.inherit ? "inherit" : "ignore";
	return [input, output, output];
};

export const run = (
	cmd: string,
	args: string[],
	opts: {
		cwd: string;
		inherit?: boolean;
		env?: NodeJS.ProcessEnv;
		input?: string;
		shell?: false;
		onOutput?: (chunk: string) => void;
	},
): Promise<RunResult> =>
	new Promise((resolvePromise, reject) => {
		const spawn = opts.shell === false ? nativeSpawn : spawnCommand;
		const child = spawn(cmd, args, {
			cwd: opts.cwd,
			env: opts.env ?? process.env,
			stdio: runStdio(opts),
			signal: runSignal(),
		});
		if (opts.input !== undefined) {
			child.stdin?.on("error", () => {});
			child.stdin?.end(opts.input);
		}
		let stdout = "";
		let stderr = "";
		child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
			stdout += chunk;
			opts.onOutput?.(chunk);
		});
		child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
			stderr += chunk;
			opts.onOutput?.(chunk);
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			reject(
				error.code === "ENOENT"
					? new CliError({
							reason: "command_not_found",
							message: `Couldn't find ${cmd} on the PATH.`,
							fix: { text: `Install ${cmd}, then run the command again.` },
							data: { command: cmd },
						})
					: error,
			);
		});
		child.on("close", (code) =>
			resolvePromise({ code: code ?? 1, stdout, stderr }),
		);
	});
