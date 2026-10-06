import { relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { diffSchema, introspect, type LiveSchema } from "@senly/schema/engine";
import { defineCommand } from "citty";

import { type LoadedConfig, discoverConfig } from "../core/config";
import { resolveDevApp } from "../core/dev-app";
import { CliError, EXIT, toCliError } from "../core/errors";
import { sharedArgs } from "../core/flags";
import { createOutput, flushOutput, type Output } from "../core/output";
import { readEnvFiles } from "../core/project";
import { type Database, openDatabase } from "./database";

export type CheckStatus = "pass" | "warn" | "fail";

export type CheckId =
	| "runtime"
	| "config"
	| "secret"
	| "database"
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
const MIN_NODE_MAJOR = 20;
const RERUN = "npx @senly/cli doctor";

const PROVIDER_KEYS = [
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_PASS_KEY",
];
const TUNNEL_KEYS = [
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
];

const TITLES = {
	runtime: "Runtime",
	config: "Config",
	secret: "Webhook secret",
	database: "Database",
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

const checkRuntime = (): Check => {
	const bun = process.versions.bun;
	if (bun !== undefined) return pass("runtime", `Bun ${bun}`);
	const node = process.versions.node;
	if (Number(node.split(".")[0]) >= MIN_NODE_MAJOR)
		return pass("runtime", `Node ${node}`);
	return {
		id: "runtime",
		status: "fail",
		message: `Node ${node} is too old`,
		fix: `install Node ${MIN_NODE_MAJOR} or later, then rerun ${RERUN}`,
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
		fix: `add ${absent.join(", ")} to .env, or run npx @senly/cli init --tunnel`,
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
				message:
					error instanceof CliError
						? `${error.message}: ${error.why}`
						: toCliError(error).why,
				fix:
					error instanceof CliError
						? error.fix
						: `edit the database option in ${shown}, then rerun ${RERUN}`,
			},
			skipped(
				"schema",
				"the database isn't connected",
				`fix the database check, then rerun ${RERUN}`,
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
				message: `Couldn't reach the database: ${toCliError(error).why}`,
				fix: `start your database or fix its connection settings, then rerun ${RERUN}`,
			},
			skipped(
				"schema",
				"the database isn't connected",
				`fix the database check, then rerun ${RERUN}`,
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
		const pending = plan.statements.length;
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
				fix: "npx @senly/cli migrate",
			},
		];
	} catch (error) {
		return [
			reached,
			{
				id: "schema",
				status: "fail",
				message: `Couldn't compare the schema: ${toCliError(error).why}`,
				fix: "npx @senly/cli migrate --dry-run",
			},
		];
	}
};

const checkRoute = async (config: LoadedConfig): Promise<Check> => {
	let apiURL: string;
	try {
		({ apiURL } = resolveDevApp(config, { url: undefined, rerun: RERUN }));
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
			fix: `start your dev server, then rerun ${RERUN}`,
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
			fix: `mount billing.handler at ${mountPath} in your app (npx @senly/cli init writes it for you)`,
		};
	}
	return {
		id: "route",
		status: "warn",
		message: `${url} answered ${response.status}`,
		fix: `check your dev server logs, then rerun ${RERUN}`,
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
			message:
				error instanceof CliError
					? `${error.message}: ${error.why}`
					: toCliError(error).why,
			fix: error instanceof CliError ? error.fix : "npx @senly/cli init",
		});
	}

	// .env files count even when the config didn't load; the shell wins, as in discoverConfig.
	const env = { ...(await readEnvFiles(opts.cwd)), ...process.env };
	checks.push(checkSecret(env, config));

	if (config === null) {
		const fix = `fix the config check, then rerun ${RERUN}`;
		checks.push(
			skipped("database", "the config didn't load", fix),
			skipped("schema", "the config didn't load", fix),
			checkProviders(env),
			skipped("tunnel", "the config didn't load", fix),
			skipped("route", "the config didn't load", fix),
		);
		return checks;
	}

	const shown = relative(opts.cwd, config.path) || config.path;
	checks.push(
		...(await checkDatabase(config, shown, opts.deps ?? {})),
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
