import { spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "../../core/errors";

export interface ChainProcess {
	readonly pid?: number;
	kill(signal?: NodeJS.Signals | number): boolean;
	once(event: "error", listener: (error: Error) => void): ChainProcess;
	once(
		event: "close",
		listener: (code: number | null, signal: NodeJS.Signals | null) => void,
	): ChainProcess;
	readonly stderrTail?: () => string;
}

export type SpawnChain = (
	binary: string,
	args: readonly string[],
	cwd: string,
) => ChainProcess;

const MAX_STDERR_TAIL_BYTES = 4096;

export const findBinaryOnPath = (
	name: string,
	envPath: string | undefined = process.env.PATH,
	platform: NodeJS.Platform = process.platform,
): string | null => {
	if (!envPath) return null;
	const pathSep = platform === "win32" ? ";" : ":";
	const names = platform === "win32" ? [`${name}.exe`, name] : [name];
	for (const segment of envPath.split(pathSep)) {
		const dir = segment.trim();
		if (dir === "") continue;
		for (const candidateName of names) {
			const candidate = join(dir, candidateName);
			try {
				if (!statSync(candidate).isFile()) continue;
				accessSync(
					candidate,
					platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
				);
				return candidate;
			} catch {
				continue;
			}
		}
	}
	return null;
};

export const spawnChainProcess: SpawnChain = (binary, args, cwd) => {
	const child = spawn(binary, [...args], {
		cwd,
		stdio: ["ignore", "ignore", "pipe"],
	});
	let stderrBuffer = "";
	child.stderr?.setEncoding("utf8");
	child.stderr?.on("data", (chunk: string) => {
		stderrBuffer += chunk;
		if (stderrBuffer.length > MAX_STDERR_TAIL_BYTES) {
			stderrBuffer = stderrBuffer.slice(-MAX_STDERR_TAIL_BYTES);
		}
	});
	child.stderr?.resume();
	return Object.assign(child, {
		stderrTail: () => stderrBuffer.trim(),
	});
};

interface ChildExit {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
}

export interface SupervisedChain {
	readonly exitedBeforeReady: Promise<never>;
	stopAndWait(): Promise<void>;
	runUntilStopped(): Promise<void>;
	release(): void;
}

const describeExit = ({ code, signal }: ChildExit): string =>
	signal ? `signal ${signal}` : `exit ${code ?? 1}`;

export const superviseChain = (input: {
	readonly child: ChainProcess;
	readonly name: string;
	readonly binary: string;
	readonly signal: AbortSignal;
}): SupervisedChain => {
	const { child, name, binary, signal } = input;
	let exited = false;
	let stopping = false;
	const {
		promise: closed,
		resolve,
		reject,
	} = Promise.withResolvers<ChildExit>();
	child.once("error", (error) => {
		exited = true;
		reject(
			new CliError({
				reason: "spawn_failed",
				message: `Failed to start ${name} (${binary}).`,
				why: error.message,
				data: { binary },
			}),
		);
	});
	child.once("close", (code, exitSignal) => {
		exited = true;
		resolve({ code, signal: exitSignal });
	});
	closed.catch(() => {});

	const stop = () => {
		if (exited || stopping) return;
		stopping = true;
		child.kill("SIGINT");
	};
	const stopAndWait = async () => {
		stop();
		if (exited) return;
		const killTimer = setTimeout(() => {
			if (!exited) child.kill("SIGKILL");
		}, 1_500);
		killTimer.unref?.();
		try {
			await closed;
		} catch {
			return;
		} finally {
			clearTimeout(killTimer);
		}
	};
	const exitWhy = (): string | undefined => {
		const tail = child.stderrTail?.();
		return tail && tail !== "" ? tail : undefined;
	};
	const exitError = (exit: ChildExit, when: string) =>
		new CliError({
			reason: "spawn_failed",
			message: `${name} exited ${when} (${describeExit(exit)}).`,
			why: exitWhy(),
			data: { code: exit.code ?? 1, signal: exit.signal },
		});

	signal.addEventListener("abort", stop, { once: true });

	return {
		exitedBeforeReady: closed.then((exit) => {
			throw exitError(exit, "before becoming ready");
		}),
		stopAndWait,
		runUntilStopped: async () => {
			if (!exited && !signal.aborted) {
				const outcome = await Promise.race([
					closed.then((exit) => ({ kind: "exited" as const, exit })),
					once(signal, "abort").then(() => ({ kind: "aborted" as const })),
				]);
				if (outcome.kind === "exited" && !signal.aborted) {
					throw exitError(outcome.exit, "unexpectedly");
				}
			}
			await stopAndWait();
		},
		release: () => signal.removeEventListener("abort", stop),
	};
};
