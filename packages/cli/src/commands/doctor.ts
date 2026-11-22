import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { checkTunnelPermission } from "@senly/core/plugins";
import {
	checkWebhookEndpointSecrets,
	findWebhookSecretProblem,
} from "@senly/core/security";
import { stateOfMigrationStep } from "@senly/machines";
import type { TunnelStatus } from "@senly/machines/tunnel/tunnel.machine";
import {
	diffSchema,
	introspect,
	type LiveSchema,
	type SchemaInput,
	toSchemaIR,
} from "@senly/schema/engine";

import { type LoadedConfig, discoverConfig } from "../core/config";
import {
	type DatabaseTarget,
	describeTarget,
	nonLocalWarning,
} from "../core/database-target";
import {
	callApp,
	type DevApp,
	isTunnelStatus,
	readJson,
	resolveDevApp,
	TUNNEL_KEYS,
} from "../core/dev-app";
import { CliError, toCliError } from "../core/errors";
import { looksLikeSenly, unofficialPackages } from "../core/official-packages";
import type { Output } from "../core/output";
import {
	detectFramework,
	detectPackageManager,
	readEnvFiles,
} from "../core/project";
import { plain } from "../core/redact";
import { cli } from "../core/runner";
import type { ResolvedRuntime } from "../core/runtime";
import { noteRun } from "../core/telemetry";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import { pendingSteps } from "../migrations/run-steps";
import { readMigrationState } from "../migrations/state";
import { MIGRATION_STEPS } from "../migrations/steps";
import { type Database, openDatabase } from "./database";
import { detectRedis } from "./init/detect-stack";
import { readDependencies } from "./init/plan";
import { REDIS_LABELS, type RedisId } from "./init/stack";
import { countChanges } from "./migration";

export type CheckStatus = "pass" | "warn" | "fail";

export type CheckId =
	| "runtime"
	| "config"
	| "secret"
	| "packages"
	| "database"
	| "redis"
	| "schema"
	| "migration"
	| "endpointSecrets"
	| "sharedEndpoints"
	| "providers"
	| "tunnel"
	| "route";

export interface Check {
	id: CheckId;
	status: CheckStatus;
	message: string;
	detail?: string;
	alert?: string;
	fix?: string;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface RedisPingInput {
	url: string;
	cwd: string;
	timeoutMs: number;
}

const withTarget = (check: Check, target: DatabaseTarget): Check => {
	const alert = nonLocalWarning(target, "doctor reads it.");
	return {
		...check,
		...(target.url === null
			? {}
			: { detail: `${target.url} from ${target.source}` }),
		...(alert === null ? {} : { alert }),
	};
};

export interface DoctorDeps {
	openDatabase?: typeof openDatabase;
	checkTunnelPermission?: typeof checkTunnelPermission;
	pingRedis?: (input: RedisPingInput) => Promise<void>;
	fetch?: Fetcher;
}

const ROUTE_PROBE = "/reference";
const ROUTE_TIMEOUT_MS = 2000;
const DATABASE_TIMEOUT_MS = 5000;
const REDIS_TIMEOUT_MS = 5000;
const DARAJA_TIMEOUT_MS = 5000;
const DARAJA_HOSTS = {
	sandbox: "https://sandbox.safaricom.co.ke",
	production: "https://api.safaricom.co.ke",
} as const;
const MIN_NODE_MAJOR = 24;
const rerun = (): string => cli("doctor");

const PACKAGES_URL = "https://senly.dev/docs/manual-setup#install";

const PROVIDER_KEYS = [
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_PASS_KEY",
];

const REDIS_KEYS = {
	upstash: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "REDIS_URL"],
	ioredis: ["REDIS_URL"],
} as const satisfies Record<RedisId, readonly string[]>;

const TITLES = {
	runtime: "Runtime",
	config: "Config",
	secret: "Webhook secret",
	packages: "Packages",
	database: "Database",
	redis: "Redis",
	schema: "Schema",
	migration: "Migration",
	endpointSecrets: "Endpoint secrets",
	sharedEndpoints: "Shared endpoint secrets",
	providers: "Provider keys",
	tunnel: "Tunnel",
	route: "Routes",
} satisfies Record<CheckId, string>;

type Env = Record<string, string | undefined>;

const pass = (id: CheckId, message: string): Check => ({
	id,
	status: "pass",
	message,
});

const skipped = (id: CheckId, reason: string, fix: string): Check => ({
	id,
	status: "warn",
	message: `Skipped: ${reason}`,
	fix,
});

const describeError = (error: unknown): string => {
	if (error instanceof CliError) {
		const detail = [error.why, ...error.rows.map(([, value]) => value)]
			.filter((part): part is string => part !== undefined)
			.join(" ");
		return plain(detail === "" ? error.message : `${error.message} ${detail}`);
	}
	return plain(error instanceof Error ? error.message : String(error));
};

const fixText = (error: CliError): string | undefined =>
	error.fix?.command ?? error.fix?.text;

const within = async <T>(
	work: Promise<T>,
	ms: number,
	message: string,
): Promise<T> => {
	const timer = new AbortController();
	const timeout = sleep(ms, undefined, { signal: timer.signal }).then(() => {
		throw new Error(message);
	});
	timeout.catch(() => {});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		timer.abort();
	}
};

export const checkRuntime = (
	versions: { node: string; bun?: string; deno?: string } = process.versions,
	runtime: ResolvedRuntime | null = null,
): Check => {
	const from = runtime === null ? "" : ` (${runtime.source})`;
	if (versions.bun !== undefined)
		return pass("runtime", `Bun ${versions.bun}${from}`);
	if (versions.deno !== undefined) {
		return {
			id: "runtime",
			status: "fail",
			message: `Deno ${versions.deno} isn't supported`,
			fix: `run ${rerun()} --runtime node`,
		};
	}
	const [major = 0] = versions.node.split(".").map(Number);
	if (major >= MIN_NODE_MAJOR)
		return pass("runtime", `Node ${versions.node}${from}`);
	return {
		id: "runtime",
		status: "fail",
		message: `Node ${versions.node} is too old`,
		fix: `install Node ${MIN_NODE_MAJOR} or later, then rerun ${rerun()}`,
	};
};

const listInstalled = async (cwd: string): Promise<string[]> => {
	const modules = join(cwd, "node_modules");
	const entries = await readdir(modules).catch(() => []);
	const names: string[] = [];
	for (const entry of entries) {
		if (!entry.startsWith("@")) {
			names.push(entry);
			continue;
		}
		if (!looksLikeSenly(`${entry}/x`)) continue;
		for (const child of await readdir(join(modules, entry)).catch(() => [])) {
			names.push(`${entry}/${child}`);
		}
	}
	return names;
};

export const checkPackages = async (
	cwd: string,
	dependencies: Record<string, string>,
): Promise<Check> => {
	const names = [...Object.keys(dependencies), ...(await listInstalled(cwd))];
	const { imitations, lookalikes } = unofficialPackages(names);
	if (imitations.length === 0 && lookalikes.length === 0) {
		const official = new Set(names.filter((name) => name.startsWith("@senly/")))
			.size;
		return pass(
			"packages",
			official === 0
				? "No @senly packages found"
				: `${official} official @senly ${official === 1 ? "package" : "packages"}`,
		);
	}
	return {
		id: "packages",
		status: "warn",
		message: [
			imitations.length > 0
				? `Not official Senly packages: ${imitations.join(", ")}`
				: "",
			lookalikes.length > 0
				? `Close to a Senly package name: ${lookalikes.join(", ")}`
				: "",
		]
			.filter(Boolean)
			.join(". "),
		fix: [
			imitations.length > 0
				? `remove ${imitations.join(", ")}, then install the packages listed at ${PACKAGES_URL}`
				: "",
			lookalikes.length > 0
				? `check ${lookalikes.join(", ")} ${lookalikes.length === 1 ? "is the package" : "are the packages"} intended`
				: "",
		]
			.filter(Boolean)
			.join("; "),
	};
};

const checkSecret = (env: Env, config: LoadedConfig | null): Check => {
	const fromEnv = Boolean(env.SENLY_WEBHOOK_SECRET);
	const options = config?.instance.options ?? {};
	const fromOptions = "secret" in options && Boolean(options.secret);
	if (fromEnv && fromOptions) {
		return {
			id: "secret",
			status: "fail",
			message: "Both SENLY_WEBHOOK_SECRET and the secret option are set",
			fix: "remove the secret option from the billing file, or unset SENLY_WEBHOOK_SECRET",
		};
	}
	if (!fromEnv && !fromOptions) {
		return {
			id: "secret",
			status: "fail",
			message: "SENLY_WEBHOOK_SECRET isn't set",
			fix: "add SENLY_WEBHOOK_SECRET to .env (generate one with `openssl rand -hex 32`)",
		};
	}
	const name = fromEnv ? "SENLY_WEBHOOK_SECRET" : "The secret option";
	const value = fromEnv
		? env.SENLY_WEBHOOK_SECRET
		: "secret" in options
			? options.secret
			: undefined;
	const problem =
		typeof value === "string"
			? findWebhookSecretProblem(value)
			: "is not a string";
	if (problem !== undefined) {
		return {
			id: "secret",
			status: "fail",
			message: `${name} ${problem}`,
			fix: "replace it with the output of `openssl rand -hex 32`, then run rotate_secret on every endpoint that has its own secret",
		};
	}
	return pass(
		"secret",
		fromEnv ? "SENLY_WEBHOOK_SECRET is set" : "Set with the secret option",
	);
};

const instanceSecret = (env: Env, config: LoadedConfig): string | null => {
	const options = config.instance.options;
	if (
		"secret" in options &&
		typeof options.secret === "string" &&
		options.secret
	)
		return options.secret;
	return env.SENLY_WEBHOOK_SECRET || null;
};

const checkEndpointSecrets = async (
	database: Database,
	secret: string,
): Promise<Check> => {
	let rows: Record<string, unknown>[];
	try {
		({ rows } = await within(
			database.query(
				"SELECT id, secret_sealed, previous_secret_sealed, previous_secret_expires_at FROM webhook_endpoints WHERE deleted = false AND (secret_sealed IS NOT NULL OR previous_secret_sealed IS NOT NULL)",
			),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		));
	} catch (error) {
		return {
			id: "endpointSecrets",
			status: "fail",
			message: `Couldn't read webhook endpoints: ${describeError(error)}`,
			fix: `check the database connection, then rerun ${rerun()}`,
		};
	}

	const now = new Date();
	const unreadable: string[] = [];
	const previousUnreadable: string[] = [];
	let opened = 0;
	for (const {
		id,
		secret_sealed: current,
		previous_secret_sealed: previous,
		previous_secret_expires_at: expiresAt,
	} of rows) {
		const endpointId = `we_${String(id)}`;
		const previousExpiresAt =
			expiresAt instanceof Date || typeof expiresAt === "string"
				? new Date(expiresAt)
				: null;
		const check = checkWebhookEndpointSecrets(
			{
				secret_sealed: typeof current === "string" ? current : null,
				previous_secret_sealed: typeof previous === "string" ? previous : null,
				previous_secret_expires_at: previousExpiresAt,
			},
			secret,
			now,
		);
		if (check === "current_unreadable") unreadable.push(endpointId);
		if (check === "previous_unreadable")
			previousUnreadable.push(
				typeof current === "string" ? endpointId : `${endpointId} (shared)`,
			);
		if (
			check === "ok" &&
			(typeof current === "string" ||
				(typeof previous === "string" &&
					previousExpiresAt !== null &&
					previousExpiresAt > now))
		)
			opened += 1;
	}

	if (unreadable.length > 0) {
		return {
			id: "endpointSecrets",
			status: "fail",
			message: `${unreadable.length} endpoint${unreadable.length === 1 ? "" : "s"} with a secret that doesn't open with the instance secret: ${unreadable.join(", ")}`,
			fix: "rotate the endpoint secret with POST /webhook-endpoints/:id/rotate_secret and expires_in_hours 0",
		};
	}
	if (previousUnreadable.length > 0) {
		return {
			id: "endpointSecrets",
			status: "warn",
			message: `The previous secret doesn't open with the instance secret on ${previousUnreadable.length} endpoint${previousUnreadable.length === 1 ? "" : "s"}, which sign with their current secret only: ${previousUnreadable.join(", ")}`,
			fix: "send POST /webhook-endpoints/:id/rotate_secret with shared: true for a shared endpoint; on the others the previous secret ends with its rotation window",
		};
	}
	return pass(
		"endpointSecrets",
		opened === 0
			? "No endpoint has its own secret"
			: `Secrets of ${opened} endpoint${opened === 1 ? "" : "s"} open with the instance secret`,
	);
};

const checkSharedEndpoints = async (database: Database): Promise<Check> => {
	let rows: Record<string, unknown>[];
	try {
		({ rows } = await within(
			database.query(
				"SELECT id FROM webhook_endpoints WHERE deleted = false AND secret_sealed IS NULL ORDER BY created_at, id",
			),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		));
	} catch (error) {
		return {
			id: "sharedEndpoints",
			status: "fail",
			message: `Couldn't read webhook endpoints: ${describeError(error)}`,
			fix: `check the database connection, then rerun ${rerun()}`,
		};
	}
	if (rows.length === 0)
		return pass(
			"sharedEndpoints",
			"No endpoint signs with the instance secret",
		);
	const ids = rows.map(({ id }) => `we_${String(id)}`);
	return {
		id: "sharedEndpoints",
		status: "warn",
		message: `${ids.length} endpoint${ids.length === 1 ? "" : "s"} sign${ids.length === 1 ? "s" : ""} with SENLY_WEBHOOK_SECRET, and the receiver holds that key: ${ids.join(", ")}`,
		fix: "rotate each one with POST /webhook-endpoints/:id/rotate_secret and an empty body, which gives the endpoint a secret of its own",
	};
};

const checkProviderKeys = (env: Env): Check => {
	const absent = PROVIDER_KEYS.filter((key) => !env[key]?.trim());
	if (absent.length > 0) {
		return {
			id: "providers",
			status: "fail",
			message: `Missing ${absent.join(", ")}`,
			fix: `add ${absent.join(", ")} to .env with the sandbox keys`,
		};
	}
	const initiator = Boolean(env.DARAJA_INITIATOR_NAME?.trim());
	const credential =
		Boolean(env.DARAJA_SECURITY_CREDENTIAL?.trim()) ||
		Boolean(env.DARAJA_INITIATOR_PASSWORD?.trim());
	if (initiator !== credential) {
		return {
			id: "providers",
			status: "fail",
			message: initiator
				? "DARAJA_INITIATOR_NAME is set without a security credential"
				: "A security credential is set without DARAJA_INITIATOR_NAME",
			fix: initiator
				? "add DARAJA_SECURITY_CREDENTIAL or DARAJA_INITIATOR_PASSWORD to .env"
				: "add DARAJA_INITIATOR_NAME to .env",
		};
	}
	return pass("providers", "Provider keys are set");
};

type DarajaEnvironment = keyof typeof DARAJA_HOSTS;

const darajaEnvironments = (env: Env): DarajaEnvironment[] => {
	const configured = env.DARAJA_ENVIRONMENT?.trim();
	if (configured === "sandbox" || configured === "production") {
		return [configured];
	}
	const nodeEnv = env.NODE_ENV?.trim();
	return nodeEnv === "development" || nodeEnv === "dev" || nodeEnv === "test"
		? ["sandbox"]
		: ["production"];
};

type TokenProbe =
	| { kind: "accepted" }
	| { kind: "rejected"; status: number }
	| { kind: "unreachable"; reason: string };

const probeDarajaToken = async (
	host: string,
	credentials: string,
	doFetch: Fetcher,
): Promise<TokenProbe> => {
	let response: Response;
	try {
		response = await doFetch(
			`${host}/oauth/v1/generate?grant_type=client_credentials`,
			{
				headers: { Authorization: `Basic ${credentials}` },
				signal: AbortSignal.timeout(DARAJA_TIMEOUT_MS),
			},
		);
	} catch (error) {
		const timedOut = error instanceof Error && error.name === "TimeoutError";
		return {
			kind: "unreachable",
			reason: timedOut
				? `no answer within ${DARAJA_TIMEOUT_MS / 1000}s`
				: describeError(error),
		};
	}
	let body: { access_token?: unknown } | null = null;
	try {
		if (response.ok) body = await response.json();
		else await response.body?.cancel();
	} catch {
		body = null;
	}
	if (response.status === 400 || response.status === 401)
		return { kind: "rejected", status: response.status };
	if (
		response.ok &&
		typeof body?.access_token === "string" &&
		body.access_token !== ""
	)
		return { kind: "accepted" };
	return {
		kind: "unreachable",
		reason: response.ok
			? "the answer held no access token"
			: `status ${response.status}`,
	};
};

const checkProviders = async (env: Env, deps: DoctorDeps): Promise<Check> => {
	const keys = checkProviderKeys(env);
	if (keys.status === "fail") return keys;
	const credentials = Buffer.from(
		`${env.DARAJA_CONSUMER_KEY?.trim()}:${env.DARAJA_CONSUMER_SECRET?.trim()}`,
	).toString("base64");
	const doFetch = deps.fetch ?? fetch;
	const environments = darajaEnvironments(env);
	const rejections: string[] = [];
	let unreachable: string | null = null;
	for (const environment of environments) {
		const host = DARAJA_HOSTS[environment];
		const probe = await probeDarajaToken(host, credentials, doFetch);
		if (probe.kind === "accepted")
			return pass("providers", `Daraja ${environment} issued an access token`);
		if (probe.kind === "rejected")
			rejections.push(`${new URL(host).host} answered ${probe.status}`);
		else unreachable = `${new URL(host).host}: ${probe.reason}`;
	}
	if (rejections.length === environments.length) {
		return {
			id: "providers",
			status: "fail",
			message: `Daraja rejected the consumer key and secret (${rejections.join(", ")})`,
			fix: `copy DARAJA_CONSUMER_KEY and DARAJA_CONSUMER_SECRET from the Daraja app into .env, then rerun ${rerun()}`,
		};
	}
	return {
		id: "providers",
		status: "warn",
		message: `Provider keys are set, but Daraja wasn't asked for a token (${unreachable ?? rejections.join(", ")})`,
		fix: `rerun ${rerun()} when Daraja is reachable`,
	};
};

const TUNNEL_TIMEOUT_MS = 2000;

type TunnelRead =
	| { kind: "status"; status: TunnelStatus }
	| { kind: "silent"; why: string };

const readTunnelState = async (config: LoadedConfig): Promise<TunnelRead> => {
	let app: DevApp;
	try {
		app = resolveDevApp(config, { url: undefined, rerun: rerun() });
	} catch (error) {
		return { kind: "silent", why: describeError(error) };
	}
	let response: Response;
	try {
		response = await callApp(app, "/tunnel/status", {
			signal: AbortSignal.timeout(TUNNEL_TIMEOUT_MS),
		});
	} catch (error) {
		return {
			kind: "silent",
			why:
				error instanceof CliError
					? `the app isn't answering at ${app.origin}`
					: `the app at ${app.origin} gave no answer within ${TUNNEL_TIMEOUT_MS / 1000}s`,
		};
	}
	const body = await readJson(response);
	if (response.status === 404)
		return { kind: "silent", why: "the app has no /tunnel/status route" };
	if (!response.ok || !isTunnelStatus(body)) {
		return {
			kind: "silent",
			why: `${app.apiURL}/tunnel/status answered ${response.status} without a tunnel state`,
		};
	}
	return { kind: "status", status: body };
};

const tunnelFromApp = (read: TunnelRead, before: Check | string): Check => {
	if (read.kind === "silent") {
		if (typeof before === "string") {
			return {
				id: "tunnel",
				status: "warn",
				message: `${before}, but the tunnel state is unknown: ${read.why}`,
				fix: `start the dev server, then rerun ${rerun()}`,
			};
		}
		return {
			...before,
			message: `${before.message}. Tunnel state unknown: ${read.why}`,
		};
	}
	const { status } = read;
	switch (status.state) {
		case "connected":
			return pass("tunnel", `Tunnel connected at ${plain(status.url)}`);
		case "error":
			return {
				id: "tunnel",
				status: "fail",
				message: `Tunnel failed to connect: ${plain(status.message)}`,
				fix: `check the SENLY_TUNNEL_CLOUDFLARE_* keys in .env, restart the dev server, then rerun ${rerun()}`,
			};
		case "connecting":
			return {
				id: "tunnel",
				status: "warn",
				message: "Tunnel is still connecting",
				fix: `wait a few seconds, then rerun ${rerun()}`,
			};
		case "disabled":
			return {
				id: "tunnel",
				status: "warn",
				message: "The app reports the tunnel as off",
				fix: `restart the dev server so it reads the tunnel keys, then rerun ${rerun()}`,
			};
	}
};

const checkTunnel = async (
	env: Env,
	config: LoadedConfig,
	deps: DoctorDeps,
): Promise<Check> => {
	const enabled = config.instance.options.plugins?.some(
		(plugin) => plugin.id === "tunnel",
	);
	if (!enabled) return pass("tunnel", "Tunnel plugin isn't enabled");
	const absent = TUNNEL_KEYS.filter((key) => !env[key]?.trim());
	if (absent.length > 0) {
		return {
			id: "tunnel",
			status: "fail",
			message: `Missing ${absent.join(", ")}`,
			fix: `set ${absent.join(", ")} in .env`,
		};
	}

	const permission = await (
		deps.checkTunnelPermission ?? checkTunnelPermission
	)({
		accountId: (env.SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID ?? "").trim(),
		apiToken: (env.SENLY_TUNNEL_CLOUDFLARE_TOKEN ?? "").trim(),
	});
	if (permission.status === "missing") {
		const names = permission.permissions
			.map((name) => `"${name}"`)
			.join(" and ");
		return {
			id: "tunnel",
			status: "fail",
			message: `The Cloudflare token lacks the ${names} permission`,
			fix: `add ${names} to SENLY_TUNNEL_CLOUDFLARE_TOKEN in the Cloudflare dashboard, then rerun ${rerun()}`,
		};
	}
	if (permission.status === "unknown") {
		if (permission.httpStatus === 400) {
			return {
				id: "tunnel",
				status: "fail",
				message:
					"Cloudflare answered with status 400. The token or the account ID is wrong",
				fix:
					"check SENLY_TUNNEL_CLOUDFLARE_TOKEN and SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID in .env, then rerun " +
					rerun(),
			};
		}
		const unreachable =
			permission.httpStatus === 0 || permission.httpStatus >= 500;
		const permissionWarning: Check = {
			id: "tunnel",
			status: "warn",
			message: `Tunnel keys are set, but the Cloudflare permissions were not tested: ${permission.message}`,
			fix: unreachable
				? `rerun ${rerun()} when Cloudflare is reachable`
				: `rerun ${rerun()}. If this repeats, check SENLY_TUNNEL_CLOUDFLARE_TOKEN and SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID in .env`,
		};
		return tunnelFromApp(await readTunnelState(config), permissionWarning);
	}
	return tunnelFromApp(
		await readTunnelState(config),
		"The Cloudflare token can edit Workers scripts and read tunnels",
	);
};

const checkRedisKeys = (env: Env, client: RedisId): Check => {
	const name = REDIS_LABELS[client];
	const absent = REDIS_KEYS[client].filter((key) => !env[key]?.trim());
	if (absent.length === 0) return pass("redis", `${name} keys are set`);
	return {
		id: "redis",
		status: "fail",
		message: `Missing ${absent.join(", ")} for ${name}`,
		fix: `set ${absent.join(", ")} in .env`,
	};
};

interface RedisConnection {
	connect(): Promise<void>;
	ping(): Promise<string>;
	disconnect(): void;
	on(event: "error", listener: (error: Error) => void): unknown;
}

type RedisConstructor = new (
	url: string,
	options: Record<string, unknown>,
) => RedisConnection;

const pingWithIoredis = async ({
	url,
	cwd,
	timeoutMs,
}: RedisPingInput): Promise<void> => {
	let entry: string;
	try {
		entry = createRequire(join(cwd, "package.json")).resolve("ioredis");
	} catch {
		throw new Error("ioredis isn't installed in this project");
	}
	const loaded = await import(pathToFileURL(entry).href);
	// SAFETY: ioredis exports its client class as the default export of both builds.
	const Redis = (loaded.default?.default ?? loaded.default) as RedisConstructor;
	const client = new Redis(url, {
		lazyConnect: true,
		connectTimeout: timeoutMs,
		maxRetriesPerRequest: 0,
		enableOfflineQueue: false,
		retryStrategy: () => null,
	});
	let refusal: Error | undefined;
	client.on("error", (error) => {
		refusal = error;
	});
	try {
		await within(
			(async () => {
				await client.connect();
				await client.ping();
			})(),
			timeoutMs,
			`No answer within ${timeoutMs / 1000}s`,
		);
	} catch (error) {
		throw refusal ?? error;
	} finally {
		client.disconnect();
	}
};

const pingUpstash = async (env: Env, doFetch: Fetcher): Promise<void> => {
	const response = await doFetch((env.UPSTASH_REDIS_REST_URL ?? "").trim(), {
		method: "POST",
		headers: {
			Authorization: `Bearer ${(env.UPSTASH_REDIS_REST_TOKEN ?? "").trim()}`,
		},
		body: JSON.stringify(["PING"]),
		signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
	});
	await response.body?.cancel();
	if (!response.ok) throw new Error(`Upstash answered ${response.status}`);
};

const checkRedis = async (
	env: Env,
	client: RedisId,
	cwd: string,
	deps: DoctorDeps,
): Promise<Check> => {
	const keys = checkRedisKeys(env, client);
	if (keys.status === "fail") return keys;
	try {
		if (client === "upstash") await pingUpstash(env, deps.fetch ?? fetch);
		else
			await (deps.pingRedis ?? pingWithIoredis)({
				url: (env.REDIS_URL ?? "").trim(),
				cwd,
				timeoutMs: REDIS_TIMEOUT_MS,
			});
	} catch (error) {
		const timedOut = error instanceof Error && error.name === "TimeoutError";
		return {
			id: "redis",
			status: "fail",
			message: `Couldn't reach ${REDIS_LABELS[client]}: ${timedOut ? `no answer within ${REDIS_TIMEOUT_MS / 1000}s` : describeError(error)}`,
			fix:
				client === "upstash"
					? `check UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in .env, then rerun ${rerun()}`
					: `start Redis or fix REDIS_URL in .env, then rerun ${rerun()}`,
		};
	}
	return pass("redis", `${REDIS_LABELS[client]} answered a PING`);
};

const declaredTables = (config: LoadedConfig): ReadonlySet<string> => {
	try {
		// SAFETY: toSchemaIR throws on a value that is not a schema, which the catch reads as no tables.
		const schema = toSchemaIR(config.instance.$schema as SchemaInput);
		return new Set(schema.tables.map((table) => table.name));
	} catch {
		return new Set();
	}
};

const checkMigration = async (
	database: Database,
	config: LoadedConfig,
): Promise<Check> => {
	const fix = cli("migrate");
	try {
		const { state, pending } = await within(
			database.withConnection(async (query) => ({
				state: await readMigrationState(query, database.dialect),
				pending: (
					await pendingSteps({
						query,
						dialect: database.dialect,
						steps: MIGRATION_STEPS,
						schemaTables: declaredTables(config),
						settings: { mpesaAccount: null },
						rerun: fix,
					})
				).map((step) => step.id),
			})),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		);
		const steps = MIGRATION_STEPS.flatMap((step) => {
			const recorded = state.recorded.includes(step.id);
			if (!recorded && !pending.includes(step.id)) return [];
			return [
				`${step.id} ${stateOfMigrationStep({ recorded, running: false })}`,
			];
		});
		const detail = steps.length === 0 ? {} : { detail: steps.join(", ") };
		if (state.migrating !== null) {
			return {
				id: "migration",
				status: "fail",
				message: `${fix} hasn't finished: the database has been migrating since ${state.migrating.since}${state.migrating.target === null ? "" : ` to ${state.migrating.target}`}, and Senly refuses to start until a run ends`,
				...detail,
				fix,
			};
		}
		if (pending.length > 0) {
			return {
				id: "migration",
				status: "fail",
				message: `${pending.length} migration ${pending.length === 1 ? "step is" : "steps are"} pending; the database is at ${state.version ?? "no step"}`,
				...detail,
				fix,
			};
		}
		return {
			...pass(
				"migration",
				state.version === null
					? "No migration step is recorded"
					: `The database is at ${state.version}`,
			),
			...detail,
		};
	} catch (error) {
		return {
			id: "migration",
			status: "fail",
			message: `Couldn't read the migration state: ${describeError(error)}`,
			fix: `fix the database check, then rerun ${rerun()}`,
		};
	}
};

const checkDatabase = async (
	config: LoadedConfig,
	shown: string,
	secret: string | null,
	deps: DoctorDeps,
): Promise<[Check, Check, Check, Check, Check]> => {
	const notConnected = `fix the database check, then rerun ${rerun()}`;
	let database: Database;
	try {
		database = await (deps.openDatabase ?? openDatabase)(
			config.instance.options.database,
			shown,
		);
	} catch (error) {
		return [
			{
				id: "database",
				status: "fail",
				message: describeError(error),
				fix:
					error instanceof CliError
						? fixText(error)
						: `edit the database option in ${shown}, then rerun ${rerun()}`,
			},
			skipped("schema", "the database isn't connected", notConnected),
			skipped("migration", "the database isn't connected", notConnected),
			skipped("endpointSecrets", "the database isn't connected", notConnected),
			skipped("sharedEndpoints", "the database isn't connected", notConnected),
		];
	}
	noteRun({ database: database.dialect });
	const target = describeTarget(
		config.instance.options.database,
		database.dialect,
		config.envOrigins,
	);

	let live: LiveSchema;
	try {
		live = await within(
			database.withConnection((query) =>
				introspect({ dialect: database.dialect, query }),
			),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		);
	} catch (error) {
		database.close().catch(() => {});
		return [
			withTarget(
				{
					id: "database",
					status: "fail",
					message: `Couldn't reach the database: ${describeError(error)}`,
					fix: `start the database or fix its connection settings, then rerun ${rerun()}`,
				},
				target,
			),
			skipped("schema", "the database isn't connected", notConnected),
			skipped("migration", "the database isn't connected", notConnected),
			skipped("endpointSecrets", "the database isn't connected", notConnected),
			skipped("sharedEndpoints", "the database isn't connected", notConnected),
		];
	}

	const reached = withTarget(
		pass("database", `Connected (${database.dialect})`),
		target,
	);
	const migration = await checkMigration(database, config);
	const schemaFix = `fix the schema check, then rerun ${rerun()}`;
	const schemaBehind: [Check, Check] = [
		skipped("endpointSecrets", "the schema isn't up to date", schemaFix),
		skipped("sharedEndpoints", "the schema isn't up to date", schemaFix),
	];
	try {
		const plan = diffSchema({
			schema: config.instance.$schema,
			live,
			dialect: database.dialect,
		});
		if (plan.upToDate) {
			return [
				reached,
				pass("schema", "Schema is up to date"),
				migration,
				secret === null
					? skipped(
							"endpointSecrets",
							"SENLY_WEBHOOK_SECRET isn't set",
							`fix the webhook secret check, then rerun ${rerun()}`,
						)
					: await checkEndpointSecrets(database, secret),
				await checkSharedEndpoints(database),
			];
		}
		const pending = countChanges(plan);
		const held = plan.refusals.length;
		const parts = [
			pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} pending` : "",
			held > 0
				? `${held} change${held === 1 ? "" : "s"} need${held === 1 ? "s" : ""} review`
				: "",
		].filter(Boolean);
		return [
			reached,
			{
				id: "schema",
				status: "fail",
				message: `Schema is behind: ${parts.join(", ")}`,
				fix: cli("migrate"),
			},
			migration,
			...schemaBehind,
		];
	} catch (error) {
		return [
			reached,
			{
				id: "schema",
				status: "fail",
				message: `Couldn't compare the schema: ${describeError(error)}`,
				fix: cli("migrate", "--dry-run"),
			},
			migration,
			...schemaBehind,
		];
	} finally {
		await database.close().catch(() => {});
	}
};

const checkRoute = async (config: LoadedConfig): Promise<Check> => {
	let apiURL: string;
	try {
		({ apiURL } = resolveDevApp(config, { url: undefined, rerun: rerun() }));
	} catch (error) {
		const failure = toCliError(error);
		return {
			id: "route",
			status: "warn",
			message: describeError(failure),
			fix:
				failure.reason === "invalid_url"
					? "fix baseURL in the billing file or SENLY_URL in .env, e.g. http://localhost:3000"
					: "set baseURL in the billing file, or add SENLY_URL=http://localhost:3000 to .env",
		};
	}
	const url = `${apiURL}${ROUTE_PROBE}`;
	let response: Response;
	try {
		response = await fetch(url, {
			signal: AbortSignal.timeout(ROUTE_TIMEOUT_MS),
		});
	} catch {
		return {
			id: "route",
			status: "warn",
			message: `The app isn't answering at ${new URL(apiURL).origin}`,
			fix: `start the dev server, then rerun ${rerun()}`,
		};
	}
	await response.body?.cancel();
	if (response.ok) return pass("route", `Mounted at ${apiURL}`);
	if (response.status === 404) {
		const mountPath = new URL(apiURL).pathname;
		return {
			id: "route",
			status: "fail",
			message: `Routes not mounted at ${apiURL}`,
			fix: `mount billing.handler at ${mountPath} in the app (${cli("init")} writes it)`,
		};
	}
	return {
		id: "route",
		status: "warn",
		message: `${url} answered ${response.status}`,
		fix: `check the dev server logs, then rerun ${rerun()}`,
	};
};

export const runChecks = async (opts: {
	cwd: string;
	config?: string;
	deps?: DoctorDeps;
	runtime?: ResolvedRuntime | null;
}): Promise<Check[]> => {
	const checks: Check[] = [
		checkRuntime(process.versions, opts.runtime ?? null),
	];

	let config: LoadedConfig | null = null;
	try {
		config = await discoverConfig({ cwd: opts.cwd, config: opts.config });
		checks.push(
			pass(
				"config",
				`Loaded ${relative(opts.cwd, config.path) || config.path}`,
			),
		);
	} catch (error) {
		checks.push({
			id: "config",
			status: "fail",
			message: describeError(error),
			fix: error instanceof CliError ? fixText(error) : cli("init"),
		});
	}

	const env = { ...(await readEnvFiles(opts.cwd)), ...process.env };
	checks.push(checkSecret(env, config));
	const dependencies = await readDependencies(opts.cwd);
	checks.push(await checkPackages(opts.cwd, dependencies));
	const framework = detectFramework(dependencies);
	if (framework !== null) noteRun({ framework });
	const packageManager = await detectPackageManager(opts.cwd);
	if (packageManager !== null) noteRun({ packageManager });
	const detectedRedis = detectRedis(dependencies);
	if (detectedRedis !== null) noteRun({ redis: detectedRedis });
	const redis = await checkRedis(
		env,
		detectedRedis ?? "ioredis",
		opts.cwd,
		opts.deps ?? {},
	);

	if (config === null) {
		const fix = `fix the config check, then rerun ${rerun()}`;
		checks.push(
			skipped("database", "the config didn't load", fix),
			redis,
			skipped("schema", "the config didn't load", fix),
			skipped("migration", "the config didn't load", fix),
			skipped("endpointSecrets", "the config didn't load", fix),
			skipped("sharedEndpoints", "the config didn't load", fix),
			await checkProviders(env, opts.deps ?? {}),
			skipped("tunnel", "the config didn't load", fix),
			skipped("route", "the config didn't load", fix),
		);
		return checks;
	}

	const shown = relative(opts.cwd, config.path) || config.path;
	const [database, schema, migration, endpointSecrets, sharedEndpoints] =
		await checkDatabase(
			config,
			shown,
			instanceSecret(env, config),
			opts.deps ?? {},
		);
	checks.push(
		database,
		redis,
		schema,
		migration,
		endpointSecrets,
		sharedEndpoints,
		await checkProviders(env, opts.deps ?? {}),
		await checkTunnel(env, config, opts.deps ?? {}),
		await checkRoute(config),
	);
	return checks;
};

const TONES = { pass: "ok", warn: "warn", fail: "error" } as const;

export const renderChecks = (checks: Check[], output: Output): void => {
	for (const check of checks) {
		output.rows([[TITLES[check.id], check.message]], TONES[check.status]);
		if (check.detail !== undefined) output.rows([["", check.detail]]);
		if (check.alert !== undefined) output.warn(check.alert);
		if (check.fix !== undefined) output.rows([["", `Fix: ${check.fix}`]]);
	}
};

export const checkDocument = (
	checks: Check[],
): {
	name: CheckId;
	status: CheckStatus;
	message: string;
	detail?: string;
	fix?: string;
}[] =>
	checks.map(({ id, status, message, detail, fix }) => ({
		name: id,
		status,
		message,
		...(detail === undefined ? {} : { detail }),
		...(fix === undefined ? {} : { fix }),
	}));

export default defineCommand({
	name: "doctor",
	summary: "Check the Senly setup",
	group: "Set up",
	examples: ["npx @senly/cli doctor", "npx @senly/cli doctor --json"],
	context: ["billing-file", "database", "project"],
	runtimeRow: false,
	result: t.object({
		checks: t.array(
			t.object({
				name: t.string("Check name"),
				status: t.enum(["pass", "warn", "fail"]),
				message: t.string(),
				fix: t.optional(t.string("Command or step that fixes the check")),
			}),
		),
		outcome: t.enum(["passed", "warnings"]),
	}),
	run: async ({ options, cwd, output, runtime }) => {
		output.progress("Checking the setup…");
		const checks = await runChecks({ cwd, config: options.config, runtime });
		const failed = checks.filter((check) => check.status === "fail").length;
		const warned = checks.filter((check) => check.status === "warn").length;
		if (!output.json) renderChecks(checks, output);
		if (failed > 0) {
			noteRun({ outcome: "failure" });
			throw new CliError({
				reason: "checks_failed",
				message: `${failed} of ${checks.length} checks failed.`,
				fix: {
					text: "Fix the failed checks, then run:",
					command: rerun(),
				},
				data: { checks: checkDocument(checks), outcome: "failed" },
			});
		}
		if (warned === 0) output.success("All checks passed");
		else output.warn(`${warned} ${warned === 1 ? "warning" : "warnings"}`);
		return {
			json: {
				checks: checkDocument(checks),
				outcome: warned === 0 ? "passed" : "warnings",
			},
		};
	},
});
