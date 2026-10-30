import { ENV } from "@senly/std-env";
import * as z from "zod";

import { type NodeBuiltins as Builtins, nodeBuiltins } from "./builtins.js";
import { readTelemetrySettings, updateTelemetrySettings } from "./store.js";

const UUID_V4 =
	/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const packageJsonSchema = z.object({ name: z.string().min(1) });

type MachineIdentity = { anonymousId: string; projectSecret: string };

let sessionId: string | undefined;
let processIdentity: MachineIdentity | undefined;

const toHex = (bytes: ArrayBuffer | Uint8Array) =>
	Array.from(new Uint8Array(bytes), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");

async function hmacSha256Hex(
	secretHex: string,
	value: string,
): Promise<string> {
	const secret = Uint8Array.from(secretHex.match(/../g) ?? [], (pair) =>
		Number.parseInt(pair, 16),
	);
	const key = await crypto.subtle.importKey(
		"raw",
		secret,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return toHex(
		await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)),
	);
}

/**
 * The stored anonymous id and project secret, created and persisted together the first time either
 * is needed; when they cannot be persisted they last for the process.
 */
async function machineIdentity(): Promise<MachineIdentity> {
	const stored = await readTelemetrySettings();
	if (stored.anonymousId && stored.projectSecret) {
		return {
			anonymousId: stored.anonymousId,
			projectSecret: stored.projectSecret,
		};
	}
	processIdentity = {
		anonymousId:
			stored.anonymousId ?? processIdentity?.anonymousId ?? crypto.randomUUID(),
		projectSecret:
			stored.projectSecret ??
			processIdentity?.projectSecret ??
			toHex(crypto.getRandomValues(new Uint8Array(32))),
	};
	await updateTelemetrySettings(processIdentity);
	return processIdentity;
}

/** One random id per process. */
export function getSessionId(): string {
	sessionId ??= crypto.randomUUID();
	return sessionId;
}

/** `SENLY_TELEMETRY_ID` when it is a uuid, else the machine's stored id (created on first use). */
export async function resolveAnonymousId(): Promise<string> {
	const override = ENV.SENLY_TELEMETRY_ID?.trim();
	if (override && UUID_V4.test(override)) return override.toLowerCase();
	return (await machineIdentity()).anonymousId;
}

/** The id `resolveAnonymousId` would use, or `null` when none exists yet; never creates one. */
export async function readAnonymousId(): Promise<string | null> {
	const override = ENV.SENLY_TELEMETRY_ID?.trim();
	if (override && UUID_V4.test(override)) return override.toLowerCase();
	return (
		(await readTelemetrySettings()).anonymousId ??
		processIdentity?.anonymousId ??
		null
	);
}

function* ancestors({ path }: Builtins, start: string): Generator<string> {
	let dir = start;
	while (true) {
		yield dir;
		const parent = path.dirname(dir);
		if (parent === dir) return;
		dir = parent;
	}
}

function readFile({ fs }: Builtins, file: string): string | null {
	try {
		return fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

/** Directory holding the repository's shared `config`, following `.git` files used by worktrees. */
function gitConfigDir(builtins: Builtins, dotGit: string): string | null {
	const { fs, path } = builtins;
	const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
	if (!stat) return null;
	if (stat.isDirectory()) return dotGit;
	const pointer = readFile(builtins, dotGit)?.match(
		/^gitdir:\s*(.+?)\s*$/m,
	)?.[1];
	if (!pointer) return null;
	const gitDir = path.resolve(path.dirname(dotGit), pointer);
	const commonDir = readFile(builtins, path.join(gitDir, "commondir"))?.trim();
	return commonDir ? path.resolve(gitDir, commonDir) : gitDir;
}

function originUrl(config: string): string | null {
	let inOrigin = false;
	for (const line of config.split(/\r?\n/)) {
		const section = line.match(/^\s*\[(.+)\]\s*$/)?.[1];
		if (section !== undefined) {
			inOrigin = /^remote\s+"origin"$/.test(section.trim());
			continue;
		}
		const url = inOrigin
			? line.match(/^\s*url\s*=\s*(.+?)\s*$/)?.[1]
			: undefined;
		if (url) return url;
	}
	return null;
}

/** Reduces HTTPS, SSH and credentialed forms of one remote to the same `host/owner/repo` key. */
function normaliseRemote(url: string): string {
	let value = url.trim().toLowerCase();
	const scheme = value.match(/^[a-z][a-z0-9+.-]*:\/\//)?.[0];
	if (scheme) {
		value = value.slice(scheme.length).replace(/^[^/@]*@/, "");
	} else {
		const scp = value.match(/^(?:[^/@]+@)?([^/:]+):(.*)$/);
		if (scp) value = `${scp[1]}/${scp[2]}`;
	}
	return value.replace(/\/+$/, "").replace(/\.git$/, "");
}

function gitRemoteKey(builtins: Builtins, start: string): string | null {
	for (const dir of ancestors(builtins, start)) {
		const configDir = gitConfigDir(builtins, builtins.path.join(dir, ".git"));
		if (!configDir) continue;
		const config = readFile(builtins, builtins.path.join(configDir, "config"));
		const url = config ? originUrl(config) : null;
		return url ? `git:${normaliseRemote(url)}` : null;
	}
	return null;
}

function packageNameKey(builtins: Builtins, start: string): string | null {
	for (const dir of ancestors(builtins, start)) {
		const source = readFile(builtins, builtins.path.join(dir, "package.json"));
		if (source === null) continue;
		try {
			const parsed = packageJsonSchema.safeParse(JSON.parse(source));
			if (parsed.success) return `package:${parsed.data.name}`;
		} catch {
			// A malformed package.json is skipped like a missing one.
		}
	}
	return null;
}

/**
 * HMAC-SHA256, keyed by the machine's project secret, of the origin remote, else of the nearest
 * package.json name; `null` when neither exists.
 */
export async function resolveProjectId(cwd?: string): Promise<string | null> {
	const builtins = await nodeBuiltins();
	if (!builtins) return null;
	try {
		const start = builtins.path.resolve(cwd ?? builtins.cwd());
		const key =
			gitRemoteKey(builtins, start) ?? packageNameKey(builtins, start);
		if (!key) return null;
		return await hmacSha256Hex((await machineIdentity()).projectSecret, key);
	} catch {
		return null;
	}
}
