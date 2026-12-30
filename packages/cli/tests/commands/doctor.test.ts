import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import {
	inspectProviders,
	type NetworkCheckRow,
	type ProvidersReport,
} from "@senly/core";
import { SenlyEnvEncryptedError } from "@senly/core/errors";
import { inspectProviderCallbacks } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import type { QueryFn } from "@senly/schema/engine";
import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../src/commands/database";
import {
	type Check,
	type CheckId,
	checkGoLive,
	checkLocalChains,
	checkRuntime,
	checkWalletConnect,
	checkX402,
	readX402Networks,
	activeX402Networks,
	type DoctorDeps,
	type Fetcher,
	parseRedisConfigGetValue,
	parseRedisProbe,
	probeRedisConnection,
	renderChecks,
	type RedisConnection,
	runChecks,
} from "../../src/commands/doctor";
import { CliError } from "../../src/core/errors";
import { detectMode } from "../../src/core/mode";
import { createOutput } from "../../src/core/output";
import { type CliTelemetry, takeRunNote } from "../../src/core/telemetry";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";
import { fakePrompts, runMain } from "../support/cli";

useNpxRunner();

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

const ENV_KEYS = [
	"SENLY_SECRET",
	"SENLY_URL",
	"NEXT_PUBLIC_SENLY_URL",
	"PUBLIC_SENLY_URL",
	"NUXT_PUBLIC_SENLY_URL",
	"DARAJA_C2B_ENABLED",
	"DARAJA_API_URL",
	"DARAJA_ENVIRONMENT",
	"DARAJA_CALLBACK_TOKEN_SECRET",
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_PASS_KEY",
	"DARAJA_INITIATOR_NAME",
	"DARAJA_SECURITY_CREDENTIAL",
	"DARAJA_INITIATOR_PASSWORD",
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_X402_FACILITATOR_URL",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
	"REDIS_URL",
	"UPSTASH_REDIS_REST_URL",
	"UPSTASH_REDIS_REST_TOKEN",
	"DATABASE_URL",
	"SENLY_RUNTIME",
];

const PROVIDER_ENV = {
	DARAJA_CALLBACK_TOKEN_SECRET: "test-callback-secret-unique-to-the-merchant",
	DARAJA_CONSUMER_KEY: "key",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "pass",
	DARAJA_INITIATOR_NAME: "initiator",
	DARAJA_SECURITY_CREDENTIAL: "credential",
};

let dir: string;
let stdout: string[];
let stderr: string[];
let savedEnv: Record<string, string | undefined>;
const servers: Server[] = [];

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "senly-doctor-"));
	stdout = [];
	stderr = [];
	savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
	for (const key of ENV_KEYS) delete process.env[key];
	process.env.SENLY_RUNTIME =
		process.versions.bun === undefined ? "node" : "bun";
	vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout.push(String(chunk));
		return true;
	});
	vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
		stderr.push(String(chunk));
		return true;
	});
	vi.spyOn(process, "exit").mockImplementation((code) => {
		throw new ExitCalled(Number(code));
	});
});

afterEach(async () => {
	vi.restoreAllMocks();
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	await Promise.all(
		servers.splice(0).map((server) => {
			server.closeAllConnections();
			return once(server.close(), "close");
		}),
	);
	await rm(dir, { recursive: true, force: true });
});

const put = async (path: string, content: string): Promise<void> => {
	await mkdir(dirname(join(dir, path)), { recursive: true });
	await writeFile(join(dir, path), content);
};

const billing = (options: string): Promise<void> =>
	put(
		"src/billing.ts",
		`export const billing = { $schema: {}, options: ${options} };\n`,
	);

const darajaBilling = (baseURL = "https://shop.example.test") =>
	put(
		"src/billing.ts",
		`import { daraja } from ${JSON.stringify(createRequire(import.meta.url).resolve("@senly/provider/daraja"))};
	export const billing = { $schema: {}, options: { database: {}, baseURL: ${JSON.stringify(baseURL)}, providers: { shop: daraja() } } };`,
	);

const SCHEMA_ENTRY = createRequire(import.meta.url).resolve("@senly/schema");

const run = async (...args: string[]): Promise<number> => {
	stdout = [];
	stderr = [];
	try {
		await runCli(main, ["doctor", "--cwd", dir, ...args]);
	} catch (error) {
		if (error instanceof ExitCalled) return error.code;
		throw error;
	}
	return -1;
};

const serve = async (
	status: number,
): Promise<{ url: string; paths: string[] }> => {
	const paths: string[] = [];
	const server = createServer((req, res) => {
		paths.push(req.url ?? "");
		res.statusCode = status;
		res.end("ok");
	});
	servers.push(server);
	await once(server.listen(0, "127.0.0.1"), "listening");
	// SAFETY: listen(port, host) binds TCP, so address() is an AddressInfo.
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		paths,
	};
};

const closedPort = async (): Promise<string> => {
	const server = createServer();
	await once(server.listen(0, "127.0.0.1"), "listening");
	// SAFETY: listen(port, host) binds TCP, so address() is an AddressInfo.
	const { port } = server.address() as AddressInfo;
	await once(server.close(), "close");
	return `http://127.0.0.1:${port}`;
};

const byId = (checks: Check[], id: CheckId): Check => {
	const check = checks.find((item) => item.id === id);
	if (check === undefined) throw new Error(`no ${id} check`);
	return check;
};

const emptyPostgres = (): Database => {
	const query: QueryFn = async (sql) => ({
		rows: sql.includes("current_schema() as name")
			? [{ name: "public" }]
			: sql.includes("numeric(38, 0)")
				? [{ value: "12345678901234567890123456789012345678" }]
				: [],
	});
	return {
		dialect: "postgres",
		query,
		withConnection: (fn) => fn(query),
		close: async () => {},
	};
};

const registeredFor = (baseURL: string | null): Database => {
	const empty = emptyPostgres();
	const routes = baseURL?.startsWith("https://")
		? inspectProviderCallbacks({
				providers: { shop: daraja() },
				baseURL,
				mode: "test",
			}).callbacks
		: [];
	const query: QueryFn = async (sql, params) =>
		sql.includes("from audit_logs")
			? {
					rows:
						baseURL === null
							? []
							: [
									{
										object_id: "174379",
										base_url: baseURL,
										validation_url: routes.find(
											(c) => c.name === "c2bValidation",
										)?.url,
										confirmation_url: routes.find(
											(c) => c.name === "c2bConfirmation",
										)?.url,
										created_at: new Date("2026-11-20T08:00:00Z"),
									},
								],
				}
			: empty.query(sql, params);
	return { ...empty, query, withConnection: (fn) => fn(query) };
};

const IDS: CheckId[] = [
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
];

const MPESA_CHECK = (
	outcome: NetworkCheckRow["outcome"],
	code: string | null = null,
): NetworkCheckRow => ({
	provider: "mpesa",
	providerName: "M-PESA",
	network: "mpesa",
	networkName: "M-PESA",
	outcome,
	code,
	warnings: [],
});

const networkChecks =
	(rows: NetworkCheckRow[]): DoctorDeps["checkProviderNetworks"] =>
	async (options) => ({
		report: await inspectProviders(options),
		networks: rows,
	});

const reachable = (): Pick<
	DoctorDeps,
	"pingRedis" | "fetch" | "checkProviderNetworks"
> => ({
	pingRedis: async () => {},
	fetch: async () => Response.json({}),
	checkProviderNetworks: networkChecks([MPESA_CHECK("passed")]),
});
describe("checkRuntime", () => {
	it.each(["20.12.0", "21.7.3", "22.3.1", "23.11.0"])(
		"fails Node %s, which is below the Node 24 minimum",
		(node) => {
			expect(checkRuntime({ node })).toMatchObject({ status: "fail" });
		},
	);

	it.each(["24.0.0", "24.20.1", "26.8.1"])("passes Node %s", (node) => {
		expect(checkRuntime({ node }).status).toBe("pass");
	});

	it("passes Bun", () => {
		expect(checkRuntime({ node: "20.0.0", bun: "1.4.0" }).status).toBe("pass");
	});
});

describe("doctor", () => {
	it("fails with a fix line when the webhook secret is missing", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run();

		expect(code).toBe(1);
		expect(stdout).toEqual([]);
		const text = stripVTControlCharacters(stderr.join(""));
		expect(text).toMatch(/[✗x] Instance secret\s+SENLY_SECRET isn't set/);
		expect(text).toContain("Fix: add SENLY_SECRET to .env");
		expect(text).toMatch(/[✓+] Runtime\s+/);
		expect(text).toMatch(/! Routes\s+/);
		expect(text).toMatch(/\d+ of 22 checks failed\./);
	});

	it("writes the check document on stdout and the failure on stderr", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run("--json");

		expect(code).toBe(1);
		const document = JSON.parse(stdout.join(""));
		expect(document.context).toEqual({ envFiles: [], decryption: "none" });
		expect(document.outcome).toBe("failed");
		const checks: {
			id: string;
			status: string;
			message: string;
			findings: unknown[];
		}[] = document.checks;
		expect(checks.map((check) => check.id)).toEqual(IDS);
		for (const check of checks) {
			expect(["pass", "warn", "fail", "skip"]).toContain(check.status);
			expect(check.message).toEqual(expect.any(String));
			expect(check.findings).toEqual(expect.any(Array));
		}
		expect(checks.find((check) => check.id === "secret")).toMatchObject({
			status: "fail",
		});
		const failure = JSON.parse(stderr.join("").trim().split("\n").at(-1) ?? "");
		expect(failure).toMatchObject({
			status: "error",
			reason: "checks_failed",
			data: { outcome: "failed" },
		});
		expect(failure.message).toMatch(/^\d+ of 22 checks failed\./);
	});

	it("fails on an op:// reference in an env file without printing it", async () => {
		await put(".env", "DARAJA_CONSUMER_SECRET=op://vault/daraja/secret\n");
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run("--json");

		expect(code).toBe(1);
		const document = JSON.parse(stdout.join(""));
		expect(Object.keys(document).sort()).toEqual([
			"checks",
			"context",
			"outcome",
		]);
		expect(
			document.checks.find((check: Check) => check.id === "envFiles").findings,
		).toEqual([
			expect.objectContaining({
				code: "ciphertext_in_process_env",
				variables: ["DARAJA_CONSUMER_SECRET"],
			}),
		]);
		const failure = JSON.parse(stderr.join("").trim().split("\n").at(-1) ?? "");
		expect(failure.reason).toBe("checks_failed");
		expect(stdout.join("") + stderr.join("")).not.toContain("vault/daraja");
	});

	it("respects an empty provider registration even with built-in credentials in the environment", async () => {
		Object.assign(process.env, PROVIDER_ENV);
		await billing("{ providers: {} }");
		const checks = await runChecks({
			cwd: dir,
			deps: {
				...reachable(),
				openDatabase: async () => emptyPostgres(),
				checkProviderNetworks: networkChecks([]),
			},
		});
		expect(byId(checks, "providerReport")).toMatchObject({
			status: "fail",
			message: "No provider is active",
			findings: [
				expect.objectContaining({
					message: expect.stringContaining("providers in createSenly"),
				}),
			],
		});
	});

	it("keeps the doctor report and hides third-party errors if provider startup fails", async () => {
		await billing("{ providers: {} }");
		const checks = await runChecks({
			cwd: dir,
			deps: {
				...reachable(),
				openDatabase: async () => emptyPostgres(),
				checkProviderNetworks: async () => {
					throw new Error("provider rejected private-fixture-value");
				},
			},
		});
		expect(byId(checks, "providerReport")).toMatchObject({ status: "fail" });
		expect(byId(checks, "instanceMode").status).toBe("skip");
		expect(JSON.stringify(checks)).not.toContain("private-fixture-value");
	});

	it("fails the provider report when a provider value is still a reference", async () => {
		await billing("{}");
		const checks = await runChecks({
			cwd: dir,
			deps: {
				...reachable(),
				openDatabase: async () => emptyPostgres(),
				checkProviderNetworks: async () => {
					throw new SenlyEnvEncryptedError(
						"DARAJA_PASS_KEY",
						"secret_reference",
						{
							scheme: "op://",
						},
					);
				},
			},
		});

		expect(byId(checks, "providerReport").status).toBe("fail");
		expect(byId(checks, "instanceMode").status).toBe("skip");
	});

	it("rejects an unknown option with exit 2 and an empty stdout", async () => {
		const code = await run("--jsno");

		expect(code).toBe(2);
		expect(stdout).toEqual([]);
		expect(stderr.join("")).toContain("Unknown option");
	});

	it("treats a dev server that isn't running as a warning", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "route")).toMatchObject({ status: "warn" });
		expect(byId(checks, "route").fix).toContain("dev server");
	});

	it("passes the route when the Senly router answers, fails it on a 404", async () => {
		const up = await serve(200);
		await billing(`{ baseURL: "${up.url}" }`);
		expect(byId(await runChecks({ cwd: dir }), "route").status).toBe("pass");
		expect(up.paths).toEqual(["/api/billing/reference"]);

		const missing = await serve(404);
		await billing(`{ baseURL: "${missing.url}" }`);
		expect(byId(await runChecks({ cwd: dir }), "route").status).toBe("fail");
		expect(missing.paths).toEqual(["/api/billing/reference"]);
	});

	it("probes a baseURL that carries a path as the full API URL", async () => {
		const app = await serve(200);
		await billing(
			`{ baseURL: "${app.url}/custom/billing/", basePath: "/ignored" }`,
		);

		const check = byId(await runChecks({ cwd: dir }), "route");

		expect(check.status).toBe("pass");
		expect(app.paths).toEqual(["/custom/billing/reference"]);
	});

	it("reads the public app URL variables when there's no baseURL", async () => {
		const app = await serve(200);
		process.env.NEXT_PUBLIC_SENLY_URL = app.url;
		await billing(`{}`);

		expect(byId(await runChecks({ cwd: dir }), "route").status).toBe("pass");
		expect(app.paths).toEqual(["/api/billing/reference"]);
	});

	it("warns without a fix that needs --url when no app URL is set", async () => {
		await billing(`{}`);

		const check = byId(await runChecks({ cwd: dir }), "route");

		expect(check.status).toBe("warn");
		expect(check.fix).toContain("SENLY_URL");
		expect(check.fix).not.toContain("--url");
	});

	it("passes every check on a healthy project", async () => {
		const app = await serve(200);
		Object.assign(process.env, PROVIDER_ENV, {
			SENLY_SECRET: "s".repeat(64),
			REDIS_URL: "redis://localhost:6379",
			DARAJA_API_URL: app.url,
		});
		await darajaBilling(app.url);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => registeredFor(`${app.url}/api/billing`),
				...reachable(),
			},
		});

		expect(checks.map((check) => [check.id, check.status])).toEqual(
			IDS.map((id) => [id, "pass"]),
		);
	});

	it("shows the database without its password, where it came from, and warns when it isn't local", async () => {
		const url = "postgres://app:s3cret@db.example.com:5432/app";
		await put(".env.local", `DATABASE_URL=${url}\n`);
		await billing(`{ database: { options: { connectionString: "${url}" } } }`);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		const check = byId(checks, "database");
		expect(check.detail).toBe(
			"postgres://app@db.example.com:5432/app from DATABASE_URL in .env.local",
		);
		expect(check.alert).toContain("db.example.com isn't a local database");
		expect(JSON.stringify(checks)).not.toContain("s3cret");
	});

	it("raises no warning for a local database", async () => {
		const url = "postgres://app:s3cret@localhost:5432/app";
		await billing(`{ database: { options: { connectionString: "${url}" } } }`);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		const check = byId(checks, "database");
		expect(check.detail).toBe(
			"postgres://app@localhost:5432/app from the billing file",
		);
		expect(check.alert).toBeUndefined();
	});

	it("fails when both the env secret and options.secret are set", async () => {
		process.env.SENLY_SECRET = "a";
		await billing(`{ secret: "b" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "secret")).toMatchObject({ status: "fail" });
	});

	it("fails when options.secret is set even without the env variable", async () => {
		await billing(`{ secret: "${"s".repeat(64)}" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "secret")).toMatchObject({
			status: "fail",
			message: "The secret option in createSenly was removed",
		});
	});

	it("fails the config check and skips what depends on it", async () => {
		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "config")).toMatchObject({
			status: "fail",
			fix: "npx @senly/cli init",
		});
		for (const id of [
			"database",
			"schema",
			"providerReport",
			"tunnel",
			"route",
		] as const) {
			expect(byId(checks, id).status).toBe("skip");
		}
		expect(checks.map((check) => check.id)).toEqual(IDS);
	});

	it("previews a missing billing file on request while retaining the diagnosis", async () => {
		await writeFile(
			join(dir, "package.json"),
			JSON.stringify({ dependencies: { hono: "4.0.0" } }),
		);
		const { prompts } = fakePrompts([true]);
		const result = await runMain(["doctor", "--cwd", dir], {
			terminal: true,
			prompts,
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toContain("Setup preview");
		expect(result.stderr).toContain("billing.js");
		expect(result.stderr).toContain("checks failed");
		expect(await readdir(dir)).toEqual(["package.json"]);
	});
	it("shows the blocking failure once and keeps full diagnostics in debug mode", async () => {
		const checks = await runChecks({ cwd: dir });
		const render = (debug: boolean) => {
			stderr = [];
			const mode = detectMode({
				debug,
				env: {},
				stdin: { isTTY: true },
				stderr: { isTTY: true, columns: 100 },
				color: false,
				json: false,
				nonInteractive: false,
			});
			renderChecks(checks, createOutput(mode));
			return stderr.join("");
		};

		const summary = render(false);
		expect(summary).toContain("Couldn't find a billing file");
		expect(summary.indexOf("Config")).toBeLessThan(summary.indexOf("Runtime"));
		expect(summary).not.toContain("src/billing.ts");
		expect(summary.match(/the config didn't load/g)).toHaveLength(1);
		expect(summary).toContain("Database, Decimals");
		expect(summary).toContain("init --dry-run");
		const debug = render(true);
		expect(debug).toContain("src/billing.ts");
		expect(debug).toContain("Skipped: the config didn't load");
	});

	it("fails the database check when it can't connect", async () => {
		await billing(`{ database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...emptyPostgres(),
					withConnection: async () => {
						throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
					},
				}),
			},
		});

		expect(byId(checks, "database")).toMatchObject({ status: "fail" });
		expect(byId(checks, "database").message).toContain("ECONNREFUSED");
		expect(byId(checks, "schema").status).toBe("skip");
	});

	it("fails the decimals check when the pool reads the 38-digit literal back as a number", async () => {
		await billing(`{ database: {} }`);
		const healthy = emptyPostgres();

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...healthy,
					query: async (sql, params) =>
						sql.includes("numeric(38, 0)")
							? { rows: [{ value: 1.2345678901234568e37 }] }
							: healthy.query(sql, params),
				}),
			},
		});

		expect(byId(checks, "decimals")).toEqual({
			id: "decimals",
			status: "fail",
			message:
				"The database pool read the 38-digit value 12345678901234567890123456789012345678 back as the number 1.2345678901234568e+37; decimal columns must reach Senly as strings. Remove any custom pg NUMERIC (type 1700) parser and the mysql2 `decimalNumbers` option.",
			fix: "remove the custom pg NUMERIC (type 1700) parser or the mysql2 decimalNumbers option, then rerun npx @senly/cli doctor",
		});
		expect(byId(checks, "database").status).toBe("pass");
	});

	it("says what failed and why when the connection throws a CliError", async () => {
		await billing(`{ database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...emptyPostgres(),
					withConnection: async () => {
						throw new CliError({
							reason: "api_error",
							message: "The pool is closed",
							why: "Something ended it early.",
							fix: { text: "restart" },
							agent: {
								retry: "none",
								needs_customer: false,
								instruction: "Restart.",
							},
						});
					},
				}),
			},
		});

		const { message } = byId(checks, "database");
		expect(message).toContain("The pool is closed");
		expect(message).toContain("Something ended it early.");
	});

	it("reports an unsupported database adapter with its own fix", async () => {
		await billing(`{ database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => {
					throw new CliError({
						reason: "database_unsupported",
						message: "Unsupported database",
						why: "Unknown adapter.",
						fix: { text: "pass a pg Pool" },
					});
				},
			},
		});

		expect(byId(checks, "database")).toMatchObject({
			status: "fail",
			fix: "pass a pg Pool",
		});
	});

	it("reports balance_drift findings under database when customer_balances differs from customer_balance_transactions", async () => {
		await billing(`{ database: {} }`);
		const base = emptyPostgres();
		const query: QueryFn = async (sql, params) => {
			if (sql.includes("from information_schema.columns")) {
				return {
					rows: [
						{
							table_name: "customer_balances",
							column_name: "balance",
							data_type: "bigint",
							udt_name: "int8",
							character_maximum_length: null,
							numeric_precision: 64,
							numeric_scale: 0,
							datetime_precision: null,
							is_nullable: "NO",
							column_default: "0",
						},
						{
							table_name: "customer_balance_transactions",
							column_name: "amount",
							data_type: "bigint",
							udt_name: "int8",
							character_maximum_length: null,
							numeric_precision: 64,
							numeric_scale: 0,
							datetime_precision: null,
							is_nullable: "NO",
							column_default: null,
						},
					],
				};
			}
			if (sql.includes("FROM customer_balances") && sql.includes("UNION ALL")) {
				return {
					rows: [
						{
							customer_id: "cust-high",
							currency: "KES",
							cached_balance: "10500",
							derived_balance: "10000",
						},
						{
							customer_id: "cust-low",
							currency: "KES",
							cached_balance: "9500",
							derived_balance: "10000",
						},
					],
				};
			}
			return base.query(sql, params);
		};

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...base,
					query,
					withConnection: (fn) => fn(query),
				}),
			},
		});

		const dbCheck = byId(checks, "database");
		expect(dbCheck.status).toBe("fail");
		expect(dbCheck.findings).toHaveLength(2);
		expect(dbCheck.findings).toEqual([
			expect.objectContaining({
				code: "balance_drift",
				status: "fail",
				message: expect.stringContaining("cus_cust-high"),
			}),
			expect.objectContaining({
				code: "balance_drift",
				status: "fail",
				message: expect.stringContaining("cus_cust-low"),
			}),
		]);
	});

	it("reports inflow_difference findings under receipts and passes when reassignment cancels out", async () => {
		await billing(`{ database: {} }`);
		const base = emptyPostgres();
		const tableCols = (tableName: string, columnName: string) => ({
			table_name: tableName,
			column_name: columnName,
			data_type: "uuid",
			udt_name: "uuid",
			character_maximum_length: null,
			numeric_precision: null,
			numeric_scale: null,
			datetime_precision: null,
			is_nullable: "NO",
			column_default: null,
		});
		const makeQuery =
			(includeCorrection: boolean): QueryFn =>
			async (sql, params) => {
				if (sql.includes("from information_schema.columns")) {
					return {
						rows: [
							tableCols("payment_receipts", "id"),
							tableCols("payment_receipt_allocations", "id"),
							tableCols("payment_attempts", "id"),
							tableCols("ledger_entries", "id"),
							tableCols("refunds", "id"),
						],
					};
				}
				if (sql.includes("FROM ledger_entries")) {
					return {
						rows: [
							{
								id: "le-1",
								direction: "DEBIT",
								amount: "10000",
								currency: "KES",
								source_type: "payment_intent",
								source_id: "pi-1",
								provider: "DARAJA",
								created_at: "2026-11-23T10:00:00.000Z",
							},
							{
								id: "le-2",
								direction: "DEBIT",
								amount: "10000",
								currency: "KES",
								source_type: "payment_intent",
								source_id: "pi-2",
								provider: "DARAJA",
								created_at: "2026-11-24T10:00:00.000Z",
							},
							...(includeCorrection
								? [
										{
											id: "le-corr",
											direction: "CREDIT",
											amount: "10000",
											currency: "KES",
											source_type: "refund",
											source_id: "ref-corr",
											provider: "DARAJA",
											created_at: "2026-11-24T10:00:00.000Z",
										},
									]
								: []),
						],
					};
				}
				if (sql.includes("FROM refunds")) {
					return {
						rows: includeCorrection
							? [{ id: "ref-corr", payment_intent_id: "pi-1" }]
							: [],
					};
				}
				if (sql.includes("FROM payment_receipts")) {
					return {
						rows: [
							{
								id: "rcpt-1",
								provider: "DARAJA",
								network: "mpesa",
								asset_id: "KES",
								asset_amount: "10000",
								amount: "10000",
								currency: "KES",
								status: "SETTLED",
								occurred_at: "2026-11-23T10:00:00.000Z",
								settled_at: "2026-11-23T10:00:00.000Z",
								settled_amount: "10000",
								settled_currency: "KES",
							},
						],
					};
				}
				if (sql.includes("FROM payment_receipt_allocations")) {
					return {
						rows: [
							{
								receipt_id: "rcpt-1",
								payment_intent_id: "pi-1",
								amount: "10000",
								currency: "KES",
							},
							{
								receipt_id: "rcpt-1",
								payment_intent_id: "pi-2",
								amount: "10000",
								currency: "KES",
							},
						],
					};
				}
				if (sql.includes("FROM payment_attempts")) {
					return { rows: [] };
				}
				return base.query(sql, params);
			};

		const failQuery = makeQuery(false);
		const failedChecks = await runChecks({
			cwd: dir,
			deps: {
				now: new Date("2026-11-26T08:00:00.000Z"),
				openDatabase: async () => ({
					...base,
					query: failQuery,
					withConnection: (fn) => fn(failQuery),
				}),
			},
		});
		const failedReceipts = byId(failedChecks, "receipts");
		expect(failedReceipts.status).toBe("fail");
		expect(failedReceipts.findings).toEqual([
			expect.objectContaining({
				code: "inflow_difference",
				status: "fail",
				message: expect.stringContaining("2026-11-24"),
			}),
		]);

		const passQuery = makeQuery(true);
		const passedChecks = await runChecks({
			cwd: dir,
			deps: {
				now: new Date("2026-11-26T08:00:00.000Z"),
				openDatabase: async () => ({
					...base,
					query: passQuery,
					withConnection: (fn) => fn(passQuery),
				}),
			},
		});
		const passedReceipts = byId(passedChecks, "receipts");
		expect(passedReceipts.status).toBe("pass");
		expect(passedReceipts.findings ?? []).toEqual([]);
	});

	it("fails the schema check with a migrate fix when the database is behind", async () => {
		await put(
			"src/billing.ts",
			[
				`import { column, defineTable } from ${JSON.stringify(SCHEMA_ENTRY)};`,
				`const accounts = defineTable("accounts", { id: column.id() });`,
				"export const billing = { $schema: { accounts }, options: { database: {} } };",
			].join("\n"),
		);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		expect(byId(checks, "database").status).toBe("pass");
		expect(byId(checks, "schema")).toMatchObject({
			status: "fail",
			fix: "npx @senly/cli migrate",
		});
	});

	it("names the step and the table when a migration step names a table the billing file does not declare", async () => {
		await put(
			"src/billing.ts",
			[
				`import { column, defineTable } from ${JSON.stringify(SCHEMA_ENTRY)};`,
				`const payment_receipts = defineTable("payment_receipts", { id: column.id() });`,
				"export const billing = { $schema: { payment_receipts }, options: { database: {} } };",
			].join("\n"),
		);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		expect(byId(checks, "database").status).toBe("pass");
		const migration = byId(checks, "migration");
		expect(migration.status).toBe("fail");
		expect(migration.message).toContain("2026-11-22-03-provider-type-retype");
		expect(migration.message).toContain("payment_intents");
		expect(JSON.stringify(checks)).not.toContain("Couldn't reach the database");
	});

	it("reports a real connection failure as an unreachable database", async () => {
		await billing(`{ database: {} }`);
		const refused = Object.assign(new Error("connect ECONNREFUSED"), {
			code: "ECONNREFUSED",
		});

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...emptyPostgres(),
					withConnection: async () => {
						throw refused;
					},
				}),
			},
		});

		expect(byId(checks, "database").message).toContain(
			"Couldn't reach the database",
		);
	});

	it("names each missing provider variable", async () => {
		process.env.DARAJA_CONSUMER_KEY = "key";
		await darajaBilling();

		const check = byId(await runChecks({ cwd: dir }), "providerReport");

		expect(check.status).toBe("fail");
		const inactive = check.findings?.find(
			(finding) => finding.code === "network_inactive",
		);
		expect(inactive?.variables).toContain("DARAJA_PASS_KEY");
		expect(inactive?.variables).not.toContain("DARAJA_CONSUMER_KEY");
	});

	it("passes the redis check for ioredis when REDIS_URL is set", async () => {
		await put(
			"package.json",
			JSON.stringify({ dependencies: { ioredis: "^5.0.0" } }),
		);
		await billing(`{}`);
		expect(byId(await runChecks({ cwd: dir }), "redis")).toMatchObject({
			status: "fail",
			fix: "set REDIS_URL in .env",
		});

		process.env.REDIS_URL = "redis://localhost:6379";
		const check = byId(
			await runChecks({ cwd: dir, deps: reachable() }),
			"redis",
		);

		expect(check.status).toBe("pass");
		expect(check.message).toContain("ioredis");
	});

	describe("live service checks", () => {
		const withIoredis = async () => {
			await put(
				"package.json",
				JSON.stringify({ dependencies: { ioredis: "^5.0.0" } }),
			);
			await billing(`{}`);
			process.env.REDIS_URL = "redis://:hunter2secret@localhost:6379";
		};

		it("fails the redis check with the connection error and hides the password", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => {
							throw new Error(
								"connect ECONNREFUSED 127.0.0.1:6379 redis://:hunter2secret@localhost:6379",
							);
						},
					},
				}),
				"redis",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("ECONNREFUSED");
			expect(`${check.message} ${check.fix}`).not.toContain("hunter2secret");
		});

		it("opens the redis connection with a 5 second limit", async () => {
			await withIoredis();
			const seen: number[] = [];

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async ({ timeoutMs }) => {
							seen.push(timeoutMs);
						},
					},
				}),
				"redis",
			);

			expect(check.status).toBe("pass");
			expect(seen).toEqual([5000]);
		});

		it("passes when Redis uses noeviction, standalone mode, and persistence is enabled", async () => {
			await withIoredis();
			const withAof = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: false,
							maxmemoryPolicy: "noeviction",
							appendonly: true,
							save: "",
						}),
					},
				}),
				"redis",
			);
			const withRdb = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: false,
							maxmemoryPolicy: "NOEVICTION",
							appendonly: false,
							save: "3600 1 300 100",
						}),
					},
				}),
				"redis",
			);

			expect(withAof.status).toBe("pass");
			expect(withRdb.status).toBe("pass");
		});

		it("fails when Redis maxmemory-policy is not noeviction", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: false,
							maxmemoryPolicy: "allkeys-lru",
							appendonly: true,
							save: "3600 1",
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("allkeys-lru");
			expect(check.message).toContain("noeviction");
			expect(check.fix).toContain("maxmemory-policy noeviction");
		});

		it("fails when Redis cluster mode is enabled", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: true,
							maxmemoryPolicy: "noeviction",
							appendonly: true,
							save: "3600 1",
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("cluster mode");
			expect(check.fix).toContain("REDIS_URL");
		});

		it("fails with both reasons when Redis cluster mode and an eviction policy are both set", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: true,
							maxmemoryPolicy: "allkeys-lru",
							appendonly: false,
							save: "",
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("cluster mode");
			expect(check.message).toContain("allkeys-lru");
			expect(check.fix).toContain("REDIS_URL");
			expect(check.fix).toContain("maxmemory-policy noeviction");
		});

		it("warns when ACL blocks reading cluster mode and maxmemory-policy", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: null,
							maxmemoryPolicy: null,
							appendonly: null,
							save: null,
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("cluster mode");
			expect(check.message).toContain("maxmemory-policy");
			expect(check.fix).toContain("maxmemory-policy noeviction");
			expect(check.fix).toContain("standalone or Sentinel");
		});

		it("warns on managed Redis when AOF is off and CONFIG GET save is blocked", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: false,
							maxmemoryPolicy: "noeviction",
							appendonly: false,
							save: null,
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("AOF persistence is off");
			expect(check.message).toContain("RDB save rules could not be read");
			expect(check.fix).toContain("appendonly yes");
		});

		it("warns when Redis persistence (AOF and RDB) is off", async () => {
			await withIoredis();
			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						pingRedis: async () => ({
							clusterEnabled: false,
							maxmemoryPolicy: "noeviction",
							appendonly: false,
							save: "",
						}),
					},
				}),
				"redis",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("persistence is off");
			expect(check.fix).toContain("appendonly yes");
		});

		it("parses Redis INFO fallbacks, RESP3 maps, and empty-string config replies", () => {
			expect(
				parseRedisConfigGetValue(
					{ "maxmemory-policy": "noeviction" },
					"maxmemory-policy",
				),
			).toBe("noeviction");

			expect(
				parseRedisProbe({
					clusterInfo: "# Cluster\r\ncluster_enabled:1\r\n",
					memoryInfo: "# Memory\r\nmaxmemory_policy:volatile-lru\r\n",
					persistenceInfo: "# Persistence\r\naof_enabled:0\r\n",
					policyConfig: ["maxmemory-policy", "   "],
					appendonlyConfig: ["appendonly", "unexpected"],
					saveConfig: null,
				}),
			).toEqual({
				clusterEnabled: true,
				maxmemoryPolicy: "volatile-lru",
				appendonly: false,
				save: null,
			});

			expect(
				parseRedisProbe({
					clusterInfo: "# Cluster\r\ncluster_enabled:0\r\n",
					policyConfig: ["maxmemory-policy", "noeviction"],
					appendonlyConfig: ["appendonly", "no"],
					saveConfig: ["save", ""],
				}),
			).toEqual({
				clusterEnabled: false,
				maxmemoryPolicy: "noeviction",
				appendonly: false,
				save: "",
			});
		});

		it("probes a RedisConnection, handles ACL-rejected CONFIG GET, and always disconnects", async () => {
			const calls: string[] = [];
			let disconnected = false;
			const aclClient: RedisConnection = {
				connect: async () => {
					calls.push("connect");
				},
				ping: async () => {
					calls.push("ping");
					return "PONG";
				},
				info: async (section) => {
					calls.push(`info:${section ?? ""}`);
					if (section === "cluster")
						return "# Cluster\r\ncluster_enabled:0\r\n";
					if (section === "memory")
						return "# Memory\r\nmaxmemory_policy:noeviction\r\n";
					return "# Persistence\r\naof_enabled:1\r\n";
				},
				config: async (_command, parameter) => {
					calls.push(`config:${parameter}`);
					throw new Error("NOPERM this user has no permissions to run CONFIG");
				},
				disconnect: () => {
					disconnected = true;
				},
				on: () => {},
			};

			const probe = await probeRedisConnection(aclClient, 5000);

			expect(probe).toEqual({
				clusterEnabled: false,
				maxmemoryPolicy: "noeviction",
				appendonly: true,
				save: null,
			});
			expect(disconnected).toBe(true);
			expect(calls).toEqual([
				"connect",
				"ping",
				"info:cluster",
				"info:memory",
				"info:persistence",
				"config:maxmemory-policy",
				"config:appendonly",
				"config:save",
			]);

			let failedDisconnected = false;
			const failingClient: RedisConnection = {
				connect: async () => {},
				ping: async () => {
					throw new Error("NOAUTH Authentication required");
				},
				info: async () => "",
				config: async () => null,
				disconnect: () => {
					failedDisconnected = true;
				},
				on: () => {},
			};

			await expect(probeRedisConnection(failingClient, 5000)).rejects.toThrow(
				"NOAUTH",
			);
			expect(failedDisconnected).toBe(true);
		});

		it("pings Upstash over REST and fails on a rejected token", async () => {
			await put(
				"package.json",
				JSON.stringify({ dependencies: { "@upstash/redis": "^1.0.0" } }),
			);
			await put(
				".env",
				"UPSTASH_REDIS_REST_URL=https://example.upstash.io\nUPSTASH_REDIS_REST_TOKEN=upstashtoken123\nREDIS_URL=rediss://example.upstash.io:6379\n",
			);
			await billing(`{}`);
			const calls: [string, string | undefined][] = [];
			const answer =
				(status: number): Fetcher =>
				async (input, init) => {
					calls.push([String(input), String(init?.body)]);
					return new Response("{}", { status });
				};

			const good = byId(
				await runChecks({ cwd: dir, deps: { fetch: answer(200) } }),
				"redis",
			);
			const bad = byId(
				await runChecks({ cwd: dir, deps: { fetch: answer(401) } }),
				"redis",
			);

			expect(good.status).toBe("pass");
			expect(calls[0]).toEqual(["https://example.upstash.io", '["PING"]']);
			expect(bad.status).toBe("fail");
			expect(bad.message).toContain("401");
			expect(bad.message).not.toContain("upstashtoken123");
		});

		it("reports an inconclusive network check apart from a pass or a failure", async () => {
			Object.assign(process.env, PROVIDER_ENV);
			await darajaBilling();

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						resolveProjectPackage: () => true,
						checkProviderNetworks: networkChecks([
							MPESA_CHECK("inconclusive", "timeout"),
						]),
					},
				}),
				"providerReport",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toBe(
				"M-PESA active. Network checks: 0 passed, 0 failed, 1 inconclusive",
			);
			expect(check.findings).toEqual([
				expect.objectContaining({
					code: "network_check_inconclusive",
					status: "warn",
				}),
			]);
		});

		it("warns with the codes a passed network check warned about, such as a contract-code mismatch", async () => {
			Object.assign(process.env, PROVIDER_ENV);
			await darajaBilling();

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						resolveProjectPackage: () => true,
						checkProviderNetworks: networkChecks([
							{
								...MPESA_CHECK("passed"),
								warnings: ["STABLECOIN_CONTRACT_CODE_MISMATCH"],
							},
						]),
					},
				}),
				"providerReport",
			);

			expect(check.status).toBe("warn");
			expect(check.findings).toEqual([
				expect.objectContaining({
					code: "network_check_warning",
					status: "warn",
					message:
						"M-PESA has check warnings: STABLECOIN_CONTRACT_CODE_MISMATCH.",
				}),
			]);
		});

		it("fails the provider report when a network check fails, without the secret", async () => {
			Object.assign(process.env, PROVIDER_ENV, {
				DARAJA_CONSUMER_SECRET: "revoked-secret-value",
			});
			await darajaBilling();

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						resolveProjectPackage: () => true,
						checkProviderNetworks: networkChecks([
							MPESA_CHECK("failed", "DARAJA_CREDENTIALS_REJECTED"),
						]),
					},
				}),
				"providerReport",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("0 passed, 1 failed, 0 inconclusive");
			expect(check.findings).toEqual([
				expect.objectContaining({
					code: "network_check_failed",
					status: "fail",
				}),
			]);
			expect(JSON.stringify(check)).not.toContain("revoked-secret-value");
		});

		it("fails and names the health code when provider_network_health marks a network unhealthy", async () => {
			Object.assign(process.env, PROVIDER_ENV);
			await darajaBilling();
			const query: QueryFn = async (sql) => {
				if (sql.includes("from provider_network_health")) {
					return {
						rows: [
							{
								provider: "EVM",
								network: "base",
								status: "unhealthy",
								code: "STABLECOIN_CHAIN_MISMATCH",
							},
						],
					};
				}
				if (sql.includes("current_schema() as name")) {
					return { rows: [{ name: "public" }] };
				}
				return { rows: [] };
			};

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						...reachable(),
						openDatabase: async () => ({
							...emptyPostgres(),
							query,
							withConnection: (fn) => fn(query),
						}),
						checkProviderNetworks: networkChecks([MPESA_CHECK("passed")]),
					},
				}),
				"providerReport",
			);

			expect(check.status).toBe("fail");
			expect(check.findings).toContainEqual(
				expect.objectContaining({
					code: "network_unhealthy",
					status: "fail",
					message: expect.stringContaining("STABLECOIN_CHAIN_MISMATCH"),
				}),
			);
		});

		it("fails the instance mode when the database holds the other mode", async () => {
			Object.assign(process.env, PROVIDER_ENV);
			await darajaBilling();
			const query: QueryFn = async (sql) => ({
				rows: sql.includes("payment_instance_state")
					? [{ mode: "live" }]
					: sql.includes("current_schema() as name")
						? [{ name: "public" }]
						: [],
			});

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						...reachable(),
						openDatabase: async () => ({
							...emptyPostgres(),
							query,
							withConnection: (fn) => fn(query),
						}),
					},
				}),
				"instanceMode",
			);

			expect(check).toMatchObject({
				status: "fail",
				message:
					"The database is in live mode and the environment selects test mode",
			});
			expect(check.findings).toEqual([
				expect.objectContaining({ code: "instance_mode_changed" }),
			]);
		});
	});

	it("names the missing Upstash token in the redis fix", async () => {
		await put(
			"package.json",
			JSON.stringify({ dependencies: { "@upstash/redis": "^1.0.0" } }),
		);
		await put(
			".env",
			"UPSTASH_REDIS_REST_URL=https://example.upstash.io\nREDIS_URL=rediss://example.upstash.io:6379\n",
		);
		await billing(`{}`);

		const check = byId(await runChecks({ cwd: dir }), "redis");

		expect(check).toMatchObject({
			status: "fail",
			fix: "set UPSTASH_REDIS_REST_TOKEN in .env",
		});
		expect(check.message).toContain("Upstash");
	});

	it("checks the tunnel env only when the plugin is enabled", async () => {
		await billing(`{}`);
		expect(byId(await runChecks({ cwd: dir }), "tunnel").status).toBe("pass");

		await billing(`{ plugins: [{ id: "tunnel" }] }`);
		const check = byId(await runChecks({ cwd: dir }), "tunnel");
		expect(check.status).toBe("fail");
		expect(check.message).toContain("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
	});

	it("accepts a Studio-only hostname without callback deployment credentials", async () => {
		await billing(
			`{ plugins: [{ id: "tunnel", cloudflare:{studio:{hostname:"studio.example.com"}} }] }`,
		);
		expect(byId(await runChecks({ cwd: dir }), "tunnel")).toMatchObject({
			status: "pass",
			message: expect.stringContaining("Only Studio"),
		});
	});

	it("checks a shared Worker connection without asking for standalone tunnel permissions", async () => {
		await billing(
			`{ plugins: [{ id: "tunnel", cloudflare: { studio: {hostname: "studio.acme.dev"}, callbacks: {hostname: "studio.acme.dev"} } }] }`,
		);
		await put(".env", "SENLY_TUNNEL_CLOUDFLARE_TOKEN=tok\n");
		const check = byId(
			await runChecks({
				cwd: dir,
				deps: {
					checkTunnelPermission: async () => {
						throw new Error("Unexpected permission request");
					},
				},
			}),
			"tunnel",
		);
		expect(check.message).toContain("share a Cloudflare Worker");
	});

	describe("Workers Scripts permission", () => {
		const withKeys = async () => {
			await billing(`{ plugins: [{ id: "tunnel" }] }`);
			await put(
				".env",
				[
					"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID=acct1",
					"SENLY_TUNNEL_CLOUDFLARE_TOKEN=tok",
					"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME=dev.acme.com",
				].join("\n"),
			);
		};

		it("tests the token permission before asking the app for the tunnel state", async () => {
			await withKeys();
			const calls: unknown[] = [];

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						checkTunnelPermission: async (options) => {
							calls.push(options);
							return { status: "granted" };
						},
					},
				}),
				"tunnel",
			);

			expect(calls).toEqual([{ accountId: "acct1", apiToken: "tok" }]);
			expect(check.status).toBe("warn");
			expect(check.message).toContain(
				"The Cloudflare token can edit Workers scripts and read tunnels, but the tunnel state is unknown",
			);
		});

		it("fails and names the missing permission", async () => {
			await withKeys();

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						checkTunnelPermission: async () => ({
							status: "missing",
							permissions: [
								"Workers Scripts Write (account)",
								"Cloudflare Tunnel Read (account)",
							],
							message: "missing",
						}),
					},
				}),
				"tunnel",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toBe(
				'The Cloudflare token lacks the "Workers Scripts Write (account)" and "Cloudflare Tunnel Read (account)" permission',
			);
			expect(check.fix).toContain(
				'add "Workers Scripts Write (account)" and "Cloudflare Tunnel Read (account)" to SENLY_TUNNEL_CLOUDFLARE_TOKEN',
			);
		});

		const answer = async (httpStatus: number) => {
			await withKeys();
			return byId(
				await runChecks({
					cwd: dir,
					deps: {
						checkTunnelPermission: async () => ({
							status: "unknown",
							httpStatus,
							message: `Cloudflare answered the permission test with status ${httpStatus}.`,
						}),
					},
				}),
				"tunnel",
			);
		};

		it("fails and says the token or the account ID is wrong for a 400", async () => {
			const check = await answer(400);

			expect(check.status).toBe("fail");
			expect(check.message).toBe(
				"Cloudflare answered with status 400. The token or the account ID is wrong",
			);
			expect(check.fix).toContain("SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID");
			expect(check.fix).not.toContain("reachable");
		});

		it.each([0, 500, 503])(
			"warns to rerun when Cloudflare is reachable for status %i",
			async (httpStatus) => {
				const check = await answer(httpStatus);

				expect(check.status).toBe("warn");
				expect(check.fix).toContain("when Cloudflare is reachable");
			},
		);

		it("warns without saying Cloudflare is unreachable for another status", async () => {
			const check = await answer(429);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("status 429");
			expect(check.fix).not.toContain("reachable");
		});
	});

	describe("tunnel state", () => {
		const tunnelApp = async (
			body: Record<string, string> | null,
			status = 200,
		): Promise<string[]> => {
			const paths: string[] = [];
			const server = createServer((req, res) => {
				paths.push(`${req.method} ${req.url}`);
				res.statusCode = status;
				res.setHeader("content-type", "application/json");
				res.end(body === null ? "" : JSON.stringify(body));
			});
			servers.push(server);
			await once(server.listen(0, "127.0.0.1"), "listening");
			// SAFETY: listen(port, host) binds TCP, so address() is an AddressInfo.
			const { port } = server.address() as AddressInfo;
			await billing(
				`{ baseURL: "http://127.0.0.1:${port}", plugins: [{ id: "tunnel" }] }`,
			);
			await put(
				".env",
				[
					"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID=acct1",
					"SENLY_TUNNEL_CLOUDFLARE_TOKEN=tok",
					"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME=dev.acme.com",
				].join("\n"),
			);
			return paths;
		};

		const tunnelCheck = async (): Promise<Check> =>
			byId(
				await runChecks({
					cwd: dir,
					deps: { checkTunnelPermission: async () => ({ status: "granted" }) },
				}),
				"tunnel",
			);

		it("passes and shows the public address when the tunnel is connected", async () => {
			const paths = await tunnelApp({
				state: "connected",
				url: "https://dev.acme.com",
				workerName: "senly-tunnel",
				hostname: "dev.acme.com",
			});

			const check = await tunnelCheck();

			expect(check).toEqual({
				id: "tunnel",
				status: "pass",
				message: "Tunnel connected at https://dev.acme.com",
			});
			expect(paths.some((path) => path.endsWith("/tunnel/status"))).toBe(true);
		});

		it("fails with the app's error message when the tunnel is in error", async () => {
			await tunnelApp({
				state: "error",
				message: "Cloudflare refused the Worker upload: script too large",
			});

			const check = await tunnelCheck();

			expect(check.status).toBe("fail");
			expect(check.message).toBe(
				"Tunnel failed to connect: Cloudflare refused the Worker upload: script too large",
			);
			expect(check.fix).toContain("restart the dev server");
		});

		it.each([
			["connecting", "Tunnel is still connecting"],
			["disabled", "The app reports the tunnel as off"],
		])("warns while the app reports %s", async (state, message) => {
			await tunnelApp({ state });

			const check = await tunnelCheck();

			expect(check).toMatchObject({ status: "warn", message });
		});

		it("warns with the reason when the app isn't answering", async () => {
			await tunnelApp({ state: "connected", url: "https://dev.acme.com" });
			await billing(
				`{ baseURL: "${await closedPort()}", plugins: [{ id: "tunnel" }] }`,
			);

			const check = await tunnelCheck();

			expect(check.status).toBe("warn");
			expect(check.message).toContain(
				"the app isn't answering at http://127.0.0.1:",
			);
			expect(check.fix).toContain("start the dev server");
		});

		it("warns when the app has no tunnel route", async () => {
			await tunnelApp(null, 404);

			const check = await tunnelCheck();

			expect(check.status).toBe("warn");
			expect(check.message).toContain("the app has no /tunnel/status route");
		});

		it("keeps the Cloudflare permission warning and adds why the app is silent", async () => {
			await tunnelApp(null, 404);

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						checkTunnelPermission: async () => ({
							status: "unknown",
							httpStatus: 503,
							message: "Cloudflare answered with status 503.",
						}),
					},
				}),
				"tunnel",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("status 503");
			expect(check.message).toContain("Tunnel state unknown: the app has no");
			expect(check.fix).toContain("when Cloudflare is reachable");
		});
	});

	it("warns on vatBasis when tax.vatBasis is absent with finalized invoices or when both bases are open, and fails on invalid finalized vat_basis", async () => {
		const base = emptyPostgres();
		const invoicesColumn = {
			table_name: "invoices",
			column_name: "vat_basis",
			data_type: "character varying",
			udt_name: "varchar",
			character_maximum_length: 16,
			numeric_precision: null,
			numeric_scale: null,
			datetime_precision: null,
			is_nullable: "YES",
			column_default: null,
		};
		const makeDb = (counts: {
			finalized_count: number;
			invalid_finalized_count: number;
			open_cash_count: number;
			open_accrual_count: number;
			any_cash_count: number;
		}): Database => {
			const query: QueryFn = async (sql, params) => {
				if (sql.includes("from information_schema.columns")) {
					return { rows: [invoicesColumn] };
				}
				if (sql.includes("AS invalid_finalized_count")) {
					return { rows: [counts] };
				}
				return base.query(sql, params);
			};
			return {
				...base,
				query,
				withConnection: (fn) => fn(query),
			};
		};

		await billing(`{ database: {} }`);
		const implicitChecks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () =>
					makeDb({
						finalized_count: 2,
						invalid_finalized_count: 0,
						open_cash_count: 2,
						open_accrual_count: 0,
						any_cash_count: 2,
					}),
			},
		});
		expect(byId(implicitChecks, "vatBasis")).toMatchObject({
			status: "warn",
			findings: [
				expect.objectContaining({
					code: "vat_basis_implicit",
					status: "warn",
				}),
			],
		});
		expect(byId(implicitChecks, "vatBasis").message).toContain("'cash'");

		await billing(`{ database: {}, tax: { vatBasis: "accrual" } }`);
		const mixedChecks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () =>
					makeDb({
						finalized_count: 3,
						invalid_finalized_count: 0,
						open_cash_count: 1,
						open_accrual_count: 2,
						any_cash_count: 1,
					}),
			},
		});
		expect(byId(mixedChecks, "vatBasis")).toMatchObject({
			status: "warn",
			findings: [
				expect.objectContaining({
					code: "mixed_open_vat_bases",
					status: "warn",
				}),
			],
		});

		const invalidChecks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () =>
					makeDb({
						finalized_count: 1,
						invalid_finalized_count: 1,
						open_cash_count: 0,
						open_accrual_count: 0,
						any_cash_count: 0,
					}),
			},
		});
		expect(byId(invalidChecks, "vatBasis")).toMatchObject({
			status: "fail",
			findings: [
				expect.objectContaining({
					code: "invalid_invoice_vat_basis",
					status: "fail",
				}),
			],
		});

		const cleanChecks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () =>
					makeDb({
						finalized_count: 2,
						invalid_finalized_count: 0,
						open_cash_count: 0,
						open_accrual_count: 2,
						any_cash_count: 0,
					}),
			},
		});
		expect(byId(cleanChecks, "vatBasis")).toMatchObject({
			status: "pass",
			message: "Configured as 'accrual'",
		});
	});

	it("notes the database dialect it opened and the Redis client it found", async () => {
		await put(
			"package.json",
			JSON.stringify({ dependencies: { "@upstash/redis": "^1.0.0" } }),
		);
		await billing(`{ database: {} }`);
		takeRunNote();

		await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		expect(takeRunNote()).toEqual({ database: "postgres", redis: "upstash" });
	});

	it("notes the framework and package manager it detects", async () => {
		await put(
			"package.json",
			JSON.stringify({ dependencies: { hono: "^4.0.0" } }),
		);
		await put("pnpm-lock.yaml", "");
		await billing(`{ database: {} }`);
		takeRunNote();

		await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		expect(takeRunNote()).toMatchObject({
			framework: "hono",
			packageManager: "pnpm",
		});
	});

	it("records a failed check as a failed run and exits 1", async () => {
		const sent: CliCommandProperties[] = [];
		const telemetry: CliTelemetry = {
			shouldShowNotice: async () => false,
			markNoticeShown: async () => {},
			send: async (properties) => {
				sent.push(properties);
			},
		};
		await put(
			"package.json",
			JSON.stringify({ dependencies: { ioredis: "^5.0.0" } }),
		);
		await billing(`{ baseURL: "${await closedPort()}" }`);

		let code: number | undefined;
		try {
			await runCli(main, ["doctor", "--cwd", dir, "--json"], { telemetry });
		} catch (error) {
			if (!(error instanceof ExitCalled)) throw error;
			code = error.code;
		}

		expect(code).toBe(1);
		expect(JSON.parse(stdout.join(""))).toMatchObject({ outcome: "failed" });
		expect(sent).toEqual([
			expect.objectContaining({
				command: "doctor",
				flags: ["cwd", "json"],
				redis: "ioredis",
				outcome: "failure",
				errorCode: "CHECKS_FAILED",
			}),
		]);
	});

	it("warns on localChains when a local watch cursor is ahead of the local chain head", async () => {
		const ahead = await checkLocalChains({
			env: {
				SENLY_EVM_LOCAL_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
			},
			report: null,
			cursors: [
				{
					provider: "EVM",
					network: "eip155:31337",
					account: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
					stream: "eip155:31337",
					positionOrder: 42n,
				},
			],
			deps: {
				readLocalChainHead: async () => 2n,
			},
		});
		expect(ahead).toMatchObject({
			id: "localChains",
			status: "warn",
			findings: [
				expect.objectContaining({
					code: "local_cursor_ahead_of_head",
					status: "warn",
				}),
			],
		});
		expect(ahead.message).toContain("42");
		expect(ahead.message).toContain("2");

		const synced = await checkLocalChains({
			env: {
				SENLY_EVM_LOCAL_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
			},
			report: null,
			cursors: [
				{
					provider: "EVM",
					network: "eip155:31337",
					account: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
					stream: "eip155:31337",
					positionOrder: 2n,
				},
			],
			deps: {
				readLocalChainHead: async () => 5n,
			},
		});
		expect(synced).toMatchObject({
			id: "localChains",
			status: "pass",
		});

		const unconfigured = await checkLocalChains({
			env: {},
			report: null,
			cursors: [],
		});
		expect(unconfigured).toMatchObject({
			id: "localChains",
			status: "pass",
			message: "No local chains configured",
		});

		const cursorsWithoutRpc = await checkLocalChains({
			env: {},
			report: null,
			cursors: [
				{
					provider: "EVM",
					network: "eip155:31337",
					account: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
					stream: "eip155:31337",
					positionOrder: 12n,
				},
			],
		});
		expect(cursorsWithoutRpc).toMatchObject({
			id: "localChains",
			status: "warn",
			findings: [
				expect.objectContaining({
					code: "local_rpc_unconfigured",
					status: "warn",
				}),
			],
		});

		const rpcWithoutCursors = await checkLocalChains({
			env: {
				SENLY_EVM_LOCAL_ADDRESS: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
				SENLY_EVM_LOCAL_RPC_URLS: "http://127.0.0.1:8545",
			},
			report: null,
			cursors: [],
			deps: {
				readLocalChainHead: async () => 5n,
			},
		});
		expect(rpcWithoutCursors).toMatchObject({
			id: "localChains",
			status: "pass",
			message: "Local EVM RPC reachable; no watch cursors recorded yet",
		});
	});

	it("warns on goLive for Base until one USD 1.00 payment settles on its pinned account", () => {
		const report: ProvidersReport = {
			mode: "live",
			storedMode: "live",
			currencies: ["USD"],
			x402: { state: "unset", origin: null, reasons: [] },
			providers: [
				{
					key: "evm",
					name: "EVM",
					adapterId: "EVM",
					status: "active",
					packages: [],
					networks: [
						{
							id: "base",
							slug: "base",
							name: "Base",
							mode: "live",
							assets: ["USDC"],
							state: "active",
							ports: [],
							reasons: [],
							warnings: [],
						},
						{
							id: "base-sepolia",
							slug: "base-sepolia",
							name: "Base Sepolia",
							mode: "test",
							assets: ["USDC"],
							state: "active",
							ports: [],
							reasons: [],
							warnings: [],
						},
					],
				},
			],
		};
		const pins = [
			{
				provider: "EVM",
				network: "base",
				account: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
			},
		];

		const unproven = checkGoLive({ report, pins, settled: [] });
		expect(unproven).toMatchObject({
			id: "goLive",
			status: "warn",
			findings: [
				expect.objectContaining({
					code: "go_live_unproven",
					status: "warn",
					message: expect.stringContaining("Base has no settled receipt"),
				}),
			],
		});
		expect(unproven.findings).toHaveLength(1);

		const otherAccount = checkGoLive({
			report,
			pins,
			settled: [
				{
					provider: "EVM",
					network: "base",
					account: "0x0000000000000000000000000000000000000001",
				},
			],
		});
		expect(otherAccount.status).toBe("warn");

		const settled = checkGoLive({
			report,
			pins,
			settled: [
				{
					provider: "EVM",
					network: "base",
					account: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
				},
			],
		});
		expect(settled).toMatchObject({ id: "goLive", status: "pass" });
	});

	it("skips localChains when the database check fails", async () => {
		await billing(`{ database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => ({
					...emptyPostgres(),
					withConnection: async () => {
						throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
					},
				}),
			},
		});

		expect(byId(checks, "database").status).toBe("fail");
		expect(byId(checks, "localChains")).toMatchObject({
			id: "localChains",
			status: "skip",
		});
	});
});

describe("paybill URLs", () => {
	const paybillCheck = async (
		baseURL: string,
		registered: string | null,
		alias = "shop",
	): Promise<Check> => {
		Object.assign(process.env, PROVIDER_ENV, {
			DARAJA_C2B_ENABLED: "true",
			DARAJA_CALLBACK_TOKEN_SECRET:
				"test-callback-secret-unique-to-the-merchant",
		});
		await billing(`{ baseURL: "${baseURL}", database: {} }`);
		return byId(
			await runChecks({
				cwd: dir,
				deps: {
					...reachable(),
					checkProviderNetworks: async (options) => ({
						report: await inspectProviders({
							...options,
							baseURL,
							providers: { [alias]: daraja() },
						}),
						networks: [MPESA_CHECK("passed")],
					}),
					resolveProjectPackage: () => true,
					openDatabase: async () => registeredFor(registered),
				},
			}),
			"paybillUrls",
		);
	};

	it("warns when paybill register-urls never ran for the short code", async () => {
		const check = await paybillCheck("https://shop.example.co.ke", null);

		expect(check).toMatchObject({
			status: "warn",
			message: "paybill register-urls has never run for short code 174379",
			fix: "npx @senly/cli paybill register-urls",
		});
	});

	it("warns when the app's address changed after register-urls ran", async () => {
		const check = await paybillCheck(
			"https://new.example.co.ke",
			"https://shop.example.co.ke/api/billing",
		);

		expect(check).toMatchObject({
			status: "warn",
			message:
				"The paybill URLs were registered for https://shop.example.co.ke/api/billing, and the app's address is now https://new.example.co.ke/api/billing",
			fix: "npx @senly/cli paybill register-urls",
		});
	});

	it("passes when register-urls ran with the app's current address", async () => {
		const check = await paybillCheck(
			"https://shop.example.co.ke",
			"https://shop.example.co.ke/api/billing",
		);

		expect(check).toMatchObject({
			status: "pass",
			message:
				"Registered for https://shop.example.co.ke/api/billing on 2026-11-20",
		});
	});

	it("warns when a new provider alias changes only the paybill callback paths", async () => {
		const baseURL = "https://shop.example.co.ke";
		const check = await paybillCheck(
			baseURL,
			baseURL + "/api/billing",
			"mobile",
		);
		expect(check.status).toBe("warn");
		expect(check.fix).toBe("npx @senly/cli paybill register-urls");
	});
	it("passes when M-PESA isn't active, even with no registration", async () => {
		await billing(`{ database: {} }`);

		const check = byId(
			await runChecks({
				cwd: dir,
				deps: { openDatabase: async () => registeredFor(null) },
			}),
			"paybillUrls",
		);

		expect(check).toMatchObject({
			status: "pass",
			message: "M-PESA isn't active",
		});
	});
});

describe("checkWalletConnect", () => {
	it("reports the WalletConnect project id as set from SENLY_WALLETCONNECT_PROJECT_ID", () => {
		expect(
			checkWalletConnect({ SENLY_WALLETCONNECT_PROJECT_ID: "wc_proj_1" }, null),
		).toEqual({
			id: "walletConnect",
			status: "pass",
			message: "set",
		});
	});

	it("reports the WalletConnect project id as not set when the variable is missing or blank", () => {
		for (const env of [{}, { SENLY_WALLETCONNECT_PROJECT_ID: "  " }])
			expect(checkWalletConnect(env, null)).toEqual({
				id: "walletConnect",
				status: "pass",
				message: "not set",
			});
	});
});

describe("x402 facilitator", () => {
	const kinds = (network: string, scheme = "exact") =>
		Response.json({ kinds: [{ x402Version: 2, scheme, network }] });

	it("exits 1 with x402 failed when the facilitator doesn't answer, and prints the origin only", async () => {
		const origin = await closedPort();
		process.env.SENLY_X402_FACILITATOR_URL = `${origin}/secret-path/facilitator`;
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run("--json");

		expect(code).toBe(1);
		const document = JSON.parse(stdout.join(""));
		const x402 = document.checks.find((check: Check) => check.id === "x402");
		expect(x402).toMatchObject({
			status: "fail",
			message: `The facilitator at ${origin} didn't answer GET /supported: the connection failed`,
		});
		const printed = stdout.join("") + stderr.join("");
		expect(printed).not.toContain("secret-path");
	});

	it("passes and reads nothing when SENLY_X402_FACILITATOR_URL isn't set", async () => {
		const fetch = vi.fn<Fetcher>();
		const check = await checkX402({
			env: {},
			mode: "none",
			storedMode: null,
			networks: ["eip155:8453"],
			deps: { fetch },
		});
		expect(check).toMatchObject({ id: "x402", status: "pass" });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("fails an http URL in production before calling it", async () => {
		const fetch = vi.fn<Fetcher>();
		const check = await checkX402({
			env: {
				NODE_ENV: "production",
				SENLY_X402_FACILITATOR_URL: "http://facilitator.example.com",
			},
			mode: "none",
			storedMode: null,
			networks: [],
			deps: { fetch },
		});
		expect(check).toMatchObject({
			status: "fail",
			message:
				"SENLY_X402_FACILITATOR_URL must use https outside development and test",
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("fails an http URL when the configured mode is live, even in development", async () => {
		const fetch = vi.fn<Fetcher>();
		const check = await checkX402({
			env: {
				NODE_ENV: "development",
				SENLY_X402_FACILITATOR_URL: "http://facilitator.example.com",
			},
			mode: "live",
			storedMode: null,
			networks: [],
			deps: { fetch },
		});
		expect(check).toMatchObject({
			status: "fail",
			message:
				"SENLY_X402_FACILITATOR_URL must use https outside development and test",
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("names the token when SENLY_X402_FACILITATOR_TOKEN is invalid", async () => {
		const fetch = vi.fn<Fetcher>();
		const check = await checkX402({
			env: {
				SENLY_X402_FACILITATOR_URL: "https://facilitator.example.com",
				SENLY_X402_FACILITATOR_TOKEN: "two words",
			},
			mode: "none",
			storedMode: null,
			networks: [],
			deps: { fetch },
		});
		expect(check).toMatchObject({
			status: "fail",
			message:
				"SENLY_X402_FACILITATOR_TOKEN must hold printable characters only, with no spaces",
			fix: expect.stringContaining("set SENLY_X402_FACILITATOR_TOKEN"),
		});
		expect(fetch).not.toHaveBeenCalled();
	});

	it("fails when no exact kind is listed for a network with x402 payments", async () => {
		const env = {
			NODE_ENV: "production",
			SENLY_X402_FACILITATOR_URL: "https://facilitator.example.com/v2/",
		};
		const fetch = vi.fn<Fetcher>(async () => kinds("eip155:84532"));

		const check = await checkX402({
			env,
			mode: "none",
			storedMode: "live",
			networks: ["eip155:8453"],
			deps: { fetch },
		});

		expect(fetch).toHaveBeenCalledWith(
			"https://facilitator.example.com/v2/supported",
			expect.objectContaining({ redirect: "error" }),
		);
		expect(check).toMatchObject({
			status: "fail",
			message:
				"The facilitator at https://facilitator.example.com lists no exact kind for eip155:8453, which is active and has x402 payments",
		});
	});

	it("fails a non-2xx answer and passes when every network with x402 payments has an exact kind", async () => {
		const env = {
			SENLY_X402_FACILITATOR_URL: "https://facilitator.example.com",
		};
		const down = await checkX402({
			env,
			mode: "none",
			storedMode: null,
			networks: [],
			deps: { fetch: async () => new Response("no", { status: 503 }) },
		});
		expect(down).toMatchObject({
			status: "fail",
			message:
				"The facilitator at https://facilitator.example.com didn't answer GET /supported: it answered 503",
		});

		const up = await checkX402({
			env,
			mode: "none",
			storedMode: null,
			networks: ["eip155:8453"],
			deps: { fetch: async () => kinds("eip155:8453") },
		});
		expect(up).toEqual({
			id: "x402",
			status: "pass",
			message:
				"The facilitator at https://facilitator.example.com supports exact on eip155:8453",
		});
	});

	it("checks the CAIP-2 network of every asset with x402 payments on an active network only", async () => {
		const database = emptyPostgres();
		const query: QueryFn = async (sql) =>
			sql.includes("from x402_payments")
				? {
						rows: [
							{ network: "base", asset_id: "eip155:8453/erc20:0xusdc" },
							{ network: "base", asset_id: "eip155:8453/erc20:0xeurc" },
							{
								network: "base-sepolia",
								asset_id: "eip155:84532/erc20:0xusdc",
							},
						],
					}
				: { rows: [] };
		const rows = await readX402Networks({ ...database, query });
		const report = (sepolia: string) => ({
			providers: [
				{
					networks: [
						{ id: "base", state: "active" },
						{ id: "base-sepolia", state: sepolia },
					],
				},
			],
		});
		expect(activeX402Networks(rows, report("active"))).toEqual([
			"eip155:8453",
			"eip155:84532",
		]);
		expect(activeX402Networks(rows, report("unset"))).toEqual(["eip155:8453"]);
	});
});
