import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

export interface SenlyCliResult {
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;
}

/**
 * Runs one `senly` CLI command with `--json` in the project directory and
 * returns its output. The MCP server uses it for work that only the CLI
 * knows how to do, such as `senly trigger` fixtures and `senly migrate
 * --dry-run` plans.
 */
export type SenlyCliRunner = (
	args: readonly string[],
) => Promise<SenlyCliResult>;

const MAXIMUM_OUTPUT_BYTES = 2 * 1024 * 1024;

/** Finds `node_modules/.bin/senly` in the workspace or one of its parents. */
export const findSenlyCliBinary = (
	workspaceDirectory: string,
): string | null => {
	let directory = workspaceDirectory;
	for (;;) {
		const candidate = join(directory, "node_modules", ".bin", "senly");
		if (existsSync(candidate)) {
			return candidate;
		}
		const parent = dirname(directory);
		if (parent === directory) {
			return null;
		}
		directory = parent;
	}
};

export class SenlyCliUnavailableError extends Error {
	public override readonly name = "SenlyCliUnavailableError";
}

export const createSenlyCliRunner = (options: {
	readonly workspaceDirectory: string;
	readonly environment: Readonly<Record<string, string | undefined>>;
	readonly timeoutMs?: number;
}): SenlyCliRunner => {
	const timeoutMs = options.timeoutMs ?? 120_000;
	return (args) => {
		const binary = findSenlyCliBinary(options.workspaceDirectory);
		if (binary === null) {
			return Promise.reject(
				new SenlyCliUnavailableError(
					"The senly CLI is not installed in this project. Add @senly/cli as a dev dependency.",
				),
			);
		}
		return new Promise<SenlyCliResult>((resolve, reject) => {
			const child = spawn(binary, [...args, "--json"], {
				cwd: options.workspaceDirectory,
				env: { ...options.environment, NO_COLOR: "1", CI: "1" },
				stdio: ["ignore", "pipe", "pipe"],
			});
			const decoder = new TextDecoder();
			let stdout = "";
			let stderr = "";
			const append = (current: string, chunk: Uint8Array): string =>
				current.length >= MAXIMUM_OUTPUT_BYTES
					? current
					: current + decoder.decode(chunk, { stream: true });
			child.stdout.on("data", (chunk: Uint8Array) => {
				stdout = append(stdout, chunk);
			});
			child.stderr.on("data", (chunk: Uint8Array) => {
				stderr = append(stderr, chunk);
			});
			const timer = setTimeout(() => {
				child.kill("SIGTERM");
				reject(
					new Error(
						`senly ${args.join(" ")} did not finish within ${timeoutMs} ms.`,
					),
				);
			}, timeoutMs);
			child.on("error", (error) => {
				clearTimeout(timer);
				reject(error);
			});
			child.on("close", (code) => {
				clearTimeout(timer);
				resolve({ exitCode: code ?? 1, stdout, stderr });
			});
		});
	};
};

export type CliJsonValue =
	| string
	| number
	| boolean
	| null
	| readonly CliJsonValue[]
	| { readonly [key: string]: CliJsonValue };

/** Reads the one JSON document a `--json` CLI command prints on stdout. */
export const parseCliJson = (stdout: string): CliJsonValue => {
	const trimmed = stdout.trim();
	if (trimmed === "") {
		return null;
	}
	try {
		// SAFETY: JSON.parse returns a valid JSON value matching CliJsonValue.
		return JSON.parse(trimmed) as CliJsonValue;
	} catch {
		const lastLine = trimmed
			.split("\n")
			.findLast((line) => line.trim().startsWith("{"));
		if (lastLine === undefined) {
			return null;
		}
		try {
			// SAFETY: JSON.parse returns a valid JSON value matching CliJsonValue.
			return JSON.parse(lastLine) as CliJsonValue;
		} catch {
			return null;
		}
	}
};
