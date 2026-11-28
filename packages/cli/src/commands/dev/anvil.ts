import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { CliError } from "../../core/errors";
import {
	ANVIL_DEFAULT_HOST,
	ANVIL_DEFAULT_PORT,
	EVM_LOCAL_CHAIN_ID,
} from "./test-usdc";

export const FOUNDRY_INSTALL_URL =
	"https://book.getfoundry.sh/getting-started/installation";

export const DEV_STATE_DIR = ".senly/dev";
export const DEV_STATE_FILE = "anvil-state.json";

export interface DevStatePaths {
	readonly dir: string;
	readonly file: string;
}

export const devStatePath = (cwd: string): DevStatePaths => {
	const dir = join(cwd, DEV_STATE_DIR);
	return { dir, file: join(dir, DEV_STATE_FILE) };
};

export const findAnvilBinary = (
	envPath: string | undefined = process.env.PATH,
	platform: NodeJS.Platform = process.platform,
): string | null => {
	if (!envPath) return null;
	const pathSep = platform === "win32" ? ";" : ":";
	const names = platform === "win32" ? ["anvil.exe", "anvil"] : ["anvil"];
	for (const segment of envPath.split(pathSep)) {
		const dir = segment.trim();
		if (dir === "") continue;
		for (const name of names) {
			const candidate = join(dir, name);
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

export const missingAnvilError = (): CliError =>
	new CliError({
		reason: "command_not_found",
		message: "Couldn't find anvil on PATH.",
		rows: [
			["Binary", "anvil (from Foundry)"],
			["Install", FOUNDRY_INSTALL_URL],
		],
		fix: {
			text: `Install Foundry (${FOUNDRY_INSTALL_URL}) so anvil is on PATH, then run:`,
			command: "npx @senly/cli dev",
		},
		data: { binary: "anvil", installUrl: FOUNDRY_INSTALL_URL },
	});

export const buildAnvilArgs = (input: {
	readonly host?: string;
	readonly port?: number;
	readonly stateFile: string;
}): string[] => [
	"--host",
	input.host ?? ANVIL_DEFAULT_HOST,
	"--port",
	String(input.port ?? ANVIL_DEFAULT_PORT),
	"--chain-id",
	String(EVM_LOCAL_CHAIN_ID),
	"--slots-in-an-epoch",
	"1",
	"--state",
	input.stateFile,
	"--state-interval",
	"5",
];

export const prepareDevState = async (
	cwd: string,
	reset: boolean,
): Promise<DevStatePaths> => {
	const paths = devStatePath(cwd);
	if (reset) {
		await rm(paths.dir, { recursive: true, force: true });
	}
	await mkdir(paths.dir, { recursive: true });
	return paths;
};

export interface AnvilProcess {
	readonly pid?: number;
	kill(signal?: NodeJS.Signals | number): boolean;
	once(event: "error", listener: (error: Error) => void): AnvilProcess;
	once(
		event: "close",
		listener: (code: number | null, signal: NodeJS.Signals | null) => void,
	): AnvilProcess;
	readonly stderrTail?: () => string;
}

const MAX_STDERR_TAIL_BYTES = 4096;

export const spawnAnvil = (
	binary: string,
	args: readonly string[],
	cwd: string,
): AnvilProcess => {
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
