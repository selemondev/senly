import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import {
	accountsMatch,
	checkProviderNetworks,
	describeProviders,
	foldNetworkChecks,
	inspectProviders,
	type InstanceMode,
	LEGACY_PAYMENT_JOB_TYPES,
	type LegacyQueueJobSummary,
	type NetworkCheckRow,
	LossyDecimalError,
	openPoolReader,
	parseLegacyJobType,
	type InflowQueryResult,
	type ProvidersReport,
	reconcileInflowsWithQuery,
	readX402FacilitatorSettings,
	refuseLossyDecimals,
	type SenlyOptions,
	supportsExactV2,
	X402_FACILITATOR_URL_VARIABLE,
	x402SupportedSchema,
} from "@senly/core";
import {
	OptionalPackageMissingError,
	SenlyEnvEncryptedError,
} from "@senly/core/errors";
import { checkTunnelPermission } from "@senly/core/plugins";
import {
	checkWebhookEndpointSecrets,
	findWebhookSecretProblem,
} from "@senly/core/security";
import { stateOfMigrationStep } from "@senly/machines";
import type { TunnelStatus } from "@senly/machines/tunnel/tunnel.machine";
import { providersByKey } from "@senly/provider";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { DARAJA_PROVIDER_ID, paybillBaseURL } from "@senly/provider/daraja";
import {
	diffSchema,
	introspect,
	type LiveSchema,
	type SchemaInput,
	toSchemaIR,
} from "@senly/schema/engine";

import {
	type LoadedConfig,
	discoverConfig,
	instanceSecret,
	providerSettings,
} from "../core/config";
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
import { auditEnvFiles, type Finding } from "../core/env-files";
import { CliError, toCliError } from "../core/errors";
import { DOCS } from "../core/links";
import { looksLikeSenly, unofficialPackages } from "../core/official-packages";
import type { Output } from "../core/output";
import {
	detectFramework,
	detectPackageManager,
	detectProject,
	type ProjectEnv,
	readProjectEnv,
} from "../core/project";
import { plain } from "../core/redact";
import { cli, invokingRunner, quote } from "../core/runner";
import type { ResolvedRuntime } from "../core/runtime";
import { noteRun } from "../core/telemetry";
import { defineCommand } from "../framework/command";
import { t } from "../framework/schema";
import {
	pendingSteps,
	type Retiring,
	retiringOf,
	UndeclaredStepTablesError,
} from "../migrations/run-steps";
import { readMigrationState } from "../migrations/state";
import { MIGRATION_STEPS } from "../migrations/steps";
import { type Database, mysqlAuthFix, openDatabase } from "./database";
import { parseHttpRpcUrls, readChainHeadNumber } from "./dev/rpc";
import { readSolanaSlot } from "./dev/solana-rpc";
import { detectDatabase, detectRedis } from "./init/detect-stack";
import { planInit, readDependencies } from "./init/plan";
import { REDIS_LABELS, type RedisId } from "./init/stack";
import { countChanges } from "./migration";
import {
	readPaybillRegistration,
	type StoredPaybillRegistration,
} from "./paybill-registration";

export const CHECK_STATUSES = ["pass", "warn", "fail", "skip"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export const CHECK_IDS = [
	"runtime",
	"envFiles",
	"config",
	"secret",
	"walletConnect",
	"packages",
	"database",
	"decimals",
	"redis",
	"schema",
	"migration",
	"endpointSecrets",
	"instanceMode",
	"providerReport",
	"paybillUrls",
	"localChains",
	"x402",
	"receipts",
	"goLive",
	"vatBasis",
	"tunnel",
	"route",
] as const;

export type CheckId = (typeof CHECK_IDS)[number];

export interface Check {
	id: CheckId;
	status: CheckStatus;
	message: string;
	summary?: string;
	findings?: Finding[];
	detail?: string;
	alert?: string;
	fix?: string;
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface RedisPingInput {
	url: string;
	cwd: string;
	timeoutMs: number;
	queuePrefix?: string;
}

export interface RedisProbeResult {
	clusterEnabled?: boolean | null;
	maxmemoryPolicy?: string | null;
	appendonly?: boolean | null;
	save?: string | null;
}

const withTarget = (check: Check, target: DatabaseTarget): Check => {
	const alert = nonLocalWarning(target, "doctor reads it.");
	const next: Check = { ...check };
	if (target.url !== null) {
		next.detail = `${target.url} from ${target.source}`;
	}
	if (alert !== null) {
		next.alert = alert;
	}
	return next;
};

type LocalChainFamily = "evm" | "solana";

export interface DoctorDeps {
	openDatabase?: typeof openDatabase;
	checkTunnelPermission?: typeof checkTunnelPermission;
	checkProviderNetworks?: typeof checkProviderNetworks;
	resolveProjectPackage?: (name: string) => boolean;
	readLocalChainHead?: (
		rpcUrl: string,
		family: LocalChainFamily,
	) => Promise<bigint>;
	pingRedis?: (input: RedisPingInput) => Promise<RedisProbeResult | void>;
	findLegacyJobs?: (input: RedisPingInput) => Promise<LegacyQueueJobSummary[]>;
	fetch?: Fetcher;
	now?: Date;
}

const ROUTE_PROBE = "/reference";
const ROUTE_TIMEOUT_MS = 2000;
const DATABASE_TIMEOUT_MS = 5000;
const REDIS_TIMEOUT_MS = 5000;
const NETWORK_CHECK_TIMEOUT_MS = 5000;
const MIN_NODE_MAJOR = 24;
const rerun = (): string => cli("doctor");

const PACKAGES_URL = `${DOCS}/manual-setup#install`;

const REDIS_KEYS = {
	upstash: ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "REDIS_URL"],
	ioredis: ["REDIS_URL"],
} as const satisfies Record<RedisId, readonly string[]>;

const TITLES = {
	runtime: "Runtime",
	envFiles: "Env files",
	config: "Config",
	secret: "Instance secret",
	walletConnect: "WalletConnect project id",
	packages: "Packages",
	database: "Database",
	decimals: "Decimals",
	redis: "Redis",
	schema: "Schema",
	migration: "Migration",
	endpointSecrets: "Endpoint secrets",
	instanceMode: "Instance mode",
	providerReport: "Providers",
	paybillUrls: "Paybill URLs",
	localChains: "Local chains",
	x402: "x402 facilitator",
	receipts: "Receipts",
	goLive: "Go live",
	vatBasis: "VAT basis",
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
	status: "skip",
	message: `Skipped: ${reason}`,
	fix,
});

// STRUCTURAL: formats any thrown value from try/catch blocks into a user-facing check message.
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
				? "No Senly packages found"
				: `${official} official Senly ${official === 1 ? "package" : "packages"}`,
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
	const fromEnv = Boolean(env.SENLY_SECRET);
	const options = config?.instance.options ?? {};
	const fromOptions = "secret" in options;
	if (fromOptions) {
		return {
			id: "secret",
			status: "fail",
			message: "The secret option in createSenly was removed",
			fix: "remove secret from createSenly and set SENLY_SECRET in .env (or run `npx @senly/cli upgrade`)",
		};
	}
	if (!fromEnv) {
		return {
			id: "secret",
			status: "fail",
			message: "SENLY_SECRET isn't set",
			fix: "add SENLY_SECRET to .env (generate one with `openssl rand -hex 32`)",
		};
	}
	const value = env.SENLY_SECRET;
	const problem =
		value !== undefined &&
		Object.prototype.toString.call(value) === "[object String]"
			? findWebhookSecretProblem(value)
			: "is not a string";
	if (problem !== undefined) {
		return {
			id: "secret",
			status: "fail",
			message: `SENLY_SECRET ${problem}`,
			fix: "replace it with the output of `openssl rand -hex 32`, then run rotate_secret on every endpoint that has its own secret",
		};
	}
	return pass("secret", "SENLY_SECRET is set");
};

export const checkWalletConnect = (
	env: Env,
	config: LoadedConfig | null,
): Check => {
	const options = config?.instance.options ?? {};
	const fromOptions =
		"walletConnectProjectId" in options &&
		Boolean(String(options.walletConnectProjectId ?? "").trim());
	const fromEnv = Boolean(env.SENLY_WALLETCONNECT_PROJECT_ID?.trim());
	return pass("walletConnect", fromOptions || fromEnv ? "set" : "not set");
};

const isString = (value: unknown): value is string =>
	Object.prototype.toString.call(value) === "[object String]";

const checkEndpointSecrets = async (
	database: Database,
	secret: string,
): Promise<Check> => {
	let rows: Awaited<ReturnType<Database["query"]>>["rows"];
	try {
		({ rows } = await within(
			database.query(
				"SELECT id, secret_sealed, previous_secret_sealed, previous_secret_expires_at FROM webhook_endpoints WHERE deleted = false AND secret_sealed IS NOT NULL",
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
			expiresAt instanceof Date || isString(expiresAt)
				? new Date(expiresAt)
				: null;
		const check = checkWebhookEndpointSecrets(
			{
				secret_sealed: String(current),
				previous_secret_sealed: isString(previous) ? previous : null,
				previous_secret_expires_at: previousExpiresAt,
			},
			secret,
			now,
		);
		if (check === "current_unreadable") unreadable.push(endpointId);
		if (check === "previous_unreadable") previousUnreadable.push(endpointId);
		if (check === "ok") opened += 1;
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
			fix: "wait for the rotation window to end, or rotate the endpoint secret with POST /webhook-endpoints/:id/rotate_secret and expires_in_hours 0",
		};
	}
	return pass(
		"endpointSecrets",
		opened === 0
			? "No webhook endpoint to check"
			: `Secrets of ${opened} endpoint${opened === 1 ? "" : "s"} open with the instance secret`,
	);
};

const checkDecimals = async (
	database: Database,
	configured: SenlyOptions["database"],
): Promise<Check> => {
	try {
		const reader = (await openPoolReader(configured)) ?? {
			dialect: database.dialect,
			rows: async (statement: string) => (await database.query(statement)).rows,
		};
		await within(
			refuseLossyDecimals(reader),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		);
	} catch (error) {
		if (error instanceof LossyDecimalError) {
			return {
				id: "decimals",
				status: "fail",
				message: describeError(error),
				fix: `remove the custom pg NUMERIC (type 1700) parser or the mysql2 decimalNumbers option, then rerun ${rerun()}`,
			};
		}
		return {
			id: "decimals",
			status: "fail",
			message: `Couldn't read a decimal value back: ${describeError(error)}`,
			fix: `check the database connection, then rerun ${rerun()}`,
		};
	}
	return pass("decimals", "A 38-digit decimal reads back unchanged");
};

const FINDING_RANK = { pass: 0, skip: 0, warn: 1, fail: 2 } as const;

const worst = (findings: readonly Finding[]): CheckStatus =>
	findings.reduce<CheckStatus>(
		(status, item) =>
			FINDING_RANK[item.status] > FINDING_RANK[status] ? item.status : status,
		"pass",
	);

const tally = (findings: readonly Finding[]): string => {
	const problems = findings.filter((item) => item.status === "fail").length;
	const warnings = findings.length - problems;
	return [
		problems > 0 ? `${problems} problem${problems === 1 ? "" : "s"}` : "",
		warnings > 0 ? `${warnings} warning${warnings === 1 ? "" : "s"}` : "",
	]
		.filter(Boolean)
		.join(", ");
};

const NEEDS_DECRYPTION = [
	"no_key_source",
	"decryption_failed",
	"ciphertext_in_process_env",
];

const checkEnvFiles = (findings: Finding[], projectEnv: ProjectEnv): Check => ({
	id: "envFiles",
	status: worst(findings),
	message:
		findings.length > 0
			? tally(findings)
			: projectEnv.files.length > 0
				? `Read ${projectEnv.files.join(", ")}`
				: "No env files",
	findings,
});

const providerFinding = (
	fields: Pick<Finding, "code" | "status" | "message"> & Partial<Finding>,
): Finding => ({
	file: null,
	line: null,
	variables: [],
	next: [],
	docs: null,
	userActionRequired: true,
	...fields,
});

type NetworkReport = ProvidersReport["providers"][number]["networks"][number];

type NetworkReason = NetworkReport["reasons"][number];

const reasonText = (reason: NetworkReason): string => {
	switch (reason.type) {
		case "missing_variable":
			return `${[reason.variable, ...(reason.alternatives ?? [])].join(" or ")} is missing`;
		case "invalid_variable":
			return `${reason.variable} is invalid (${reason.code}). ${reason.fix}`;
		case "missing_package":
			return `${reason.package} is not installed`;
		case "package_load_failed":
			return `${reason.package} failed to load (${reason.errorClass})`;
		case "test_network_on_live_instance":
			return "a test network can't run on a live instance";
		case "instance_mode_changed":
			return `the database is in ${reason.stored} mode`;
		case "receiving_account_changed":
			return "the receiving account changed";
	}
};

const reasonVariables = (reasons: readonly NetworkReason[]): string[] =>
	reasons.flatMap((reason) =>
		reason.type === "missing_variable"
			? [reason.variable, ...(reason.alternatives ?? [])]
			: reason.type === "invalid_variable"
				? [reason.variable]
				: [],
	);

const networkLabel = (row: NetworkCheckRow): string =>
	row.providerName === row.networkName
		? row.providerName
		: `${row.providerName} ${row.networkName}`;

export interface StoredNetworkHealthRow {
	provider: string;
	network: string;
	status: string;
	code: string | null;
}

export const projectResolvesPackage =
	(cwd: string) =>
	(name: string): boolean => {
		const projectRequire = createRequire(join(cwd, "package.json"));
		for (const specifier of [name, `${name}/package.json`]) {
			try {
				projectRequire.resolve(specifier);
				return true;
			} catch {
				continue;
			}
		}
		return false;
	};

export const requireProjectPackages = (
	report: ProvidersReport,
	resolves: (name: string) => boolean,
): ProvidersReport => ({
	...report,
	providers: report.providers.map((provider) => {
		if (provider.status !== "active") return provider;
		const missing = provider.packages.filter((entry) => !resolves(entry.name));
		if (!missing.length) return provider;
		const reasons = missing.map(({ name }) => ({
			type: "missing_package" as const,
			package: name,
			install: {
				...new OptionalPackageMissingError(name, provider.name).installCommands,
			},
		}));
		return {
			...provider,
			status: "inactive" as const,
			packages: provider.packages.map((entry) =>
				missing.includes(entry) ? { ...entry, loaded: false } : entry,
			),
			networks: provider.networks.map((network) =>
				network.state === "unset"
					? network
					: {
							...network,
							state: "peer_missing" as const,
							reasons,
						},
			),
		};
	}),
});

export const registerProviderHint =
	"No payment provider is registered. Add one to providers in createSenly.";

export const providerFailureMessage = (error: Error | null): string => {
	if (error instanceof SenlyEnvEncryptedError)
		return "Resolve encrypted provider settings and secret references before checking payment providers.";
	if (error && "code" in error) {
		switch (error.code) {
			case "AMBIGUOUS_PAYMENT_CHANNEL":
				return "Two providers offer the same payment channel for one currency. Set the channel option so only one provider handles each channel per currency.";
			case "INVALID_TUNNEL_HOSTNAME":
				return "Use a DNS hostname without a scheme, path or port for cloudflare() or SENLY_TUNNEL_CLOUDFLARE_HOSTNAME.";
		}
	}
	return "Couldn't check payment providers. Check the billing file, credentials and callback URL settings.";
};

export const checkProviderReport = (
	report: ProvidersReport,
	networks: readonly NetworkCheckRow[],
	unhealthyNetworks: readonly StoredNetworkHealthRow[] = [],
): Check => {
	const findings: Finding[] = [];
	const active = report.providers.filter(
		(provider) => provider.status === "active",
	);
	const testOnly =
		report.providers.length > 0 &&
		report.providers.every((provider) => provider.testClockOnly);
	if (active.length === 0 && !testOnly) {
		findings.push(
			providerFinding({
				code: "no_provider_active",
				status: "fail",
				message:
					report.providers.length === 0
						? registerProviderHint
						: "No payment provider is active. Check the registered providers and their environment variables.",
			}),
		);
	}
	for (const provider of report.providers) {
		for (const network of provider.networks) {
			const label =
				provider.networks.length === 1
					? provider.name
					: `${provider.name} ${network.name}`;
			if (network.state !== "active" && network.state !== "unset") {
				const install = network.reasons.flatMap((reason) =>
					reason.type === "missing_package"
						? [reason.install[invokingRunner() ?? "npm"]]
						: [],
				);
				findings.push(
					providerFinding({
						code: "network_inactive",
						status: "fail",
						variables: reasonVariables(network.reasons),
						message: `${label} is inactive: ${network.reasons.map(reasonText).join("; ")}.`,
						next: install.map((command) => ({
							command,
							argv: command.split(" "),
						})),
						userActionRequired: install.length === 0,
					}),
				);
			}
			if (network.state === "active" && network.warnings.length > 0) {
				findings.push(
					providerFinding({
						code: "network_warning",
						status: "warn",
						variables: reasonVariables(network.warnings),
						message: `${label}: ${network.warnings.map(reasonText).join("; ")}.`,
					}),
				);
			}
		}
	}
	const fold = foldNetworkChecks(networks);
	const failedKeys = new Set<string>();
	for (const row of fold.failed) {
		failedKeys.add(row.network.toLowerCase());
		findings.push(
			providerFinding({
				code: "network_check_failed",
				status: "fail",
				message: `${networkLabel(row)} failed its check (${row.code ?? "no code"}).`,
			}),
		);
	}
	for (const row of unhealthyNetworks) {
		if (row.status !== "unhealthy") continue;
		if (failedKeys.has(row.network.toLowerCase())) continue;
		const matchedProvider = report.providers.find(
			(provider) =>
				provider.adapterId.toLowerCase() === row.provider.toLowerCase() ||
				provider.key.toLowerCase() === row.provider.toLowerCase(),
		);
		const matchedNetwork = matchedProvider?.networks.find(
			(candidate) => candidate.id.toLowerCase() === row.network.toLowerCase(),
		);
		const label = matchedProvider
			? matchedNetwork && matchedProvider.networks.length > 1
				? `${matchedProvider.name} ${matchedNetwork.name}`
				: (matchedNetwork?.name ?? matchedProvider.name)
			: `${row.provider} ${row.network}`;
		findings.push(
			providerFinding({
				code: "network_unhealthy",
				status: "fail",
				message: `${label} is unhealthy (${row.code ?? "no code"}).`,
			}),
		);
	}
	for (const row of fold.inconclusive) {
		findings.push(
			providerFinding({
				code: "network_check_inconclusive",
				status: "warn",
				message: `${networkLabel(row)} gave no answer to its check (${row.code ?? "no code"}). Run the doctor again when the provider is reachable.`,
				next: [{ command: rerun(), argv: rerun().split(" ") }],
				userActionRequired: false,
			}),
		);
	}
	for (const row of networks) {
		if (row.warnings.length === 0) continue;
		findings.push(
			providerFinding({
				code: "network_check_warning",
				status: "warn",
				message: `${networkLabel(row)} has check warnings: ${row.warnings.join(", ")}.`,
			}),
		);
	}
	const counts = `${fold.passed.length} passed, ${fold.failed.length} failed, ${fold.inconclusive.length} inconclusive`;
	return {
		id: "providerReport",
		status: worst(findings),
		message: testOnly
			? "Payment simulators are available on test clocks only"
			: active.length === 0
				? "No provider is active"
				: `${active.map((provider) => provider.name).join(", ")} active. Network checks: ${counts}`,
		findings,
	};
};

export const checkInstanceMode = (
	storedMode: InstanceMode | null,
	report: ProvidersReport,
): Check => {
	if (storedMode === null) {
		return pass(
			"instanceMode",
			report.mode === "none"
				? "No mode stored yet"
				: `No mode stored yet. The environment selects ${report.mode} mode`,
		);
	}
	if (report.mode === "none" || report.mode === storedMode) {
		return pass("instanceMode", `The database is in ${storedMode} mode`);
	}
	return {
		id: "instanceMode",
		status: "fail",
		message: `The database is in ${storedMode} mode and the environment selects ${report.mode} mode`,
		findings: [
			providerFinding({
				code: "instance_mode_changed",
				status: "fail",
				message: `A database used in ${storedMode} mode is never used in ${report.mode} mode. Point DATABASE_URL at a database for ${report.mode} mode.`,
			}),
		],
	};
};

export const checkPaybillUrls = (input: {
	report: ProvidersReport | null;
	shortCode: string | null;
	baseURL: string | null;
	stored: StoredPaybillRegistration | null | undefined;
}): Check => {
	if (input.report === null) {
		return skipped(
			"paybillUrls",
			"the provider check failed",
			`fix the providerReport check, then rerun ${rerun()}`,
		);
	}
	const daraja = input.report.providers.find(
		(provider) =>
			provider.callbacks?.some((c) => c.name === "c2bConfirmation") ||
			(provider.adapterId.toLowerCase() === DARAJA_PROVIDER_ID &&
				!provider.callbacks),
	);
	if (daraja?.status !== "active") {
		return pass("paybillUrls", "M-PESA isn't active");
	}
	if (input.stored === undefined) {
		return skipped(
			"paybillUrls",
			"the database or schema check didn't pass",
			`fix the database and schema checks, then rerun ${rerun()}`,
		);
	}
	const registerUrls = cli("paybill", "register-urls");
	if (input.stored === null || input.stored.shortCode !== input.shortCode) {
		return {
			id: "paybillUrls",
			status: "warn",
			message: `paybill register-urls has never run for short code ${input.shortCode ?? "(unset)"}`,
			detail:
				"M-PESA sends paybill payments only to the URLs registered for the short code.",
			fix: registerUrls,
		};
	}
	if (input.stored.baseURL !== input.baseURL) {
		return {
			id: "paybillUrls",
			status: "warn",
			message: `The paybill URLs were registered for ${input.stored.baseURL ?? "an unknown address"}, and the app's address is now ${input.baseURL ?? "unset"}`,
			detail: "M-PESA still sends paybill payments to the old URLs.",
			fix: registerUrls,
		};
	}
	if (daraja.callbacks) {
		const callback = (name: string) =>
			daraja.callbacks?.find((route) => route.name === name)?.url;
		if (
			!input.stored.confirmationURL ||
			!input.stored.validationURL ||
			callback("c2bConfirmation") !== input.stored.confirmationURL ||
			callback("c2bValidation") !== input.stored.validationURL
		) {
			return {
				id: "paybillUrls",
				status: "warn",
				message:
					"The registered paybill URLs do not match the current callback paths.",
				detail:
					"Check the provider name and register both callback URLs again.",
				fix: registerUrls,
			};
		}
	}
	return pass(
		"paybillUrls",
		`Registered for ${input.baseURL} on ${input.stored.recordedAt.toISOString().slice(0, 10)}`,
	);
};

export interface X402NetworkRow {
	network: string;
	kind: string;
}

export const readX402Networks = async (
	database: Database,
): Promise<X402NetworkRow[]> => {
	const { rows } = await database.query(
		"select distinct network, asset_id from x402_payments",
	);
	return rows.flatMap((row) => {
		const assetId = row.asset_id == null ? "" : String(row.asset_id);
		const slash = assetId.indexOf("/");
		return row.network == null || slash <= 0
			? []
			: [{ network: String(row.network), kind: assetId.slice(0, slash) }];
	});
};

export const activeX402Networks = (
	rows: readonly X402NetworkRow[],
	report: {
		providers: readonly {
			networks: readonly { id: string; state: string }[];
		}[];
	},
): string[] => {
	const active = new Set(
		report.providers.flatMap((provider) =>
			provider.networks.flatMap((network) =>
				network.state === "active" ? [network.id] : [],
			),
		),
	);
	return [
		...new Set(
			rows.flatMap((row) => (active.has(row.network) ? [row.kind] : [])),
		),
	].sort();
};

const X402_SUPPORTED_TIMEOUT_MS = 5000;

export const checkX402 = async (input: {
	env: Env;
	mode: InstanceMode | "none";
	storedMode: InstanceMode | null;
	networks: readonly string[] | undefined;
	deps?: DoctorDeps;
}): Promise<Check> => {
	const settings = readX402FacilitatorSettings(
		Object.fromEntries(
			Object.entries(input.env).filter(
				(entry): entry is [string, string] => entry[1] !== undefined,
			),
		),
		{ mode: input.mode, storedMode: input.storedMode },
	);
	if (settings.state === "unset") {
		return pass("x402", `${X402_FACILITATOR_URL_VARIABLE} isn't set`);
	}
	const fixUrl = `set ${X402_FACILITATOR_URL_VARIABLE} to the facilitator's https URL, then rerun ${rerun()}`;
	if (settings.state === "invalid") {
		if (
			settings.issue.type === "invalid_variable" &&
			settings.issue.code === "X402_FACILITATOR_TOKEN_INVALID"
		) {
			return {
				id: "x402",
				status: "fail",
				message:
					"SENLY_X402_FACILITATOR_TOKEN must hold printable characters only, with no spaces",
				fix: `set SENLY_X402_FACILITATOR_TOKEN to the facilitator's bearer token, then rerun ${rerun()}`,
			};
		}
		return {
			id: "x402",
			status: "fail",
			message:
				settings.issue.type !== "invalid_variable"
					? `${X402_FACILITATOR_URL_VARIABLE} is invalid`
					: settings.issue.code === "X402_FACILITATOR_URL_NOT_HTTPS"
						? `${X402_FACILITATOR_URL_VARIABLE} must use https outside development and test`
						: `${X402_FACILITATOR_URL_VARIABLE} must be an http or https URL with no credentials, query or fragment`,
			fix: fixUrl,
		};
	}
	const { origin } = settings;
	const unanswered = (why: string): Check => ({
		id: "x402",
		status: "fail",
		message: `The facilitator at ${origin} didn't answer GET /supported: ${why}`,
		fix: `start the facilitator or fix ${X402_FACILITATOR_URL_VARIABLE}, then rerun ${rerun()}`,
	});
	const headers = new Headers({ accept: "application/json" });
	if (settings.token !== null) {
		headers.set("authorization", `Bearer ${settings.token}`);
	}
	let response: Response;
	try {
		response = await (input.deps?.fetch ?? fetch)(`${settings.url}/supported`, {
			headers,
			redirect: "error",
			signal: AbortSignal.timeout(X402_SUPPORTED_TIMEOUT_MS),
		});
	} catch (error) {
		return unanswered(
			error instanceof Error && error.name === "TimeoutError"
				? `no answer within ${X402_SUPPORTED_TIMEOUT_MS / 1000}s`
				: "the connection failed",
		);
	}
	if (!response.ok) {
		await response.body?.cancel();
		return unanswered(`it answered ${response.status}`);
	}
	const parsed = x402SupportedSchema.safeParse(
		await response.json().catch(() => null),
	);
	if (!parsed.success) return unanswered("the answer has no kinds list");
	const { kinds } = parsed.data;
	if (input.networks === undefined) {
		return {
			id: "x402",
			status: "warn",
			message: `The facilitator at ${origin} answers with ${kinds.length} kind${kinds.length === 1 ? "" : "s"}, and the networks with x402 payments couldn't be read`,
			fix: `fix the database and schema checks, then rerun ${rerun()}`,
		};
	}
	const missing = input.networks.filter(
		(network) => !supportsExactV2(kinds, network),
	);
	if (missing.length > 0) {
		return {
			id: "x402",
			status: "fail",
			message: `The facilitator at ${origin} lists no exact kind for ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} active and ${missing.length === 1 ? "has" : "have"} x402 payments`,
			fix: `point ${X402_FACILITATOR_URL_VARIABLE} at a facilitator that supports ${missing.join(", ")}, then rerun ${rerun()}`,
		};
	}
	return pass(
		"x402",
		input.networks.length === 0
			? `The facilitator at ${origin} answers with ${kinds.length} kind${kinds.length === 1 ? "" : "s"}`
			: `The facilitator at ${origin} supports exact on ${input.networks.join(", ")}`,
	);
};

const readInstanceMode = async (
	database: Database,
): Promise<InstanceMode | null> => {
	const { rows } = await database.query(
		"select mode from payment_instance_state",
	);
	const mode = rows[0]?.mode;
	return mode === "live" || mode === "test" ? mode : null;
};

const readUnhealthyNetworks = async (
	database: Database,
): Promise<StoredNetworkHealthRow[]> => {
	const { rows } = await database.query(
		"select provider, network, status, code from provider_network_health where status = 'unhealthy' order by provider, network",
	);
	const result: StoredNetworkHealthRow[] = [];
	for (const row of rows) {
		const provider = row.provider == null ? "" : String(row.provider).trim();
		const network = row.network == null ? "" : String(row.network).trim();
		if (provider.length === 0 || network.length === 0) continue;
		const status =
			row.status == null
				? "unhealthy"
				: String(row.status).trim() || "unhealthy";
		const code = row.code == null ? null : String(row.code);
		result.push({ provider, network, status, code });
	}
	return result;
};

export interface StoredWatchCursorRow {
	provider: string;
	network: string;
	account: string;
	stream: string;
	positionOrder: bigint;
}

const readWatchCursors = async (
	database: Database,
): Promise<StoredWatchCursorRow[]> => {
	const { rows } = await database.query(
		"select provider, network, account, stream, position_order from provider_watch_cursors order by provider, network, stream",
	);
	const result: StoredWatchCursorRow[] = [];
	for (const row of rows) {
		const provider = row.provider == null ? "" : String(row.provider).trim();
		const network = row.network == null ? "" : String(row.network).trim();
		const account = row.account == null ? "" : String(row.account).trim();
		const stream = row.stream == null ? "" : String(row.stream).trim();
		const rawOrder =
			row.position_order == null ? "" : String(row.position_order).trim();
		if (
			provider.length === 0 ||
			network.length === 0 ||
			!/^\d+$/.test(rawOrder)
		) {
			continue;
		}
		result.push({
			provider,
			network,
			account,
			stream,
			positionOrder: BigInt(rawOrder),
		});
	}
	return result;
};

export const checkLocalChains = async (input: {
	env: Env;
	report: ProvidersReport | null;
	cursors: readonly StoredWatchCursorRow[];
	deps?: DoctorDeps;
}): Promise<Check> => {
	const localNetworks = describeProviders(PROVIDER_CATALOG).flatMap(
		(provider) =>
			provider.networks.flatMap((network) =>
				network.local === true ? [{ provider, network }] : [],
			),
	);
	const configuredLocal: {
		id: string;
		slug: string;
		name: string;
		family: LocalChainFamily;
		rpcUrl: string | null;
		cursors: StoredWatchCursorRow[];
	}[] = [];

	for (const { provider, network } of localNetworks) {
		const rpcVarName = network.variables.find((name) =>
			name.endsWith("_RPC_URLS"),
		);
		const rawRpc =
			rpcVarName !== undefined ? (input.env[rpcVarName]?.trim() ?? "") : "";
		const rpcUrl = rawRpc === "" ? null : (parseHttpRpcUrls(rawRpc)[0] ?? null);
		const matchingCursors = input.cursors.filter(
			(cursor) =>
				cursor.network === network.id || cursor.network === network.slug,
		);
		const isActive =
			input.report?.providers.some((provider) =>
				provider.networks.some(
					(candidate) =>
						candidate.id === network.id && candidate.state === "active",
				),
			) ?? false;
		if (isActive || rpcUrl !== null || matchingCursors.length > 0) {
			configuredLocal.push({
				id: network.id,
				slug: network.slug,
				name: network.name,
				family: provider.adapterId === "SOLANA" ? "solana" : "evm",
				rpcUrl,
				cursors: matchingCursors,
			});
		}
	}

	if (configuredLocal.length === 0) {
		return pass("localChains", "No local chains configured");
	}

	const findings: Finding[] = [];
	const readHead =
		input.deps?.readLocalChainHead ??
		((url: string, family: LocalChainFamily) => {
			const opts = {
				fetchFn: input.deps?.fetch,
				signal: AbortSignal.timeout(NETWORK_CHECK_TIMEOUT_MS),
			};
			return family === "solana"
				? readSolanaSlot(url, opts)
				: readChainHeadNumber(url, opts);
		});

	for (const local of configuredLocal) {
		if (local.rpcUrl === null) {
			if (local.cursors.length > 0) {
				findings.push(
					providerFinding({
						code: "local_rpc_unconfigured",
						status: "warn",
						message: `${local.name} has ${local.cursors.length} stored watch ${local.cursors.length === 1 ? "cursor" : "cursors"}, but its RPC URL isn't set so the local chain head couldn't be verified.`,
						userActionRequired: false,
					}),
				);
			}
			continue;
		}
		let head: bigint;
		try {
			head = await readHead(local.rpcUrl, local.family);
		} catch (error) {
			findings.push(
				providerFinding({
					code: "local_chain_unreachable",
					status: "warn",
					message: `Couldn't read ${local.name} head at ${local.rpcUrl}: ${describeError(error)}. Start it with ${cli("dev")}.`,
					userActionRequired: false,
				}),
			);
			continue;
		}
		for (const cursor of local.cursors) {
			if (cursor.positionOrder > head) {
				findings.push(
					providerFinding({
						code: "local_cursor_ahead_of_head",
						status: "warn",
						message: `${local.name} watch cursor (${cursor.stream}) is at block ${cursor.positionOrder}, ahead of the local chain head at block ${head}.`,
						userActionRequired: false,
					}),
				);
			}
		}
	}

	if (findings.length > 0) {
		return {
			id: "localChains",
			status: "warn",
			message:
				findings.length === 1
					? findings[0]!.message
					: `${findings.length} local chain warnings`,
			findings,
			fix: `clear the stale local row in provider_watch_cursors, restore .senly/dev state, or configure the local RPC URL, then rerun ${rerun()}`,
		};
	}

	const names = configuredLocal.map((item) => item.name).join(", ");
	const hasCursors = configuredLocal.some((item) => item.cursors.length > 0);
	return pass(
		"localChains",
		hasCursors
			? `${names} cursors match the local chain head`
			: `${names} RPC reachable; no watch cursors recorded yet`,
	);
};

export interface NetworkAccountRow {
	provider: string;
	network: string;
	account: string;
}

export interface GoLiveRows {
	pins: NetworkAccountRow[];
	settled: NetworkAccountRow[];
}

const networkAccountRows = (result: InflowQueryResult): NetworkAccountRow[] =>
	result.rows.map((row) => ({
		provider: row.provider == null ? "" : String(row.provider).trim(),
		network: row.network == null ? "" : String(row.network).trim(),
		account: row.account == null ? "" : String(row.account).trim(),
	}));

const readGoLiveRows = async (database: Database): Promise<GoLiveRows> => {
	const [pins, settled] = await Promise.all([
		database.query(
			"select provider, network, account from provider_network_accounts",
		),
		database.query(
			"select provider, network, account from payment_receipts where status = 'SETTLED' group by provider, network, account",
		),
	]);
	return {
		pins: networkAccountRows(pins),
		settled: networkAccountRows(settled),
	};
};

export const checkGoLive = (input: {
	report: ProvidersReport;
	pins: readonly NetworkAccountRow[];
	settled: readonly NetworkAccountRow[];
}): Check => {
	const findings: Finding[] = [];
	let liveNetworks = 0;
	for (const provider of input.report.providers) {
		for (const network of provider.networks) {
			if (network.mode !== "live" || network.state !== "active") continue;
			liveNetworks += 1;
			const pin = input.pins.find(
				(row) =>
					row.provider === provider.adapterId && row.network === network.id,
			);
			const settled =
				pin !== undefined &&
				input.settled.some(
					(row) =>
						row.provider === provider.adapterId &&
						row.network === network.id &&
						accountsMatch(row.account, pin.account),
				);
			if (settled) continue;
			findings.push(
				providerFinding({
					code: "go_live_unproven",
					status: "warn",
					message:
						pin === undefined
							? `${network.name} has no pinned receiving account and no settled receipt yet.`
							: `${network.name} has no settled receipt on its pinned account ${pin.account} yet.`,
				}),
			);
		}
	}
	if (findings.length > 0) {
		return {
			id: "goLive",
			status: "warn",
			message: `${findings.length} live ${findings.length === 1 ? "network has" : "networks have"} no settled receipt on the pinned account`,
			findings,
			fix: "settle one small live payment on each named network",
		};
	}
	return pass(
		"goLive",
		liveNetworks === 0
			? "No live networks active"
			: "Every live network has a settled receipt on its pinned account",
	);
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
		if (!(before instanceof Object)) {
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
	const plugin = config.instance.options.plugins?.find(
		(plugin) => plugin.id === "tunnel",
	);
	if (!plugin) return pass("tunnel", "Tunnel plugin isn't enabled");
	const hostname =
		plugin.cloudflare?.callbacks?.hostname ??
		env.SENLY_TUNNEL_CLOUDFLARE_HOSTNAME;
	if (plugin.cloudflare?.studio && !hostname)
		return pass(
			"tunnel",
			"Only Studio uses Cloudflare. No development callback relay is configured.",
		);
	if (env.NODE_ENV === "production")
		return pass("tunnel", "Live payment callbacks use the billing URL.");
	const relayKey = env.SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY;
	if (hostname && relayKey) {
		if (
			relayKey.length !== 43 ||
			Buffer.from(relayKey, "base64url").toString("base64url") !== relayKey ||
			relayKey === env.SENLY_CLOUDFLARE_STUDIO_RELAY_KEY
		)
			return {
				id: "tunnel",
				status: "fail",
				message: "The callback relay key is invalid or shared with Studio.",
				fix: "Set a separate 32-byte base64url key and deploy the callback Worker again.",
			};
		return tunnelFromApp(
			await readTunnelState(config),
			"The app uses a preconfigured callback relay key",
		);
	}
	if (hostname && hostname === plugin.cloudflare?.studio?.hostname) {
		if (!env.SENLY_TUNNEL_CLOUDFLARE_TOKEN?.trim())
			return {
				id: "tunnel",
				status: "fail",
				message: "Missing the shared Worker connection credentials",
				fix: "Set SENLY_TUNNEL_CLOUDFLARE_TOKEN or SENLY_TUNNEL_CLOUDFLARE_RELAY_KEY in the app environment.",
			};
		return tunnelFromApp(
			await readTunnelState(config),
			"Studio and test callbacks share a Cloudflare Worker",
		);
	}
	const absent = TUNNEL_KEYS.filter((key) =>
		key === "SENLY_TUNNEL_CLOUDFLARE_HOSTNAME"
			? !hostname?.trim()
			: !env[key]?.trim(),
	);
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

export type RedisConfigReply =
	| readonly string[]
	| Readonly<Record<string, string>>
	| null;

export interface RedisPipeline {
	hget(key: string, field: string): RedisPipeline;
	exec(): Promise<Array<[Error | null, string | null]> | null>;
}

export interface RedisConnection {
	connect(): Promise<void>;
	ping(): Promise<string>;
	info(section?: string): Promise<string>;
	config(command: "GET", parameter: string): Promise<RedisConfigReply>;
	lrange?(key: string, start: number, stop: number): Promise<string[]>;
	zrange?(key: string, start: number, stop: number): Promise<string[]>;
	hget?(key: string, field: string): Promise<string | null>;
	pipeline?(): RedisPipeline;
	disconnect(): void;
	on(event: "error", listener: (error: Error) => void): void;
}

interface RedisClientOptions {
	lazyConnect: boolean;
	connectTimeout: number;
	maxRetriesPerRequest: number;
	enableOfflineQueue: boolean;
	retryStrategy: () => null;
}

type RedisConstructor = new (
	url: string,
	options: RedisClientOptions,
) => RedisConnection;

const nonEmptyText = (value: string | null | undefined): string | null => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : null;
};

export const parseRedisInfoValue = (
	info: string | null | undefined,
	key: string,
): string | null => {
	if (!info) return null;
	const prefix = `${key}:`;
	for (const rawLine of info.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line.startsWith(prefix)) return line.slice(prefix.length).trim();
	}
	return null;
};

export const parseRedisConfigGetValue = (
	reply: RedisConfigReply | undefined,
	key: string,
): string | null => {
	if (!reply) return null;
	const target = key.toLowerCase();
	if (Array.isArray(reply)) {
		for (let index = 0; index + 1 < reply.length; index += 2) {
			const name = reply[index];
			const value = reply[index + 1];
			if (
				name !== undefined &&
				value !== undefined &&
				name.toLowerCase() === target
			) {
				return value;
			}
		}
		return null;
	}
	for (const [name, value] of Object.entries(reply)) {
		if (name.toLowerCase() === target) {
			return value;
		}
	}
	return null;
};

export const parseRedisProbe = (input: {
	clusterInfo?: string | null;
	memoryInfo?: string | null;
	persistenceInfo?: string | null;
	policyConfig?: RedisConfigReply;
	appendonlyConfig?: RedisConfigReply;
	saveConfig?: RedisConfigReply;
}): RedisProbeResult => {
	const clusterRaw = parseRedisInfoValue(input.clusterInfo, "cluster_enabled");
	const clusterEnabled =
		clusterRaw === "1" ? true : clusterRaw === "0" ? false : null;

	const maxmemoryPolicy =
		nonEmptyText(
			parseRedisConfigGetValue(input.policyConfig, "maxmemory-policy"),
		) ??
		nonEmptyText(parseRedisInfoValue(input.memoryInfo, "maxmemory_policy"));

	const aofConfig = nonEmptyText(
		parseRedisConfigGetValue(input.appendonlyConfig, "appendonly"),
	)?.toLowerCase();
	const aofInfo = parseRedisInfoValue(input.persistenceInfo, "aof_enabled");
	const appendonly =
		aofConfig === "yes"
			? true
			: aofConfig === "no"
				? false
				: aofInfo === "1"
					? true
					: aofInfo === "0"
						? false
						: null;

	const save = parseRedisConfigGetValue(input.saveConfig, "save");

	return {
		clusterEnabled,
		maxmemoryPolicy,
		appendonly,
		save,
	};
};

const evaluateRedisProbe = (
	client: RedisId,
	probe: RedisProbeResult | void,
): Check => {
	const name = REDIS_LABELS[client];
	if (!probe) return pass("redis", `${name} answered a PING`);

	const failures: string[] = [];
	const fixes: string[] = [];

	if (probe.clusterEnabled === true) {
		failures.push(
			"Redis cluster mode is enabled; Senly queues and locks do not support Redis Cluster",
		);
		fixes.push("point REDIS_URL at a standalone or Sentinel Redis instance");
	}

	const policy = nonEmptyText(probe.maxmemoryPolicy);
	if (policy !== null && policy.toLowerCase() !== "noeviction") {
		failures.push(
			`Redis maxmemory-policy is "${policy}"; Senly requires "noeviction"`,
		);
		fixes.push("set maxmemory-policy noeviction in Redis");
	}

	if (failures.length > 0) {
		return {
			id: "redis",
			status: "fail",
			message: failures.join(". "),
			fix: `${fixes.join(" and ")}, then rerun ${rerun()}`,
		};
	}

	const warnings: string[] = [];
	const warnFixes: string[] = [];
	const unverified: string[] = [];
	if (probe.clusterEnabled === null || probe.clusterEnabled === undefined) {
		unverified.push("cluster mode");
	}
	if (policy === null) {
		unverified.push("maxmemory-policy");
	}
	if (unverified.length > 0) {
		warnings.push(`could not verify ${unverified.join(" or ")}`);
		warnFixes.push(
			"confirm Redis uses maxmemory-policy noeviction and runs in standalone or Sentinel mode",
		);
	}

	if (probe.appendonly === false) {
		if (probe.save === null || probe.save === undefined) {
			warnings.push(
				"AOF persistence is off and RDB save rules could not be read",
			);
			warnFixes.push(
				"enable appendonly yes or verify RDB snapshots are enabled in Redis",
			);
		} else if (probe.save.trim() === "") {
			warnings.push("Redis persistence is off");
			warnFixes.push("enable appendonly yes or RDB save rules in Redis");
		}
	}

	if (warnings.length > 0) {
		return {
			id: "redis",
			status: "warn",
			message: `${name} answered a PING, but ${warnings.join("; ")}`,
			fix: `${warnFixes.join(" and ")}, then rerun ${rerun()}`,
		};
	}

	return pass("redis", `${name} answered a PING`);
};

export const probeRedisConnection = async (
	client: RedisConnection,
	timeoutMs: number,
): Promise<RedisProbeResult> => {
	let refusal: Error | undefined;
	client.on("error", (error) => {
		refusal = error;
	});
	try {
		return await within(
			(async () => {
				await client.connect();
				await client.ping();
				const safeInfo = (section: string) =>
					client.info(section).catch(() => null);
				const safeConfigGet = (parameter: string) =>
					client.config("GET", parameter).catch(() => null);
				const [
					clusterInfo,
					memoryInfo,
					persistenceInfo,
					policyConfig,
					appendonlyConfig,
					saveConfig,
				] = await Promise.all([
					safeInfo("cluster"),
					safeInfo("memory"),
					safeInfo("persistence"),
					safeConfigGet("maxmemory-policy"),
					safeConfigGet("appendonly"),
					safeConfigGet("save"),
				]);
				return parseRedisProbe({
					clusterInfo,
					memoryInfo,
					persistenceInfo,
					policyConfig,
					appendonlyConfig,
					saveConfig,
				});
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

const PAYMENT_QUEUE_PREFIX = "bull:senly-payment-process";
const LEGACY_HGET_CHUNK_SIZE = 100;

const resolvePaymentQueuePrefix = (env: Env, override?: string): string => {
	if (override && override.trim() !== "") return override.trim();
	const configured = env.SENLY_QUEUE_PREFIX?.trim();
	if (configured) {
		return configured.includes(":")
			? configured
			: `bull:${configured}-payment-process`;
	}
	return PAYMENT_QUEUE_PREFIX;
};

const readLegacyJobsFromClient = async (
	client: RedisConnection,
	queuePrefix = PAYMENT_QUEUE_PREFIX,
): Promise<LegacyQueueJobSummary[]> => {
	if (!client.lrange || !client.zrange || !client.hget) return [];
	const [waiting, paused, active, delayed, prioritized, waitingChildren] =
		await Promise.all([
			client.lrange(`${queuePrefix}:wait`, 0, -1),
			client.lrange(`${queuePrefix}:paused`, 0, -1),
			client.lrange(`${queuePrefix}:active`, 0, -1),
			client.zrange(`${queuePrefix}:delayed`, 0, -1),
			client.zrange(`${queuePrefix}:prioritized`, 0, -1),
			client.zrange(`${queuePrefix}:waiting-children`, 0, -1),
		]);
	const entries: Array<{ state: string; id: string }> = [
		...waiting.map((id) => ({ state: "waiting", id })),
		...paused.map((id) => ({ state: "paused", id })),
		...active.map((id) => ({ state: "active", id })),
		...delayed.map((id) => ({ state: "delayed", id })),
		...prioritized.map((id) => ({ state: "prioritized", id })),
		...waitingChildren.map((id) => ({ state: "waiting-children", id })),
	];
	if (entries.length === 0) return [];
	const found: LegacyQueueJobSummary[] = [];
	for (
		let offset = 0;
		offset < entries.length;
		offset += LEGACY_HGET_CHUNK_SIZE
	) {
		const chunk = entries.slice(offset, offset + LEGACY_HGET_CHUNK_SIZE);
		let results: Array<{ data: string | null; name: string | null }>;
		if (client.pipeline) {
			const pipe = client.pipeline();
			for (const entry of chunk) {
				pipe.hget(`${queuePrefix}:${entry.id}`, "data");
				pipe.hget(`${queuePrefix}:${entry.id}`, "name");
			}
			const replies = (await pipe.exec()) ?? [];
			results = chunk.map((_, index) => {
				const dataReply = replies[index * 2];
				const nameReply = replies[index * 2 + 1];
				return {
					data:
						dataReply && dataReply[0] === null ? (dataReply[1] ?? null) : null,
					name:
						nameReply && nameReply[0] === null ? (nameReply[1] ?? null) : null,
				};
			});
		} else {
			const hget = client.hget;
			results = await Promise.all(
				chunk.map(async (entry) => ({
					data: await hget(`${queuePrefix}:${entry.id}`, "data"),
					name: await hget(`${queuePrefix}:${entry.id}`, "name"),
				})),
			);
		}
		for (let i = 0; i < chunk.length; i += 1) {
			const entry = chunk[i]!;
			const reply = results[i];
			if (!reply?.data) continue;
			const jobType = parseLegacyJobType(reply.data);
			if (jobType !== null && LEGACY_PAYMENT_JOB_TYPES.has(jobType)) {
				found.push({
					id: entry.id,
					name: reply.name ?? jobType,
					type: jobType,
					state: entry.state,
				});
			}
		}
	}
	return found;
};

const withIoredisClient = async <T>(
	{ url, cwd, timeoutMs }: RedisPingInput,
	run: (client: RedisConnection) => Promise<T>,
): Promise<T> => {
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
		return await within(
			(async () => {
				await client.connect();
				return run(client);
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

export const findLegacyJobsWithIoredis = (
	input: RedisPingInput & { queuePrefix?: string },
): Promise<LegacyQueueJobSummary[]> =>
	withIoredisClient(input, (client) =>
		readLegacyJobsFromClient(client, input.queuePrefix),
	);

const pingAndInspectWithIoredis = (
	input: RedisPingInput,
): Promise<{ probe: RedisProbeResult; legacyJobs: LegacyQueueJobSummary[] }> =>
	withIoredisClient(input, async (client) => {
		await client.ping();
		const safeInfo = (section: string) =>
			client.info(section).catch(() => null);
		const safeConfigGet = (parameter: string) =>
			client.config("GET", parameter).catch(() => null);
		const [
			clusterInfo,
			memoryInfo,
			persistenceInfo,
			policyConfig,
			appendonlyConfig,
			saveConfig,
			legacyJobs,
		] = await Promise.all([
			safeInfo("cluster"),
			safeInfo("memory"),
			safeInfo("persistence"),
			safeConfigGet("maxmemory-policy"),
			safeConfigGet("appendonly"),
			safeConfigGet("save"),
			readLegacyJobsFromClient(client, input.queuePrefix),
		]);
		return {
			probe: parseRedisProbe({
				clusterInfo,
				memoryInfo,
				persistenceInfo,
				policyConfig,
				appendonlyConfig,
				saveConfig,
			}),
			legacyJobs,
		};
	});

interface UpstashPipelineEntry {
	result?: string | string[] | null;
	error?: string;
}

const upstashPipeline = async (
	env: Env,
	doFetch: Fetcher,
	commands: readonly (readonly string[])[],
): Promise<UpstashPipelineEntry[]> => {
	const base = (env.UPSTASH_REDIS_REST_URL ?? "").trim().replace(/\/+$/, "");
	const response = await doFetch(`${base}/pipeline`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${(env.UPSTASH_REDIS_REST_TOKEN ?? "").trim()}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(commands),
		signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Upstash answered ${response.status}`);
	}
	const body: UpstashPipelineEntry[] = await response.json();
	return Array.isArray(body) ? body : [];
};

const readLegacyJobsFromUpstash = async (
	env: Env,
	doFetch: Fetcher,
	queuePrefix = PAYMENT_QUEUE_PREFIX,
): Promise<LegacyQueueJobSummary[]> => {
	const replies = await upstashPipeline(env, doFetch, [
		["LRANGE", `${queuePrefix}:wait`, "0", "-1"],
		["LRANGE", `${queuePrefix}:paused`, "0", "-1"],
		["LRANGE", `${queuePrefix}:active`, "0", "-1"],
		["ZRANGE", `${queuePrefix}:delayed`, "0", "-1"],
		["ZRANGE", `${queuePrefix}:prioritized`, "0", "-1"],
		["ZRANGE", `${queuePrefix}:waiting-children`, "0", "-1"],
	]);
	const states = [
		"waiting",
		"paused",
		"active",
		"delayed",
		"prioritized",
		"waiting-children",
	] as const;
	const entries: Array<{ state: string; id: string }> = [];
	for (let i = 0; i < states.length; i += 1) {
		const raw = replies[i]?.result;
		if (!Array.isArray(raw)) continue;
		for (const item of raw) {
			if (item) {
				entries.push({ state: states[i]!, id: String(item) });
			}
		}
	}
	if (entries.length === 0) return [];
	const found: LegacyQueueJobSummary[] = [];
	for (
		let offset = 0;
		offset < entries.length;
		offset += LEGACY_HGET_CHUNK_SIZE
	) {
		const chunk = entries.slice(offset, offset + LEGACY_HGET_CHUNK_SIZE);
		const commands: Array<readonly string[]> = [];
		for (const entry of chunk) {
			commands.push(["HGET", `${queuePrefix}:${entry.id}`, "data"]);
			commands.push(["HGET", `${queuePrefix}:${entry.id}`, "name"]);
		}
		const hgetReplies = await upstashPipeline(env, doFetch, commands);
		for (let i = 0; i < chunk.length; i += 1) {
			const entry = chunk[i]!;
			const dataVal = hgetReplies[i * 2]?.result;
			const nameVal = hgetReplies[i * 2 + 1]?.result;
			if (!dataVal || Array.isArray(dataVal)) continue;
			const jobType = parseLegacyJobType(dataVal);
			if (jobType !== null && LEGACY_PAYMENT_JOB_TYPES.has(jobType)) {
				found.push({
					id: entry.id,
					name: nameVal && !Array.isArray(nameVal) ? nameVal : jobType,
					type: jobType,
					state: entry.state,
				});
			}
		}
	}
	return found;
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
	const queuePrefix = resolvePaymentQueuePrefix(env);
	const redisInput: RedisPingInput = {
		url: (env.REDIS_URL ?? "").trim(),
		cwd,
		timeoutMs: REDIS_TIMEOUT_MS,
		queuePrefix,
	};
	let probe: RedisProbeResult | void = undefined;
	let legacyJobs: LegacyQueueJobSummary[] = [];
	let legacyInspectionError: string | null = null;
	try {
		if (client === "upstash") {
			const doFetch = deps.fetch ?? fetch;
			await pingUpstash(env, doFetch);
			if (deps.findLegacyJobs) {
				legacyJobs = await deps.findLegacyJobs(redisInput);
			} else {
				try {
					legacyJobs = await readLegacyJobsFromUpstash(
						env,
						doFetch,
						queuePrefix,
					);
				} catch (inspectionError) {
					legacyInspectionError = describeError(inspectionError);
				}
			}
		} else if (deps.pingRedis) {
			probe = await deps.pingRedis(redisInput);
			if (deps.findLegacyJobs) {
				legacyJobs = await deps.findLegacyJobs(redisInput);
			}
		} else if (deps.findLegacyJobs) {
			probe = await withIoredisClient(redisInput, async (conn) => {
				await conn.ping();
				const safeInfo = (section: string) =>
					conn.info(section).catch(() => null);
				const safeConfigGet = (parameter: string) =>
					conn.config("GET", parameter).catch(() => null);
				const [
					clusterInfo,
					memoryInfo,
					persistenceInfo,
					policyConfig,
					appendonlyConfig,
					saveConfig,
				] = await Promise.all([
					safeInfo("cluster"),
					safeInfo("memory"),
					safeInfo("persistence"),
					safeConfigGet("maxmemory-policy"),
					safeConfigGet("appendonly"),
					safeConfigGet("save"),
				]);
				return parseRedisProbe({
					clusterInfo,
					memoryInfo,
					persistenceInfo,
					policyConfig,
					appendonlyConfig,
					saveConfig,
				});
			});
			legacyJobs = await deps.findLegacyJobs(redisInput);
		} else {
			const inspected = await pingAndInspectWithIoredis(redisInput);
			probe = inspected.probe;
			legacyJobs = inspected.legacyJobs;
		}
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
	if (legacyInspectionError !== null) {
		return {
			id: "redis",
			status: "warn",
			message: `${REDIS_LABELS[client]} answered PING, but legacy queue inspection failed: ${legacyInspectionError}`,
			findings: [
				providerFinding({
					code: "legacy_queue_inspection_failed",
					status: "warn",
					message: `Could not inspect queued jobs over Upstash /pipeline: ${legacyInspectionError}.`,
				}),
			],
			fix: `verify UPSTASH_REDIS_REST_TOKEN allows pipeline reads (LRANGE/ZRANGE/HGET), then rerun ${rerun()}`,
		};
	}
	if (legacyJobs.length > 0) {
		const types = [...new Set(legacyJobs.map((job) => job.type))].sort();
		return {
			id: "redis",
			status: "fail",
			message: `${REDIS_LABELS[client]} holds ${legacyJobs.length} unconverted legacy queue ${legacyJobs.length === 1 ? "job" : "jobs"} (${types.join(", ")})`,
			findings: [
				providerFinding({
					code: "legacy_queue_jobs",
					status: "fail",
					message: `Found ${legacyJobs.length} legacy queue ${legacyJobs.length === 1 ? "job" : "jobs"} of type ${types.join(", ")}.`,
				}),
			],
			fix: `start the Senly server so the first-start queue conversion finishes, then rerun ${rerun()}`,
		};
	}
	return evaluateRedisProbe(client, probe);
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
		if (error instanceof UndeclaredStepTablesError) {
			return {
				id: "migration",
				status: "fail",
				message: `The migration step ${error.step} names ${error.tables.length === 1 ? "a table" : "tables"} the billing file does not declare: ${error.tables.join(", ")}`,
				fix: `declare ${error.tables.join(", ")} in the billing file, then rerun ${rerun()}`,
			};
		}
		return {
			id: "migration",
			status: "fail",
			message: `Couldn't read the migration state: ${describeError(error)}`,
			fix: `fix the database check, then rerun ${rerun()}`,
		};
	}
};

const checkBalanceDrift = async (
	database: Database,
	live: LiveSchema,
): Promise<Finding[]> => {
	const hasBalances = live.tables.some(
		(table) => table.name === "customer_balances",
	);
	const hasTransactions = live.tables.some(
		(table) => table.name === "customer_balance_transactions",
	);
	if (!hasBalances || !hasTransactions) return [];
	const rows = await within(
		database.withConnection(
			async (query) =>
				(
					await query(
						`SELECT customer_id, currency, SUM(cached) AS cached_balance, SUM(derived) AS derived_balance FROM (SELECT customer_id, currency, balance AS cached, 0 AS derived FROM customer_balances UNION ALL SELECT customer_id, currency, 0 AS cached, amount AS derived FROM customer_balance_transactions) t GROUP BY customer_id, currency HAVING SUM(cached) <> SUM(derived) ORDER BY customer_id, currency`,
					)
				).rows,
		),
		DATABASE_TIMEOUT_MS,
		`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
	);
	return rows.map((row) => {
		const customerId = String(row.customer_id);
		const currency = String(row.currency);
		const cachedBalance = Number(row.cached_balance ?? 0);
		const derivedBalance = Number(row.derived_balance ?? 0);
		return {
			code: "balance_drift",
			status: "fail" as const,
			file: null,
			line: null,
			variables: [],
			message: `Customer cus_${customerId} ${currency} balance is ${cachedBalance}, expected ${derivedBalance} from customer_balance_transactions.`,
			next: [],
			docs: null,
			userActionRequired: true,
		};
	});
};

const RECEIPT_INFLOW_LOOKBACK_DAYS = 7;
const DAY_MS = 86_400_000;

const checkReceiptInflows = async (
	database: Database,
	live: LiveSchema,
	referenceNow: Date,
): Promise<Check> => {
	const required = [
		"payment_receipts",
		"payment_receipt_allocations",
		"payment_attempts",
		"ledger_entries",
		"refunds",
	];
	const present = new Set(live.tables.map((table) => table.name));
	if (required.some((name) => !present.has(name))) {
		return pass(
			"receipts",
			`No receipt inflow differences in the last ${RECEIPT_INFLOW_LOOKBACK_DAYS} closed days`,
		);
	}
	const to = new Date(
		Date.UTC(
			referenceNow.getUTCFullYear(),
			referenceNow.getUTCMonth(),
			referenceNow.getUTCDate(),
		),
	);
	const from = new Date(to.getTime() - RECEIPT_INFLOW_LOOKBACK_DAYS * DAY_MS);
	try {
		const rows = await within(
			database.withConnection((query) =>
				reconcileInflowsWithQuery(query, database.dialect, { from, to }),
			),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		);
		const findings: Finding[] = rows
			.filter((row) => row.difference !== 0)
			.map((row) => {
				const ids = [
					row.receiptIds.length > 0
						? `receipts: ${row.receiptIds.join(", ")}`
						: "",
					row.entryIds.length > 0 ? `entries: ${row.entryIds.join(", ")}` : "",
				]
					.filter(Boolean)
					.join("; ");
				return {
					code: "inflow_difference",
					status: "fail" as const,
					file: null,
					line: null,
					variables: [],
					message: `${row.day} ${row.provider} ${row.network} ${row.assetId} (${row.currency}): settled ${row.settled} differs from clearing debits ${row.clearingDebits} by ${row.difference}${ids ? ` (${ids})` : ""}.`,
					next: [],
					docs: null,
					userActionRequired: true,
				};
			});
		if (findings.length > 0) {
			return {
				id: "receipts",
				status: "fail",
				message: `${findings.length} inflow difference ${findings.length === 1 ? "finding" : "findings"} in the last ${RECEIPT_INFLOW_LOOKBACK_DAYS} closed days`,
				findings,
				fix: "inspect the named receipts and ledger entries and record a correcting posting if needed",
			};
		}
		return pass(
			"receipts",
			`No receipt inflow differences in the last ${RECEIPT_INFLOW_LOOKBACK_DAYS} closed days`,
		);
	} catch (error) {
		return {
			id: "receipts",
			status: "fail",
			message: `Couldn't reconcile receipt inflows: ${describeError(error)}`,
			fix: `check the database connection, then rerun ${rerun()}`,
		};
	}
};

const checkVatBasis = async (
	database: Database,
	live: LiveSchema,
	config: LoadedConfig,
): Promise<Check> => {
	const configuredBasis = config.instance.options.tax?.vatBasis;
	const invoicesTable = live.tables.find((table) => table.name === "invoices");
	const hasVatBasisColumn = Boolean(
		invoicesTable?.columns.some((column) => column.name === "vat_basis"),
	);
	if (!hasVatBasisColumn) {
		return pass(
			"vatBasis",
			configuredBasis
				? `Configured as '${configuredBasis}'`
				: "Defaults to 'accrual' on a fresh database",
		);
	}
	try {
		const row = await within(
			database.withConnection(
				async (query) =>
					(
						await query(
							`SELECT COALESCE(SUM(CASE WHEN finalized_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS finalized_count, COALESCE(SUM(CASE WHEN finalized_at IS NOT NULL AND (vat_basis IS NULL OR vat_basis NOT IN ('cash', 'accrual')) THEN 1 ELSE 0 END), 0) AS invalid_finalized_count, COALESCE(SUM(CASE WHEN status = 'OPEN' AND vat_basis = 'cash' THEN 1 ELSE 0 END), 0) AS open_cash_count, COALESCE(SUM(CASE WHEN status = 'OPEN' AND vat_basis = 'accrual' THEN 1 ELSE 0 END), 0) AS open_accrual_count, COALESCE(SUM(CASE WHEN vat_basis = 'cash' THEN 1 ELSE 0 END), 0) AS any_cash_count FROM invoices`,
						)
					).rows[0],
			),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		);
		const finalizedCount = Number(row?.finalized_count ?? 0);
		const invalidFinalizedCount = Number(row?.invalid_finalized_count ?? 0);
		const openCashCount = Number(row?.open_cash_count ?? 0);
		const openAccrualCount = Number(row?.open_accrual_count ?? 0);
		const anyCashCount = Number(row?.any_cash_count ?? 0);

		if (invalidFinalizedCount > 0) {
			return {
				id: "vatBasis",
				status: "fail",
				message: `${invalidFinalizedCount} finalized ${invalidFinalizedCount === 1 ? "invoice has" : "invoices have"} a null or invalid vat_basis`,
				findings: [
					{
						code: "invalid_invoice_vat_basis",
						status: "fail",
						file: null,
						line: null,
						variables: [],
						message: `${invalidFinalizedCount} finalized ${invalidFinalizedCount === 1 ? "invoice has" : "invoices have"} a null or invalid vat_basis (expected 'cash' or 'accrual').`,
						next: [],
						docs: null,
						userActionRequired: true,
					},
				],
				fix: `backfill vat_basis on finalized invoices or run ${cli("migrate")}, then rerun ${rerun()}`,
			};
		}

		const warnings: Finding[] = [];
		const resolved = configuredBasis ?? (anyCashCount > 0 ? "cash" : "accrual");
		if (configuredBasis === undefined && finalizedCount > 0) {
			warnings.push({
				code: "vat_basis_implicit",
				status: "warn",
				file: null,
				line: null,
				variables: [],
				message: `tax.vatBasis is not set while ${finalizedCount} finalized ${finalizedCount === 1 ? "invoice exists" : "invoices exist"}; Senly resolves it to '${resolved}' at startup.`,
				next: [],
				docs: null,
				userActionRequired: false,
			});
		}
		if (openCashCount > 0 && openAccrualCount > 0) {
			warnings.push({
				code: "mixed_open_vat_bases",
				status: "warn",
				file: null,
				line: null,
				variables: [],
				message: `Open invoices span both VAT bases (${openCashCount} cash, ${openAccrualCount} accrual); each invoice keeps its stamped basis until settled.`,
				next: [],
				docs: null,
				userActionRequired: false,
			});
		}

		if (warnings.length > 0) {
			return {
				id: "vatBasis",
				status: "warn",
				message:
					warnings.length === 1
						? warnings[0]!.message
						: `tax.vatBasis is implicit ('${resolved}') and open invoices span both VAT bases (${openCashCount} cash, ${openAccrualCount} accrual)`,
				findings: warnings,
				fix:
					configuredBasis === undefined
						? `set tax: { vatBasis: "${resolved}" } in createSenly, then rerun ${rerun()}`
						: `settle or void open invoices from the prior VAT basis to complete the transition`,
			};
		}

		return pass(
			"vatBasis",
			configuredBasis
				? `Configured as '${configuredBasis}'`
				: "Defaults to 'accrual' on a fresh database",
		);
	} catch (error) {
		return {
			id: "vatBasis",
			status: "fail",
			message: `Couldn't check invoice VAT bases: ${describeError(error)}`,
			fix: `check the database connection, then rerun ${rerun()}`,
		};
	}
};

interface DatabaseChecks {
	checks: [Check, Check, Check, Check, Check, Check, Check];
	storedMode: InstanceMode | null | undefined;
	unhealthyNetworks: StoredNetworkHealthRow[];
	watchCursors: StoredWatchCursorRow[];
	goLiveRows: GoLiveRows | null;
	paybillRegistration: StoredPaybillRegistration | null | undefined;
	x402Networks: X402NetworkRow[] | undefined;
}

const checkDatabase = async (
	config: LoadedConfig,
	shown: string,
	secret: string | null,
	deps: DoctorDeps,
): Promise<DatabaseChecks> => {
	const notConnected = `fix the database check, then rerun ${rerun()}`;
	let database: Database;
	try {
		database = await (deps.openDatabase ?? openDatabase)(
			config.instance.options.database,
			shown,
		);
	} catch (error) {
		return {
			storedMode: undefined,
			unhealthyNetworks: [],
			watchCursors: [],
			goLiveRows: null,
			paybillRegistration: undefined,
			x402Networks: undefined,
			checks: [
				{
					id: "database",
					status: "fail",
					message: describeError(error),
					fix:
						error instanceof CliError
							? fixText(error)
							: `edit the database option in ${shown}, then rerun ${rerun()}`,
				},
				skipped("decimals", "the database isn't connected", notConnected),
				skipped("schema", "the database isn't connected", notConnected),
				skipped("migration", "the database isn't connected", notConnected),
				skipped(
					"endpointSecrets",
					"the database isn't connected",
					notConnected,
				),
				skipped("receipts", "the database isn't connected", notConnected),
				skipped("vatBasis", "the database isn't connected", notConnected),
			],
		};
	}
	noteRun({ database: database.dialect });
	const target = describeTarget(
		config.instance.options.database,
		database.dialect,
		config.envOrigins,
	);

	let live: LiveSchema;
	let retiring: Retiring;
	try {
		({ live, retiring } = await within(
			database.withConnection(async (query) => ({
				live: await introspect({ dialect: database.dialect, query }),
				retiring: await retiringOf({
					query,
					dialect: database.dialect,
					steps: MIGRATION_STEPS,
					schemaTables: declaredTables(config),
					rerun: cli("migrate"),
				}).catch((error: Error) => {
					if (error instanceof UndeclaredStepTablesError)
						return { retiring: [], retiringColumns: [] };
					throw error;
				}),
			})),
			DATABASE_TIMEOUT_MS,
			`No answer within ${DATABASE_TIMEOUT_MS / 1000}s`,
		));
	} catch (error) {
		database.close().catch(() => {});
		return {
			storedMode: undefined,
			unhealthyNetworks: [],
			watchCursors: [],
			goLiveRows: null,
			paybillRegistration: undefined,
			x402Networks: undefined,
			checks: [
				withTarget(
					{
						id: "database",
						status: "fail",
						message: `Couldn't reach the database: ${describeError(error)}`,
						fix:
							mysqlAuthFix(error instanceof Error ? error : undefined) ??
							`start the database or fix its connection settings, then rerun ${rerun()}`,
					},
					target,
				),
				skipped("decimals", "the database isn't connected", notConnected),
				skipped("schema", "the database isn't connected", notConnected),
				skipped("migration", "the database isn't connected", notConnected),
				skipped(
					"endpointSecrets",
					"the database isn't connected",
					notConnected,
				),
				skipped("receipts", "the database isn't connected", notConnected),
				skipped("vatBasis", "the database isn't connected", notConnected),
			],
		};
	}

	let balanceDrift: Finding[];
	let balanceDriftError: string | null = null;
	try {
		balanceDrift = await checkBalanceDrift(database, live);
	} catch (error) {
		balanceDrift = [];
		balanceDriftError = describeError(error);
	}
	const reached = withTarget(
		balanceDriftError !== null
			? {
					id: "database",
					status: "fail",
					message: `Connected (${database.dialect}), couldn't check balance drift: ${balanceDriftError}`,
					fix: `fix the database error, then rerun ${rerun()}`,
				}
			: balanceDrift.length > 0
				? {
						id: "database",
						status: "fail",
						message: `Connected (${database.dialect}), ${balanceDrift.length} balance drift ${balanceDrift.length === 1 ? "finding" : "findings"}`,
						findings: balanceDrift,
						fix: "reconcile customer_balances against customer_balance_transactions before retrying debits",
					}
				: pass("database", `Connected (${database.dialect})`),
		target,
	);
	const decimals = await checkDecimals(
		database,
		// SAFETY: openDatabase accepted this value as a pg Pool, a mysql2 pool or a Kysely config, each a shape the database option allows.
		config.instance.options.database as SenlyOptions["database"],
	);
	const migration = await checkMigration(database, config);
	const storedMode = await readInstanceMode(database).catch(() => undefined);
	const unhealthyNetworks = await readUnhealthyNetworks(database).catch(
		() => [],
	);
	const watchCursors = await readWatchCursors(database).catch(() => []);
	const goLiveRows = await readGoLiveRows(database).catch(() => null);
	const paybillRegistration = await readPaybillRegistration(database).catch(
		() => undefined,
	);
	const x402Networks = await readX402Networks(database).catch(() => undefined);
	const schemaFix = `fix the schema check, then rerun ${rerun()}`;
	const schemaBehind: [Check, Check, Check] = [
		skipped("endpointSecrets", "the schema isn't up to date", schemaFix),
		skipped("receipts", "the schema isn't up to date", schemaFix),
		skipped("vatBasis", "the schema isn't up to date", schemaFix),
	];
	try {
		const plan = diffSchema({
			schema: config.instance.$schema,
			live,
			dialect: database.dialect,
			...retiring,
		});
		if (plan.upToDate) {
			return {
				storedMode,
				unhealthyNetworks,
				watchCursors,
				goLiveRows,
				paybillRegistration,
				x402Networks,
				checks: [
					reached,
					decimals,
					pass("schema", "Schema is up to date"),
					migration,
					secret === null
						? skipped(
								"endpointSecrets",
								"SENLY_SECRET isn't set",
								`fix the instance secret check, then rerun ${rerun()}`,
							)
						: await checkEndpointSecrets(database, secret),
					await checkReceiptInflows(database, live, deps.now ?? new Date()),
					await checkVatBasis(database, live, config),
				],
			};
		}
		const pending = countChanges(plan);
		const held = plan.refusals.length;
		const parts = [
			pending > 0 ? `${pending} change${pending === 1 ? "" : "s"} pending` : "",
			held > 0
				? `${held} change${held === 1 ? "" : "s"} need${held === 1 ? "s" : ""} review`
				: "",
		].filter(Boolean);
		return {
			storedMode,
			unhealthyNetworks,
			watchCursors,
			goLiveRows,
			paybillRegistration,
			x402Networks,
			checks: [
				reached,
				decimals,
				{
					id: "schema",
					status: "fail",
					message: `Schema is behind: ${parts.join(", ")}`,
					fix: cli("migrate"),
				},
				migration,
				...schemaBehind,
			],
		};
	} catch (error) {
		return {
			storedMode,
			unhealthyNetworks,
			watchCursors,
			goLiveRows,
			paybillRegistration,
			x402Networks,
			checks: [
				reached,
				decimals,
				{
					id: "schema",
					status: "fail",
					message: `Couldn't compare the schema: ${describeError(error)}`,
					fix: cli("migrate", "--dry-run"),
				},
				migration,
				...schemaBehind,
			],
		};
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
	projectEnv?: ProjectEnv;
}): Promise<Check[]> => {
	const deps = opts.deps ?? {};
	const projectEnv = opts.projectEnv ?? (await readProjectEnv(opts.cwd));
	const envFindings = await auditEnvFiles({
		cwd: opts.cwd,
		projectEnv,
		env: { ...projectEnv.values, ...process.env },
	});
	const checks: Check[] = [
		checkRuntime(process.versions, opts.runtime ?? null),
		checkEnvFiles(envFindings, projectEnv),
	];

	const blocking = envFindings.find((finding) =>
		NEEDS_DECRYPTION.includes(finding.code),
	);
	if (blocking !== undefined) {
		const fix =
			blocking.next[0]?.command ??
			`fix the envFiles check, then rerun ${rerun()}`;
		for (const id of CHECK_IDS.slice(2)) {
			checks.push(skipped(id, "needs decrypted env values", fix));
		}
		return checks;
	}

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
			summary:
				error instanceof CliError && error.reason === "config_not_found"
					? plain(error.message)
					: undefined,
			fix: error instanceof CliError ? fixText(error) : cli("init"),
		});
	}

	const env = { ...projectEnv.values, ...process.env };
	checks.push(checkSecret(env, config), checkWalletConnect(env, config));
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
		deps,
	);

	const providers = async (
		storedMode: InstanceMode | null,
		unhealthyNetworks: readonly StoredNetworkHealthRow[],
	) => {
		const resolves =
			deps.resolveProjectPackage ?? projectResolvesPackage(opts.cwd);
		let checked: Awaited<ReturnType<typeof checkProviderNetworks>>;
		try {
			const options = {
				storedMode,
				...providerSettings(config),
				timeoutMs: NETWORK_CHECK_TIMEOUT_MS,
			};
			const definitions = Object.entries(
				providersByKey(options.providers ?? []),
			);
			const available = definitions.filter(
				([, definition]) =>
					"type" in definition ||
					!definition.peers?.some((peer) => !resolves(peer.name)),
			);
			const check = deps.checkProviderNetworks ?? checkProviderNetworks;
			if (available.length === definitions.length)
				checked = await check(options);
			else {
				const report = await inspectProviders(options);
				const { networks } = await check({
					...options,
					providers: Object.fromEntries(available),
				});
				checked = { report, networks };
			}
		} catch (error) {
			const check: Check = {
				id: "providerReport",
				status: "fail",
				message: providerFailureMessage(error instanceof Error ? error : null),
				fix: `correct the provider settings, then rerun ${rerun()}`,
			};
			return { report: null, check };
		}
		const report = requireProjectPackages(checked.report, resolves);
		const missingPackages = new Set(
			report.providers.flatMap((provider, index) =>
				provider === checked.report.providers[index]
					? []
					: [provider.key, provider.name],
			),
		);
		const networks = checked.networks.filter(
			(row) => !missingPackages.has(row.provider),
		);
		return {
			report,
			check: checkProviderReport(report, networks, unhealthyNetworks),
		};
	};

	if (config === null) {
		const fix = `fix the config check, then rerun ${rerun()}`;
		checks.push(
			skipped("database", "the config didn't load", fix),
			skipped("decimals", "the config didn't load", fix),
			redis,
			skipped("schema", "the config didn't load", fix),
			skipped("migration", "the config didn't load", fix),
			skipped("endpointSecrets", "the config didn't load", fix),
			skipped("instanceMode", "the config didn't load", fix),
			skipped("providerReport", "the config didn't load", fix),
			skipped("paybillUrls", "the config didn't load", fix),
			skipped("localChains", "the config didn't load", fix),
			await checkX402({
				env,
				mode: "none",
				storedMode: null,
				networks: undefined,
				deps,
			}),
			skipped("receipts", "the config didn't load", fix),
			skipped("goLive", "the config didn't load", fix),
			skipped("vatBasis", "the config didn't load", fix),
			skipped("tunnel", "the config didn't load", fix),
			skipped("route", "the config didn't load", fix),
		);
		return checks;
	}

	const shown = relative(opts.cwd, config.path) || config.path;
	const {
		checks: [
			database,
			decimals,
			schema,
			migration,
			endpointSecrets,
			receipts,
			vatBasis,
		],
		storedMode,
		unhealthyNetworks,
		watchCursors,
		goLiveRows,
		paybillRegistration,
		x402Networks,
	} = await checkDatabase(config, shown, instanceSecret(env, config), deps);
	const { report, check: providerReport } = await providers(
		storedMode ?? null,
		unhealthyNetworks,
	);
	const localChains =
		database.status !== "pass"
			? skipped(
					"localChains",
					"the database check didn't pass",
					`fix the database check, then rerun ${rerun()}`,
				)
			: schema.status !== "pass"
				? skipped(
						"localChains",
						"the schema check didn't pass",
						`fix the schema check, then rerun ${rerun()}`,
					)
				: await checkLocalChains({
						env,
						report,
						cursors: watchCursors,
						deps,
					});
	const goLive =
		database.status !== "pass" || schema.status !== "pass"
			? skipped(
					"goLive",
					"the database or schema check didn't pass",
					`fix the database and schema checks, then rerun ${rerun()}`,
				)
			: report === null
				? skipped(
						"goLive",
						"the provider check failed",
						`fix the providerReport check, then rerun ${rerun()}`,
					)
				: goLiveRows === null
					? {
							id: "goLive" as const,
							status: "fail" as const,
							message: "Couldn't read pinned accounts or settled receipts",
							fix: `check the database connection, then rerun ${rerun()}`,
						}
					: checkGoLive({ report, ...goLiveRows });
	checks.push(
		database,
		decimals,
		redis,
		schema,
		migration,
		endpointSecrets,
		storedMode === undefined || report === null
			? skipped(
					"instanceMode",
					report === null
						? "the provider check failed"
						: "the stored mode couldn't be read",
					report === null
						? `fix the providerReport check, then rerun ${rerun()}`
						: `fix the database and schema checks, then rerun ${rerun()}`,
				)
			: checkInstanceMode(storedMode, report),
		providerReport,
		checkPaybillUrls({
			report,
			shortCode: env.DARAJA_BUSINESS_SHORT_CODE?.trim() || null,
			baseURL: paybillBaseURL({
				baseURL: config.instance.options.baseURL,
				basePath: config.instance.options.basePath,
			}),
			stored: paybillRegistration,
		}),
		localChains,
		await checkX402({
			env,
			mode: report?.mode ?? "none",
			storedMode: storedMode ?? null,
			networks:
				schema.status === "pass" &&
				x402Networks !== undefined &&
				report !== null
					? activeX402Networks(x402Networks, report)
					: undefined,
			deps,
		}),
		receipts,
		goLive,
		vatBasis,
		await checkTunnel(env, config, deps),
		await checkRoute(config),
	);
	return checks;
};

export const TONES = {
	pass: "ok",
	warn: "warn",
	fail: "error",
	skip: undefined,
} as const;

export const renderChecks = (
	checks: Check[],
	output: Output,
	scope: string[] = [],
): void => {
	const compact = output.mode.interactive && !output.mode.debug;
	const priority = { fail: 0, warn: 1, pass: 2, skip: 3 };
	const ordered = compact
		? [...checks].sort((a, b) => priority[a.status] - priority[b.status])
		: checks;
	const skippedGroups = new Map<string, Check[]>();
	for (const check of ordered) {
		if (compact && check.status === "skip") {
			const key = JSON.stringify([check.message, check.fix]);
			const group = skippedGroups.get(key);
			if (group) group.push(check);
			else skippedGroups.set(key, [check]);
			continue;
		}
		const message = compact ? (check.summary ?? check.message) : check.message;
		output.rows([[TITLES[check.id], message]], TONES[check.status]);
		if (check.detail !== undefined) output.rows([["", check.detail]]);
		if (check.alert !== undefined) output.warn(check.alert);
		if (
			compact &&
			check.id === "config" &&
			check.status === "fail" &&
			check.summary
		) {
			output.command(
				cli("init", "--dry-run", ...scope),
				"Preview setup changes",
			);
		} else if (compact && check.id === "schema" && check.status === "fail") {
			output.command(
				cli("migrate", "--dry-run", ...scope),
				"Preview schema changes",
			);
		} else if (check.fix !== undefined)
			output.rows([["", `Fix: ${check.fix}`]]);
		for (const finding of check.findings ?? []) {
			const where =
				finding.file === null
					? ""
					: `${finding.file}${finding.line === null ? "" : `:${finding.line}`} `;
			if (finding.status === "fail") output.error(`${where}${finding.message}`);
			else output.warn(`${where}${finding.message}`);
			for (const step of finding.next) output.command(step.command);
			if (finding.docs !== null) output.rows([["", `Docs: ${finding.docs}`]]);
		}
	}
	for (const group of skippedGroups.values()) {
		const first = group[0];
		if (!first) continue;
		const labels = group.map((check) => TITLES[check.id]).join(", ");
		output.rows([
			[`${group.length} skipped`, first.message.replace(/^Skipped: /, "")],
			["", labels],
		]);
		if (first.fix && !first.fix.endsWith(rerun()))
			output.rows([["", `Fix: ${first.fix}`]]);
	}
};

export type DoctorOutcome = "passed" | "warnings" | "failed";

export type DoctorDocument = {
	context: { envFiles: string[]; decryption: ProjectEnv["decryption"] };
	checks: {
		id: CheckId;
		status: CheckStatus;
		message: string;
		findings: Finding[];
		detail?: string;
		fix?: string;
	}[];
	outcome: DoctorOutcome;
};

export const doctorDocument = (
	checks: Check[],
	projectEnv: ProjectEnv,
): DoctorDocument => ({
	context: { envFiles: projectEnv.files, decryption: projectEnv.decryption },
	checks: checks.map(({ id, status, message, findings, detail, fix }) => {
		const entry: DoctorDocument["checks"][number] = {
			id,
			status,
			message,
			findings: findings ?? [],
		};
		if (detail !== undefined) entry.detail = detail;
		if (fix !== undefined) entry.fix = fix;
		return entry;
	}),
	outcome: checks.some((check) => check.status === "fail")
		? "failed"
		: checks.some((check) => check.status === "warn")
			? "warnings"
			: "passed",
});

const NEXT_SCHEMA = t.object({
	command: t.string("Command as one line"),
	argv: t.array(t.string(), "Command as an argument list"),
});

const previewSetup = async (cwd: string, output: Output, scope: string[]) => {
	const project = await detectProject(cwd);
	if (!project.framework) {
		output.command(
			cli("init", "--dry-run", ...scope),
			"Choose a framework to preview setup",
		);
		return;
	}
	const dependencies = await readDependencies(cwd);
	const database =
		detectDatabase({ dependencies, databaseUrl: project.env.DATABASE_URL }) ??
		"postgres";
	const redis = detectRedis(dependencies) ?? "ioredis";
	const plan = await planInit({
		project,
		framework: project.framework,
		basePath: "/api/billing",
		tunnel: false,
		database,
		redis,
		agents: [],
		answers: {},
	});
	output.step(`Setup preview · ${project.framework} · ${database} · ${redis}`);
	output.rows(
		plan.files
			.filter((file) => file.status !== "unchanged")
			.map((file) => [file.status, file.path]),
	);
	if (plan.env.added.length)
		output.rows([[plan.env.path, `Add ${plan.env.added.length} keys`]]);
	const packages = [...plan.install.packages, ...plan.install.devPackages];
	if (packages.length) output.rows([["Install", packages.join(", ")]]);
	output.command(
		cli(
			"init",
			...scope,
			"--framework",
			project.framework,
			"--dialect",
			database,
			"--redis",
			redis,
		),
		"Review and confirm setup",
	);
};
export default defineCommand({
	name: "doctor",
	summary: "Check the Senly setup",
	group: "Set up",
	examples: ["npx @senly/cli doctor", "npx @senly/cli doctor --json"],
	context: ["billing-file", "database", "project"],
	runtimeRow: false,
	result: t.object({
		context: t.object({
			envFiles: t.array(t.string(), "Env files the CLI read"),
			decryption: t.enum(["none", "process environment", "dotenvx (project)"]),
		}),
		checks: t.array(
			t.object({
				id: t.enum(CHECK_IDS),
				status: t.enum(CHECK_STATUSES),
				message: t.string(),
				findings: t.array(
					t.object({
						code: t.string("Stable finding code"),
						status: t.enum(["fail", "warn"]),
						file: t.nullable(t.string()),
						line: t.nullable(t.integer()),
						variables: t.array(t.string(), "Variable names, never values"),
						message: t.string(),
						next: t.array(NEXT_SCHEMA),
						docs: t.nullable(t.string()),
						userActionRequired: t.boolean(),
					}),
				),
				detail: t.optional(t.string()),
				fix: t.optional(t.string("Command or step that fixes the check")),
			}),
		),
		outcome: t.enum(["passed", "warnings", "failed"]),
	}),
	run: async ({ options, cwd, output, runtime, prompts }) => {
		output.progress("Checking the setup…");
		const projectEnv = await readProjectEnv(cwd);
		const checks = await runChecks({
			cwd,
			config: options.config,
			runtime,
			projectEnv,
		});
		const document = doctorDocument(checks, projectEnv);
		const failed = checks.filter((check) => check.status === "fail").length;
		const warned = checks.filter((check) => check.status === "warn").length;
		const skippedCount = checks.filter(
			(check) => check.status === "skip",
		).length;
		const scope = output.mode.interactive
			? [
					...(options.cwd ? ["--cwd", quote(cwd)] : []),
					...(options.config ? ["--config", quote(options.config)] : []),
				]
			: [];
		if (!output.json) {
			output.rows([
				["Env files", projectEnv.files.join(", ") || "none"],
				["Decryption", projectEnv.decryption],
			]);
			renderChecks(checks, output, scope);
		}
		if (failed > 0) {
			if (
				output.mode.interactive &&
				!output.mode.debug &&
				options.config === undefined &&
				checks.some((check) => check.id === "config" && check.summary) &&
				(await prompts.confirm({
					option: "preview",
					message: "Preview the setup without changing files?",
					initialValue: false,
				}))
			) {
				try {
					await previewSetup(cwd, output, scope);
				} catch {
					output.warn(
						"Could not preview the setup. Run init --dry-run to inspect the project.",
					);
				}
			}
			noteRun({ outcome: "failure" });
			if (output.json) output.document(document);
			throw new CliError({
				reason: "checks_failed",
				message: `${failed} of ${checks.length} checks failed.${skippedCount > 0 ? ` ${skippedCount} ${skippedCount === 1 ? "check was" : "checks were"} skipped.` : ""}`,
				fix: {
					text: "Fix the failed checks, then run:",
					command: cli("doctor", ...scope),
				},
				data: { outcome: "failed" },
			});
		}
		if (warned === 0) output.success("All checks passed");
		else output.warn(`${warned} ${warned === 1 ? "warning" : "warnings"}`);
		return { json: document };
	},
});
