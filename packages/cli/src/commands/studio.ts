import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { runSignal } from "../core/abort";
import { discoverConfig } from "../core/config";
import { formatDuration } from "../core/duration";
import { CliError } from "../core/errors";
import { detectProject } from "../core/project";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import { installCommand } from "./init/plan";

const STUDIO_PACKAGE = "@senly/studio";

export interface StudioOptions {
	production?: boolean;
	local?: boolean;
	readOnly: boolean;
	port: number | undefined;
	open: boolean;
}

export interface StudioLaunch {
	cmd: string;
	args: string[];
	cwd: string;
}

export interface StudioDeps {
	locate: (cwd: string) => Promise<string | null>;
	spawner: (launch: StudioLaunch) => Promise<number>;
}

export const studioArguments = (
	billingPath: string,
	options: StudioOptions,
): string[] => [
	billingPath,
	...(options.local ? ["--local"] : []),
	...(options.production ? ["--production"] : []),
	...(options.readOnly ? ["--read-only"] : []),
	...(options.port === undefined ? [] : ["--port", String(options.port)]),
	...(options.open ? [] : ["--no-open"]),
];

const isString = (
	value: string | Record<string, string> | undefined,
): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

export const locateStudio = async (cwd: string): Promise<string | null> => {
	let manifestPath: string;
	try {
		manifestPath = createRequire(join(cwd, "package.json")).resolve(
			`${STUDIO_PACKAGE}/package.json`,
		);
	} catch {
		return null;
	}
	try {
		const manifest: { bin?: string | Record<string, string> } = JSON.parse(
			await readFile(manifestPath, "utf8"),
		);
		const bin = isString(manifest.bin) ? manifest.bin : manifest.bin?.studio;
		return bin === undefined ? null : join(dirname(manifestPath), bin);
	} catch {
		return null;
	}
};

export const spawnStudio = (
	launch: StudioLaunch,
	onReady?: (port: string | undefined) => void,
): Promise<number> => {
	const { promise, resolve, reject } = Promise.withResolvers<number>();
	const child = spawn(launch.cmd, launch.args, {
		cwd: launch.cwd,
		env: process.env,
		stdio: ["inherit", onReady ? "pipe" : 2, "inherit"],
		signal: runSignal(),
	});
	if (child.stdout && onReady) {
		const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
		let ready = false;
		lines.on("line", (line) => {
			process.stderr.write(`${line}\n`);
			if (!ready && line.startsWith("Senly Studio running at ")) {
				ready = true;
				onReady(/[&#]port=(\d+)(?:&|$)/.exec(line)?.[1]);
			}
		});
	}
	child.on("error", (error: NodeJS.ErrnoException) => {
		reject(
			new CliError({
				reason: "spawn_failed",
				message: "Couldn't start Studio.",
				why: error.message,
				data: { command: launch.cmd },
			}),
		);
	});
	child.on("close", (code) => {
		resolve(code ?? 1);
	});
	return promise;
};

export const startStudio = async (
	input: {
		cwd: string;
		config: string | undefined;
		options: StudioOptions;
	},
	deps: StudioDeps = { locate: locateStudio, spawner: spawnStudio },
): Promise<{ path: string; exitCode: number }> => {
	const { cwd, config, options } = input;
	const loaded = await discoverConfig({
		cwd,
		config,
		production: options.production,
	});
	const bin = await deps.locate(cwd);
	if (bin === null) {
		const { packageManager } = await detectProject(cwd);
		throw new CliError({
			reason: "command_not_found",
			message: `Couldn't find ${STUDIO_PACKAGE} in this project.`,
			fix: {
				text: "Install Studio, then run the command again:",
				command: installCommand(packageManager, ["-D", STUDIO_PACKAGE]).join(
					" ",
				),
			},
			data: { command: STUDIO_PACKAGE },
		});
	}
	const exitCode = await deps.spawner({
		cmd: process.execPath,
		args: [bin, ...studioArguments(loaded.path, options)],
		cwd,
	});
	return { path: loaded.path, exitCode };
};

const parsePort = (value: string | undefined): number | undefined => {
	if (value === undefined) return undefined;
	const port = Number(value);
	if (/^\d+$/.test(value) && port >= 1 && port <= 65_535) return port;
	throw new CliError({
		reason: "invalid_arguments",
		message: `Can't use ${value} as a port.`,
		why: "A port is a whole number from 1 to 65535.",
		fix: { text: "Run it again with a valid port, such as --port 4985." },
		data: { port: value },
	});
};

export default defineCommand({
	name: "studio",
	summary: "Open Studio on the billing file",
	group: "Set up",
	options: {
		local: {
			type: "boolean",
			summary:
				"Use loopback pairing even when Studio has a Cloudflare hostname",
		},
		production: {
			type: "boolean",
			summary: "Connect production Studio to its private Cloudflare Worker",
		},
		"read-only": {
			type: "boolean",
			summary: "Refuse every write in Studio",
		},
		port: {
			type: "string",
			hint: "<NUMBER>",
			summary: "Start Studio on this port",
		},
		open: {
			type: "boolean",
			default: true,
			negatable: true,
			summary: "Open the browser",
		},
	},
	examples: [
		"npx @senly/cli studio",
		"npx @senly/cli studio --local",
		"npx @senly/cli studio --production",
		"npx @senly/cli studio --read-only",
		"npx @senly/cli studio --port 4985 --no-open",
		"npx @senly/cli studio --config src/billing.ts",
	],
	notes: [
		"Local pairing requires NODE_ENV=development or dev. Production requires NODE_ENV=production and --production.",
		"Studio runs until it is stopped with Ctrl-C. Its output goes to stderr.",
	],
	context: ["billing-file"],
	result: t.object({
		studio: t.object({
			path: t.string("Billing file Studio opened"),
			exitCode: t.integer("Exit code of Studio"),
		}),
		outcome: t.enum(["stopped", "failed"]),
	}),
	run: async ({ options, cwd, startedAt, output, mode }) => {
		const port = parsePort(options.port);
		if (options.production && options.local)
			throw new CliError({
				reason: "invalid_arguments",
				message: "Choose --local or --production.",
			});
		if (options.production && port !== undefined)
			throw new CliError({
				reason: "invalid_arguments",
				message:
					"Production Studio chooses its own private port. Remove --port.",
			});
		const live = mode.interactive && mode.stdout.tty;
		if (live) output.intro("Senly Studio");
		const { path, exitCode } = await startStudio(
			{
				cwd,
				config: options.config,
				options: {
					readOnly: options["read-only"],
					production: options.production,
					local: options.local,
					port,
					open: options.open,
				},
			},
			live
				? {
						locate: locateStudio,
						spawner: (launch) => {
							output.step(
								options["read-only"]
									? "Starting Studio in read-only mode"
									: "Starting Studio",
							);
							return spawnStudio(launch, (actualPort) => {
								if (actualPort)
									output.rows([
										["Local connector", `http://127.0.0.1:${actualPort}`],
									]);
								output.success(
									`Ready in ${formatDuration(performance.now() - startedAt)}`,
								);
								output.info("Press Ctrl+C to stop Studio.");
							});
						},
					}
				: undefined,
		);
		if (live)
			output.outro(
				exitCode === 0
					? "Studio stopped"
					: `Studio exited with code ${exitCode}`,
			);
		return {
			json: {
				studio: { path, exitCode },
				outcome: exitCode === 0 ? "stopped" : "failed",
			},
			exit: exitCode === 0 ? 0 : 1,
		};
	},
});
