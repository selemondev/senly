// Environment proxy adapted from unjs/std-env (MIT):
// https://github.com/unjs/std-env

const _envShim: EnvObject = Object.create(null);

export type EnvObject = Record<string, string | undefined>;

const _getEnv = (useShim?: boolean) =>
	globalThis.process?.env ||
	// @ts-expect-error -- Deno is an optional runtime global.
	globalThis.Deno?.env.toObject() ||
	// @ts-expect-error -- __env__ is an optional runtime-injected global.
	globalThis.__env__ ||
	(useShim ? _envShim : globalThis);

export const env = new Proxy<EnvObject>(_envShim, {
	get(_, prop) {
		const env = _getEnv();
		return env[prop as string] ?? _envShim[prop as string];
	},
	has(_, prop) {
		const env = _getEnv();
		return prop in env || prop in _envShim;
	},
	set(_, prop, value) {
		const env = _getEnv(true);
		env[prop as string] = value;
		return true;
	},
	deleteProperty(_, prop) {
		if (!prop) {
			return false;
		}
		const env = _getEnv(true);
		delete env[prop as string];
		return true;
	},
	ownKeys() {
		const env = _getEnv(true);
		return Object.keys(env);
	},
	getOwnPropertyDescriptor(_, prop) {
		if (typeof prop !== "string") return undefined;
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

const currentNodeEnv = () => env.NODE_ENV ?? "";

/** `NODE_ENV` snapshotted at module load. Prefer the live functions below. */
export const nodeENV = currentNodeEnv();

/**
 * `NODE_ENV === "production"` snapshotted at module load. Prefer
 * `isProductionEnv()` — the snapshot misses env vars loaded after import
 * (e.g. dotenv running after this module is first evaluated).
 */
export const isProduction = nodeENV === "production";

/** Detect if `NODE_ENV` is `production`, read live on every call */
export const isProductionEnv = () => currentNodeEnv() === "production";

/** Detect if `NODE_ENV` environment variable is `dev` or `development` */
export const isDevelopment = () => {
	const nodeEnv = currentNodeEnv();
	return nodeEnv === "dev" || nodeEnv === "development";
};

/** True when the process runs as a Senly Studio connector session. */
export const isStudioRun = (): boolean => process.env.SENLY_STUDIO === "1";

/** Detect if `NODE_ENV` environment variable is `test` */
export const isTest = () => currentNodeEnv() === "test" || toBoolean(env.TEST);

/** Returns an environment variable or the supplied fallback. */
export function getEnvVar(key: string): string | undefined;
export function getEnvVar(key: string, fallback: string): string;
export function getEnvVar(
	key: string,
	fallback: string | undefined,
): string | undefined;
export function getEnvVar(key: string, fallback?: string): string | undefined {
	return env[key] ?? fallback;
}

/** Parses an environment variable as a boolean. */
export const getBooleanEnvVar = (key: string, fallback = true): boolean => {
	const value = getEnvVar(key);
	if (!value) return fallback;
	return value !== "0" && value.toLowerCase() !== "false" && value !== "";
};

/** Environment variables used by Senly integrations. */
export const ENV = Object.freeze({
	get DARAJA_CONSUMER_KEY() {
		return getEnvVar("DARAJA_CONSUMER_KEY");
	},
	get DARAJA_CONSUMER_SECRET() {
		return getEnvVar("DARAJA_CONSUMER_SECRET");
	},
	get DARAJA_BUSINESS_SHORT_CODE() {
		return getEnvVar("DARAJA_BUSINESS_SHORT_CODE");
	},
	get DARAJA_PASS_KEY() {
		return getEnvVar("DARAJA_PASS_KEY");
	},
	get DARAJA_INITIATOR_NAME() {
		return getEnvVar("DARAJA_INITIATOR_NAME");
	},
	get DARAJA_SECURITY_CREDENTIAL() {
		return getEnvVar("DARAJA_SECURITY_CREDENTIAL");
	},
	get DARAJA_INITIATOR_PASSWORD(): string | undefined {
		return getEnvVar("DARAJA_INITIATOR_PASSWORD");
	},
	get RESEND_API_KEY(): string | undefined {
		return getEnvVar("RESEND_API_KEY");
	},
	get SENLY_URL() {
		return getEnvVar("SENLY_URL");
	},
	get SENLY_WEBHOOK_SECRET() {
		return getEnvVar("SENLY_WEBHOOK_SECRET");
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
	get NODE_ENV() {
		return getEnvVar("NODE_ENV", "development");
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
