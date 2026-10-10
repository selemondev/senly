import { relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { diffSchema, introspect, type LiveSchema } from "@senly/schema/engine";
import { defineCommand } from "citty";

import { type LoadedConfig, discoverConfig } from "../core/config";
import { resolveDevApp, TUNNEL_KEYS } from "../core/dev-app";
import { CliError, EXIT, toCliError } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput, flushOutput, type Output } from "../core/output";
import { readEnvFiles } from "../core/project";
import { cli } from "../core/runner";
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
	| "database"
	| "redis"
	| "schema"
	| "providers"
	| "tunnel"
	| "route";

export interface Check {
	id: CheckId;
	status: CheckStatus;
	message: string;
	fix?: string;
}

export interface DoctorDeps {
	openDatabase?: typeof openDatabase;
}

// Always mounted by Senly's router, so a 404 here means the routes aren't.
const ROUTE_PROBE = "/reference";
const ROUTE_TIMEOUT_MS = 2000;
const DATABASE_TIMEOUT_MS = 5000;
// node:util's styleText, which the CLI and clack import, arrived in Node 20.12.
const MIN_NODE = { major: 20, minor: 12 };
const rerun = (): string => cli("doctor");

const PROVIDER_KEYS = [
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_PASS_KEY",
];

// The job queue connects over TCP, so Upstash needs REDIS_URL beside its REST keys.
const REDIS_KEYS = {
	upstash: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "REDIS_URL"],
	ioredis: ["REDIS_URL"],
} as const satisfies Record<RedisId, readonly string[]>;

const TITLES = {
	runtime: "Runtime",
	config: "Config",
	secret: "Webhook secret",
	database: "Database",
	redis: "Redis",
	schema: "Schema",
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

/** What failed and why: a CliError's message and reason, or another error's message. */
const describeError = (error: unknown): string => {
	if (error instanceof CliError) return `${error.message}: ${error.why}`;
	return error instanceof Error ? error.message : String(error);
};

/** Rejects with `message` once `ms` pass; the work itself isn't cancelled. */
const within = async <T>(
	work: Promise<T>,
	ms: number,
	message: string,
): Promise<T> => {
	const timer = new AbortController();
	const timeout = sleep(ms, undefined, { signal: timer.signal }).then(() => {
		throw new Error(message);
	});
	// The losing timer rejects with an AbortError nobody awaits.
	timeout.catch(() => {});
	try {
		return await Promise.race([work, timeout]);
	} finally {
		timer.abort();
	}
};

/** Passes on Bun, or on Node 20.12 or later. */
export const checkRuntime = (
	versions: { node: string; bun?: string } = process.versions,
): Check => {
	if (versions.bun !== undefined) return pass("runtime", `Bun ${versions.bun}`);
	const [major = 0, minor = 0] = versions.node.split(".").map(Number);
	if (
		major > MIN_NODE.major ||
		(major === MIN_NODE.major && minor >= MIN_NODE.minor)
	)
		return pass("runtime", `Node ${versions.node}`);
	return {
		id: "runtime",
		status: "fail",
		message: `Node ${versions.node} is too old`,
		fix: `install Node ${MIN_NODE.major}.${MIN_NODE.minor} or later, then rerun ${rerun()}`,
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
			fix: "remove the secret option from your billing file, or unset SENLY_WEBHOOK_SECRET",
		};
	}
	if (fromEnv) return pass("secret", "SENLY_WEBHOOK_SECRET is set");
	if (fromOptions) return pass("secret", "Set with the secret option");
	return {
		id: "secret",
		status: "fail",
		message: "SENLY_WEBHOOK_SECRET isn't set",
		fix: "add SENLY_WEBHOOK_SECRET to .env (generate one with `openssl rand -hex 32`)",
	};
};

const checkProviders = (env: Env): Check => {
	const absent = PROVIDER_KEYS.filter((key) => !env[key]?.trim());
	if (absent.length > 0) {
		return {
			id: "providers",
			status: "fail",
			message: `Missing ${absent.join(", ")}`,
			fix: `add ${absent.join(", ")} to .env with your sandbox keys`,
		};
	}
	// Refunds and other money-out calls need the initiator name and a credential together.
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

const checkTunnel = (env: Env, config: LoadedConfig): Check => {
	const enabled = config.instance.options.plugins?.some(
		(plugin) => plugin.id === "tunnel",
	);
	if (!enabled) return pass("tunnel", "Tunnel plugin isn't enabled");
	const absent = TUNNEL_KEYS.filter((key) => !env[key]?.trim());
	if (absent.length === 0) return pass("tunnel", "Tunnel keys are set");
	return {
		id: "tunnel",
		status: "fail",
		message: `Missing ${absent.join(", ")}`,
		fix: `set ${absent.join(", ")} in .env`,
	};
};

/** Checks the env keys the Redis client needs; it never connects. */
const checkRedis = (env: Env, client: RedisId): Check => {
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

const checkDatabase = async (
	config: LoadedConfig,
	shown: string,
	deps: DoctorDeps,
): Promise<[Check, Check]> => {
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
						? error.fix
						: `edit the database option in ${shown}, then rerun ${rerun()}`,
			},
			skipped(
				"schema",
				"the database isn't connected",
				`fix the database check, then rerun ${rerun()}`,
			),
		];
	}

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
		// A hung connection can hang close() too, so don't wait for it.
		database.close().catch(() => {});
		return [
			{
				id: "database",
				status: "fail",
				message: `Couldn't reach the database: ${describeError(error)}`,
				fix: `start your database or fix its connection settings, then rerun ${rerun()}`,
			},
			skipped(
				"schema",
				"the database isn't connected",
				`fix the database check, then rerun ${rerun()}`,
			),
		];
	}
	await database.close().catch(() => {});

	const reached = pass("database", `Connected (${database.dialect})`);
	try {
		const plan = diffSchema({
			schema: config.instance.$schema,
			live,
			dialect: database.dialect,
		});
		if (plan.upToDate) return [reached, pass("schema", "Schema is up to date")];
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
		];
	}
};

const checkRoute = async (config: LoadedConfig): Promise<Check> => {
	let apiURL: string;
	try {
		({ apiURL } = resolveDevApp(config, { url: undefined, rerun: rerun() }));
	} catch (error) {
		// Its fixes suggest --url, which doctor doesn't take.
		const failure = toCliError(error);
		return {
			id: "route",
			status: "warn",
			message: `${failure.message}: ${failure.why}`,
			fix:
				failure.code === "APP_URL_INVALID"
					? "fix baseURL in your billing file or SENLY_URL in .env, e.g. http://localhost:3000"
					: "set baseURL in your billing file, or add SENLY_URL=http://localhost:3000 to .env",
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
			message: `Your app isn't answering at ${new URL(apiURL).origin}`,
			fix: `start your dev server, then rerun ${rerun()}`,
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
			fix: `mount billing.handler at ${mountPath} in your app (${cli("init")} writes it for you)`,
		};
	}
	return {
		id: "route",
		status: "warn",
		message: `${url} answered ${response.status}`,
		fix: `check your dev server logs, then rerun ${rerun()}`,
	};
};

/** Runs every check in order. Never throws: a failure comes back as a `fail` check. */
export const runChecks = async (opts: {
	cwd: string;
	config?: string;
	deps?: DoctorDeps;
}): Promise<Check[]> => {
	const checks: Check[] = [checkRuntime()];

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
			fix: error instanceof CliError ? error.fix : cli("init"),
		});
	}

	// .env files count even when the config didn't load; the shell wins, as in discoverConfig.
	const env = { ...(await readEnvFiles(opts.cwd)), ...process.env };
	checks.push(checkSecret(env, config));
	const redis = checkRedis(
		env,
		detectRedis(await readDependencies(opts.cwd)) ?? "ioredis",
	);

	if (config === null) {
		const fix = `fix the config check, then rerun ${rerun()}`;
		checks.push(
			skipped("database", "the config didn't load", fix),
			redis,
			skipped("schema", "the config didn't load", fix),
			checkProviders(env),
			skipped("tunnel", "the config didn't load", fix),
			skipped("route", "the config didn't load", fix),
		);
		return checks;
	}

	const shown = relative(opts.cwd, config.path) || config.path;
	const [database, schema] = await checkDatabase(
		config,
		shown,
		opts.deps ?? {},
	);
	checks.push(
		database,
		redis,
		schema,
		checkProviders(env),
		checkTunnel(env, config),
		await checkRoute(config),
	);
	return checks;
};

/** Prints the checks: the `{ checks }` document in json mode, otherwise one pass/warn/fail line each with its fix. */
export const renderChecks = (checks: Check[], output: Output): void => {
	if (output.json) {
		output.result({ checks });
		return;
	}
	for (const check of checks) {
		const text = `${TITLES[check.id]}: ${check.message}${check.fix === undefined ? "" : `\nfix: ${check.fix}`}`;
		if (check.status === "pass") output.success(text);
		else if (check.status === "warn") output.warn(text);
		else output.error(text);
	}
};

export default defineCommand({
	meta: {
		name: "doctor",
		description: "Check your Senly setup and say how to fix what's wrong",
	},
	args: sharedArgs,
	run: async ({ args }) => {
		const output = createOutput({ json: args.json });
		output.intro("Senly doctor");
		const spinner = output.spinner();
		spinner.start("Checking your setup");
		const checks = await runChecks({
			cwd: args.cwd ?? process.cwd(),
			config: args.config,
		});
		spinner.stop(`Ran ${checks.length} checks`);
		renderChecks(checks, output);
		const failed = checks.filter((check) => check.status === "fail").length;
		const warned = checks.filter((check) => check.status === "warn").length;
		output.outro(
			failed + warned === 0
				? "All checks passed"
				: [
						failed > 0 ? `${failed} failed` : "",
						warned > 0 ? `${warned} warning${warned === 1 ? "" : "s"}` : "",
					]
						.filter(Boolean)
						.join(", "),
		);
		if (failed > 0) {
			await flushOutput();
			process.exit(EXIT.failure);
		}
	},
});
