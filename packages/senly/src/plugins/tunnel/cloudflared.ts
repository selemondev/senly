import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import {
	access,
	chmod,
	constants,
	mkdir,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { arch, homedir, platform, tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { getEnvVar, isTest } from "@senly/std-env";

import { DARAJA_CALLBACK_PATHS } from "@/core/providers/daraja/callback-paths";

import type { FetchLike } from "./cloudflare";

const READY_PATTERN = /Registered tunnel connection/;
const READY_TIMEOUT_MS = 30_000;
const RESTART_BACKOFF_INITIAL_MS = 1_000;
const RESTART_BACKOFF_MAX_MS = 30_000;

export const CLOUDFLARED_VERSION = "2026.11.0";

export type CloudflaredAsset = { name: string; sha256: string };

export const CLOUDFLARED_ASSETS: Record<string, CloudflaredAsset> = {
	"linux-arm64": {
		name: "cloudflared-linux-arm64",
		sha256: "abe54a006acf9faf2d19ee9d953cb0d0804e92f59c5382a162e57b84d086f56f",
	},
	"linux-arm": {
		name: "cloudflared-linux-arm",
		sha256: "57f6a61df47583ccd5c3507b87964820adccb1f9fd35f311417c7872004dc368",
	},
	"linux-x64": {
		name: "cloudflared-linux-amd64",
		sha256: "51f7c68b57ed7269164075d7e789efce5b59355982f06392deeb037d982a51fd",
	},
	"darwin-arm64": {
		name: "cloudflared-darwin-arm64.tgz",
		sha256: "8c2f90277ef06a6080bb40b964d33f09f1188102f8798f2e344174b6cf41accf",
	},
	"darwin-x64": {
		name: "cloudflared-darwin-amd64.tgz",
		sha256: "8a59d51120cebbe902f0a8d6e1b7a7fd4f9a5bb4dcb3e0f05872483e75e7db6b",
	},
	"win32-x64": {
		name: "cloudflared-windows-amd64.exe",
		sha256: "d5c1d82031da6253dcdcff64c944cd0fe063016edeb2e4fd088075fc9bd52d0a",
	},
	"win32-ia32": {
		name: "cloudflared-windows-386.exe",
		sha256: "dbefbddfe99cf4b6d0fc3bd1b8a7b120d5d207a33e3669b95116f4aa7c130062",
	},
};

export type CloudflaredLogger = {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
};

const cacheDir = () => getEnvVar("XDG_CACHE_HOME") ?? `${homedir()}/.cache`;

const binaryCachePath = () =>
	`${cacheDir()}/senly/bin/cloudflared-${CLOUDFLARED_VERSION}`;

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

const platformAsset = (): CloudflaredAsset => {
	const key = `${platform()}-${arch()}`;
	const asset = CLOUDFLARED_ASSETS[key];
	if (!asset) {
		throw new Error(
			`No pinned cloudflared ${CLOUDFLARED_VERSION} build for ${key}. Install cloudflared yourself and set SENLY_TUNNEL_CLOUDFLARED_PATH.`,
		);
	}
	return asset;
};

const extractFromArchive = async (
	archive: string,
	into: string,
): Promise<string> => {
	await mkdir(into, { recursive: true });
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const tar = spawn("tar", ["-xzf", archive, "-C", into, "cloudflared"], {
		stdio: "ignore",
	});
	tar.on("error", reject);
	tar.on("exit", (code) =>
		code === 0
			? resolve()
			: reject(new Error(`Extracting ${archive} failed (tar exit ${code})`)),
	);
	await promise;
	return `${into}/cloudflared`;
};

export type DownloadCloudflaredOptions = {
	asset?: CloudflaredAsset;
	fetch?: FetchLike;
};

export const downloadCloudflared = async (
	destination: string,
	options: DownloadCloudflaredOptions = {},
): Promise<void> => {
	const asset = options.asset ?? platformAsset();
	const url = `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${asset.name}`;
	const response = await (options.fetch ?? fetch)(url);
	if (!response.ok) {
		throw new Error(
			`Failed to download cloudflared from ${url} (${response.status})`,
		);
	}

	const bytes = new Uint8Array(await response.arrayBuffer());
	const actual = createHash("sha256").update(bytes).digest("hex");
	if (actual !== asset.sha256) {
		throw new Error(
			`cloudflared SHA-256 mismatch for ${asset.name} ${CLOUDFLARED_VERSION}: expected ${asset.sha256}, got ${actual}. The download was discarded.`,
		);
	}

	const directory = dirname(destination);
	const staging = `${destination}.download`;
	const extracted = `${destination}.extract`;
	await mkdir(directory, { recursive: true });
	try {
		await writeFile(staging, bytes, { mode: 0o700 });
		const binary = asset.name.endsWith(".tgz")
			? await extractFromArchive(staging, extracted)
			: staging;
		await chmod(binary, 0o700);
		await rename(binary, destination);
	} finally {
		await Promise.all([
			rm(staging, { force: true }),
			rm(extracted, { recursive: true, force: true }),
		]);
	}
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

	await downloadCloudflared(destination);
	return destination;
};

export type ConnectorOutcome = "connected" | "stopped";

export type Connector = {
	ready: Promise<ConnectorOutcome>;
	stop: () => Promise<void>;
};

const escapeRegex = (value: string): string =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const buildIngressConfig = (input: {
	origin: string;
	basePath?: string;
}): string => {
	const prefix = escapeRegex((input.basePath ?? "").replace(/\/+$/, ""));
	const routes = DARAJA_CALLBACK_PATHS.map(escapeRegex).join("|");
	return JSON.stringify({
		ingress: [
			{ path: `^${prefix}/(${routes})/?$`, service: input.origin },
			{ service: "http_status:404" },
		],
	});
};

export type StartConnectorOptions = {
	binary: string;
	token: string;
	origin: string;
	basePath?: string;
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

	const configDir = mkdtempSync(join(tmpdir(), "senly-cloudflared-"));
	const configPath = join(configDir, "config.json");
	writeFileSync(configPath, buildIngressConfig(options), { mode: 0o600 });
	const removeConfig = () =>
		rmSync(configDir, { recursive: true, force: true });

	const spawnChild = (): ChildProcess =>
		spawn(
			options.binary,
			["tunnel", "--no-autoupdate", "--config", configPath, "run"],
			{
				stdio: ["ignore", "ignore", "pipe"],
				env: { ...process.env, TUNNEL_TOKEN: options.token },
			},
		);

	const awaitReady = (current: ChildProcess): Promise<ConnectorOutcome> => {
		const { promise, resolve, reject } =
			Promise.withResolvers<ConnectorOutcome>();
		const timer = setTimeout(() => {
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
			removeConfig();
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
