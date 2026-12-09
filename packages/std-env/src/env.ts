// Environment proxy adapted from unjs/std-env (MIT):
// https://github.com/unjs/std-env

import { SenlyEnvEncryptedError } from "./errors.js";

const _envShim: EnvObject = Object.create(null);

export type EnvObject = Record<string, string | undefined>;

const _getEnv = (useShim?: boolean) =>
	globalThis.process?.env ||
	// @ts-expect-error -- __env__ is an optional runtime-injected global.
	globalThis.__env__ ||
	(useShim ? _envShim : globalThis);

const isStringKey = (prop: string | symbol): prop is string =>
	Object.prototype.toString.call(prop) === "[object String]";

export const env = new Proxy<EnvObject>(_envShim, {
	get(_, prop) {
		if (!isStringKey(prop)) return undefined;
		const env = _getEnv();
		const own = Object.hasOwn(env, prop) ? env[prop] : undefined;
		return own ?? _envShim[prop];
	},
	has(_, prop) {
		const env = _getEnv();
		return prop in env || prop in _envShim;
	},
	set(_, prop, value) {
		if (!isStringKey(prop)) return false;
		const env = _getEnv(true);
		env[prop] = value;
		return true;
	},
	deleteProperty(_, prop) {
		if (!prop || !isStringKey(prop)) {
			return false;
		}
		const env = _getEnv(true);
		delete env[prop];
		return true;
	},
	ownKeys() {
		const env = _getEnv(true);
		return Object.keys(env);
	},
	getOwnPropertyDescriptor(_, prop) {
		if (!isStringKey(prop)) return undefined;
		const runtimeEnv = _getEnv();
		if (!(prop in runtimeEnv) && !(prop in _envShim)) return undefined;
		return {
			configurable: true,
			enumerable: true,
			value: runtimeEnv[prop] ?? _envShim[prop],
			writable: true,
		};
	},
});

const toBoolean = (val: boolean | string | undefined) => {
	return val ? val !== "false" : false;
};

const currentNodeEnv = () => getEnvVar("NODE_ENV") ?? "";

/** `NODE_ENV` as read at module load. */
export const nodeENV = currentNodeEnv();

const isRelaxedNodeEnv = (nodeEnv: string) =>
	nodeEnv === "dev" || nodeEnv === "development" || nodeEnv === "test";

/** Whether `NODE_ENV` named no development or test mode at module load; `isProductionEnv()` reads it live. */
export const isProduction = !isRelaxedNodeEnv(nodeENV);

/** Whether production safeguards apply: every `NODE_ENV` except `development`, `dev` and `test`, including none. */
export const isProductionEnv = () => !isRelaxedNodeEnv(currentNodeEnv());

export const isDevelopment = () => {
	const nodeEnv = currentNodeEnv();
	return nodeEnv === "dev" || nodeEnv === "development";
};

export const isStudioRun = (): boolean => getEnvVar("SENLY_STUDIO") === "1";

export const isTest = () =>
	currentNodeEnv() === "test" || toBoolean(getEnvVar("TEST"));

export function getEnvVar(key: string): string | undefined;
export function getEnvVar(key: string, fallback: string): string;
export function getEnvVar(
	key: string,
	fallback: string | undefined,
): string | undefined;
export function getEnvVar(key: string, fallback?: string): string | undefined {
	if (key.startsWith("DOTENV_PRIVATE_KEY")) {
		throw new SenlyEnvEncryptedError(key, "private_key");
	}
	const value = env[key];
	if (value === undefined) return fallback;
	if (value.startsWith("encrypted:")) {
		throw new SenlyEnvEncryptedError(key, "encrypted");
	}
	if (value.startsWith("op://")) {
		throw new SenlyEnvEncryptedError(key, "secret_reference", {
			scheme: "op://",
		});
	}
	if (value.startsWith("bw://")) {
		throw new SenlyEnvEncryptedError(key, "secret_reference", {
			scheme: "bw://",
		});
	}
	return value;
}

export const getBooleanEnvVar = (key: string, fallback = true): boolean => {
	const value = getEnvVar(key);
	if (!value) return fallback;
	return value !== "0" && value.toLowerCase() !== "false" && value !== "";
};

export const ENV = Object.freeze({
	get RESEND_API_KEY(): string | undefined {
		return getEnvVar("RESEND_API_KEY");
	},
	get SENLY_URL() {
		return getEnvVar("SENLY_URL");
	},
	get SENLY_SECRET() {
		return getEnvVar("SENLY_SECRET");
	},
	get SENLY_TUNNEL_CLOUDFLARE_TOKEN(): string | undefined {
		return getEnvVar("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
	},
	get SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID(): string | undefined {
		return getEnvVar("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID");
	},
	get SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME(): string | undefined {
		return getEnvVar("SENLY_TUNNEL_CLOUDFLARE_WORKER_NAME");
	},
	get SENLY_TUNNEL_CLOUDFLARE_HOSTNAME(): string | undefined {
		return getEnvVar("SENLY_TUNNEL_CLOUDFLARE_HOSTNAME");
	},
	get SENLY_TELEMETRY() {
		return getEnvVar("SENLY_TELEMETRY");
	},
	get SENLY_TELEMETRY_ID() {
		return getEnvVar("SENLY_TELEMETRY_ID");
	},
	get SENLY_TELEMETRY_DEBUG() {
		return getEnvVar("SENLY_TELEMETRY_DEBUG");
	},
	get DO_NOT_TRACK() {
		return getEnvVar("DO_NOT_TRACK");
	},
	get NODE_ENV() {
		return getEnvVar("NODE_ENV", "production");
	},
	get PACKAGE_VERSION() {
		return getEnvVar("PACKAGE_VERSION", "0.0.0");
	},
	get SENLY_TELEMETRY_ENDPOINT(): string | undefined {
		return getEnvVar(
			"SENLY_TELEMETRY_ENDPOINT",
			import.meta.env?.SENLY_TELEMETRY_ENDPOINT,
		);
	},
});
