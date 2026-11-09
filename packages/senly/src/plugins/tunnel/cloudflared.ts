import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, chmod, constants, mkdir } from "node:fs/promises";
import { arch, homedir, platform } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import { getEnvVar, isTest } from "@senly/std-env";

const READY_PATTERN = /Registered tunnel connection/;
const READY_TIMEOUT_MS = 30_000;
const RESTART_BACKOFF_INITIAL_MS = 1_000;
const RESTART_BACKOFF_MAX_MS = 30_000;

const PLATFORM_ASSETS: Record<string, string> = {
	"linux-arm64": "cloudflared-linux-arm64",
	"linux-arm": "cloudflared-linux-arm",
	"linux-x64": "cloudflared-linux-amd64",
	"darwin-arm64": "cloudflared-darwin-arm64.tgz",
	"darwin-x64": "cloudflared-darwin-amd64.tgz",
	"win32-x64": "cloudflared-windows-amd64.exe",
	"win32-ia32": "cloudflared-windows-386.exe",
};

export type CloudflaredLogger = {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
};

const cacheDir = () => getEnvVar("XDG_CACHE_HOME") ?? `${homedir()}/.cache`;

const binaryCachePath = () => `${cacheDir()}/senly/bin/cloudflared`;

const isExecutable = async (candidate: string): Promise<boolean> => {
	try {
		await access(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
};

const pathCandidates = (): string[] =>
	(getEnvVar("PATH") ?? "")
		.split(":")
		.filter(Boolean)
		.map((dir) => `${dir}/cloudflared`);

const downloadUrl = () => {
	const asset =
		PLATFORM_ASSETS[`${platform()}-${arch()}`] ?? "cloudflared-linux-amd64";
	return `https://github.com/cloudflare/cloudflared/releases/latest/download/${asset}`;
};

const downloadToCache = async (destination: string): Promise<void> => {
	const url = downloadUrl();
	const response = await fetch(url);
	if (!response.ok || !response.body) {
		throw new Error(
			`Failed to download cloudflared from ${url} (${response.status})`,
		);
	}

	await mkdir(`${destination.split("/").slice(0, -1).join("/")}`, {
		recursive: true,
	});
	await pipeline(
		Readable.fromWeb(response.body as never),
		createWriteStream(destination, { mode: 0o700 }),
	);
	await chmod(destination, 0o700);
};

export const resolveCloudflaredBinary = async (): Promise<string> => {
	const explicit = getEnvVar("SENLY_TUNNEL_CLOUDFLARED_PATH");
	if (explicit) {
		if (await isExecutable(explicit)) return explicit;
		throw new Error(
			`SENLY_TUNNEL_CLOUDFLARED_PATH is set but not executable: ${explicit}`,
		);
	}

	for (const candidate of pathCandidates()) {
		if (await isExecutable(candidate)) return candidate;
	}

	const destination = binaryCachePath();
	if (await isExecutable(destination)) return destination;

	if (isTest()) {
		throw new Error(
			"cloudflared not found. Set SENLY_TUNNEL_CLOUDFLARED_PATH or install cloudflared.",
		);
	}

	await downloadToCache(destination);
	return destination;
};

export type ConnectorOutcome = "connected" | "stopped";

export type Connector = {
	ready: Promise<ConnectorOutcome>;
	stop: () => Promise<void>;
};

export type StartConnectorOptions = {
	binary: string;
	token: string;
	origin: string;
	logger?: CloudflaredLogger;
	restart?: boolean;
	readyTimeoutMs?: number;
	onDisconnected?: (retryInMs: number) => void;
	onConnected?: () => void;
	onFailed?: (message: string) => void;
};

export const startConnector = (options: StartConnectorOptions): Connector => {
	const readyTimeoutMs = options.readyTimeoutMs ?? READY_TIMEOUT_MS;
	let child: ChildProcess | null = null;
	let stopping = false;
	let restartCount = 0;

	const spawnChild = (): ChildProcess =>
		spawn(
			options.binary,
			[
				"tunnel",
				"--no-autoupdate",
				"--url",
				options.origin,
				"run",
				"--token",
				options.token,
			],
			{ stdio: ["ignore", "ignore", "pipe"] },
		);

	const awaitReady = (current: ChildProcess): Promise<ConnectorOutcome> => {
		const { promise, resolve, reject } =
			Promise.withResolvers<ConnectorOutcome>();
		const timer = setTimeout(() => {
			cleanup();
			const error = new Error(
				`cloudflared did not register a tunnel connection within ${readyTimeoutMs}ms`,
			);
			options.onFailed?.(error.message);
			reject(error);
		}, readyTimeoutMs);

		const onReady = (chunk: Uint8Array) => {
			if (READY_PATTERN.test(String(chunk))) {
				cleanup();
				restartCount = 0;
				options.onConnected?.();
				resolve("connected");
			}
		};
		const onExit = () => {
			cleanup();
			if (stopping) resolve("stopped");
			else
				reject(new Error("cloudflared exited before registering the tunnel"));
		};
		const cleanup = () => {
			clearTimeout(timer);
			current.stderr?.off("data", onReady);
			current.off("exit", onExit);
		};

		current.stderr?.on("data", onReady);
		current.on("exit", onExit);
		return promise;
	};

	const supervise = () => {
		if (options.restart === false) return;
		child?.on("exit", (code) => {
			if (stopping) return;
			restartCount += 1;
			const delay = Math.min(
				RESTART_BACKOFF_INITIAL_MS * 2 ** (restartCount - 1),
				RESTART_BACKOFF_MAX_MS,
			);
			options.logger?.warn(
				`cloudflared exited (code ${code}); restarting in ${delay}ms`,
			);
			options.onDisconnected?.(delay);
			setTimeout(() => {
				if (stopping) return;
				child = spawnChild();
				child.on("error", (error) =>
					options.logger?.error(`cloudflared spawn failed: ${error.message}`),
				);
				awaitReady(child).catch(() => {});
				supervise();
			}, delay);
		});
	};

	child = spawnChild();
	child.on("error", (error) =>
		options.logger?.error(`cloudflared spawn failed: ${error.message}`),
	);
	supervise();

	const ready = awaitReady(child).catch((error: Error) => {
		options.logger?.error(error.message);
		throw error;
	});

	return {
		ready,
		stop: () => {
			const { promise, resolve } = Promise.withResolvers<void>();
			stopping = true;
			if (!child || child.exitCode !== null) {
				resolve();
				return promise;
			}
			child.on("exit", () => resolve());
			child.kill("SIGTERM");
			return promise;
		},
	};
};
