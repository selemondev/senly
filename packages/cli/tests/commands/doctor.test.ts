import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { QueryFn } from "@senly/schema/engine";
import type { CliCommandProperties } from "@senly/telemetry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../src/commands/database";
import {
	type Check,
	type CheckId,
	checkRuntime,
	type DoctorDeps,
	type Fetcher,
	runChecks,
} from "../../src/commands/doctor";
import { CliError } from "../../src/core/errors";
import { type CliTelemetry, takeRunNote } from "../../src/core/telemetry";
import { main, runCli } from "../../src/main";
import { useNpxRunner } from "../npx-runner";

useNpxRunner();

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

const ENV_KEYS = [
	"SENLY_WEBHOOK_SECRET",
	"SENLY_URL",
	"NEXT_PUBLIC_SENLY_URL",
	"PUBLIC_SENLY_URL",
	"NUXT_PUBLIC_SENLY_URL",
	"DARAJA_CONSUMER_KEY",
	"DARAJA_CONSUMER_SECRET",
	"DARAJA_BUSINESS_SHORT_CODE",
	"DARAJA_PASS_KEY",
	"DARAJA_INITIATOR_NAME",
	"DARAJA_SECURITY_CREDENTIAL",
	"DARAJA_INITIATOR_PASSWORD",
	"SENLY_TUNNEL_CLOUDFLARE_ACCOUNT_ID",
	"SENLY_TUNNEL_CLOUDFLARE_TOKEN",
	"SENLY_TUNNEL_CLOUDFLARE_HOSTNAME",
	"REDIS_URL",
	"UPSTASH_REDIS_REST_URL",
	"UPSTASH_REDIS_REST_TOKEN",
	"DATABASE_URL",
	"SENLY_RUNTIME",
];

const PROVIDER_ENV = {
	DARAJA_CONSUMER_KEY: "key",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "pass",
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
		rows: sql.includes("current_schema() as name") ? [{ name: "public" }] : [],
	});
	return {
		dialect: "postgres",
		query,
		withConnection: (fn) => fn(query),
		close: async () => {},
	};
};

const IDS: CheckId[] = [
	"runtime",
	"config",
	"secret",
	"packages",
	"database",
	"redis",
	"schema",
	"migration",
	"endpointSecrets",
	"sharedEndpoints",
	"providers",
	"tunnel",
	"route",
];

const reachable = (): Pick<DoctorDeps, "pingRedis" | "fetch"> => ({
	pingRedis: async () => {},
	fetch: async () => Response.json({ access_token: "tok", expires_in: "3599" }),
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
		expect(text).toMatch(
			/[✗x] Webhook secret\s+SENLY_WEBHOOK_SECRET isn't set/,
		);
		expect(text).toContain("Fix: add SENLY_WEBHOOK_SECRET to .env");
		expect(text).toMatch(/[✓+] Runtime\s+/);
		expect(text).toMatch(/! Routes\s+/);
		expect(text).toMatch(/\d+ of 13 checks failed\./);
	});

	it("reports failed checks as one JSON document on stderr, nothing on stdout", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run("--json");

		expect(code).toBe(1);
		expect(stdout).toEqual([]);
		const doc = JSON.parse(stderr.join("").trim().split("\n").at(-1) ?? "");
		expect(doc).toMatchObject({
			status: "error",
			reason: "checks_failed",
			data: { outcome: "failed" },
		});
		expect(doc.message).toMatch(/^\d+ of 13 checks failed\.$/);
		const checks: {
			name: string;
			status: string;
			message: string;
			fix?: string;
		}[] = doc.data.checks;
		expect(checks.map((check) => check.name)).toEqual(IDS);
		for (const check of checks) {
			expect(["pass", "warn", "fail"]).toContain(check.status);
			expect(check.message).toEqual(expect.any(String));
			expect(Object.keys(check).sort()).toEqual(
				check.status === "pass"
					? ["message", "name", "status"]
					: ["fix", "message", "name", "status"],
			);
		}
		expect(checks.find((check) => check.name === "secret")).toMatchObject({
			status: "fail",
		});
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
		Object.assign(process.env, PROVIDER_ENV, {
			SENLY_WEBHOOK_SECRET: "s".repeat(64),
			REDIS_URL: "redis://localhost:6379",
		});
		await billing(`{ baseURL: "${(await serve(200)).url}", database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres(), ...reachable() },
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
		process.env.SENLY_WEBHOOK_SECRET = "a";
		await billing(`{ secret: "b" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "secret")).toMatchObject({ status: "fail" });
	});

	it("accepts options.secret without the env variable", async () => {
		await billing(`{ secret: "${"s".repeat(64)}" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "secret").status).toBe("pass");
	});

	it("fails the config check and skips what depends on it", async () => {
		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "config")).toMatchObject({
			status: "fail",
			fix: "npx @senly/cli init",
		});
		for (const id of ["database", "schema", "tunnel", "route"] as const) {
			expect(byId(checks, id).status).toBe("warn");
		}
		expect(checks.map((check) => check.id)).toEqual(IDS);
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
		expect(byId(checks, "schema").status).toBe("warn");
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

	it("names each missing provider key", async () => {
		process.env.DARAJA_CONSUMER_KEY = "key";
		await billing(`{}`);

		const check = byId(await runChecks({ cwd: dir }), "providers");

		expect(check.status).toBe("fail");
		expect(check.message).toContain("DARAJA_PASS_KEY");
		expect(check.message).not.toContain("DARAJA_CONSUMER_KEY");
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

		const darajaEnv = () =>
			Object.assign(process.env, PROVIDER_ENV, {
				DARAJA_CONSUMER_SECRET: "revoked-secret-value",
			});

		it("passes the provider check when Daraja issues a token", async () => {
			darajaEnv();
			await billing(`{}`);
			const requests: { url: string; authorization: string | null }[] = [];

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						fetch: async (input, init) => {
							requests.push({
								url: String(input),
								authorization: new Headers(init?.headers).get("authorization"),
							});
							return Response.json({ access_token: "tok", expires_in: "3599" });
						},
					},
				}),
				"providers",
			);

			expect(check.status).toBe("pass");
			expect(requests).toEqual([
				{
					url: "https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
					authorization: `Basic ${Buffer.from("key:revoked-secret-value").toString("base64")}`,
				},
			]);
		});

		it("fails the provider check when Daraja rejects the keys", async () => {
			darajaEnv();
			await billing(`{}`);

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: { fetch: async () => new Response("denied", { status: 400 }) },
				}),
				"providers",
			);

			expect(check.status).toBe("fail");
			expect(check.message).toContain("rejected");
			expect(`${check.message} ${check.fix}`).not.toContain(
				"revoked-secret-value",
			);
		});

		it("warns when the Daraja sandbox can't be reached", async () => {
			darajaEnv();
			await billing(`{}`);

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						fetch: async () => {
							throw new TypeError("fetch failed");
						},
					},
				}),
				"providers",
			);

			expect(check.status).toBe("warn");
			expect(check.message).toContain("sandbox.safaricom.co.ke");
		});

		it("uses the production host when NODE_ENV is production", async () => {
			darajaEnv();
			process.env.NODE_ENV = "production";
			await billing(`{}`);
			const urls: string[] = [];

			try {
				await runChecks({
					cwd: dir,
					deps: {
						fetch: async (input) => {
							urls.push(String(input));
							return Response.json({ access_token: "tok" });
						},
					},
				});
			} finally {
				process.env.NODE_ENV = "test";
			}

			expect(urls).toEqual([
				"https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
			]);
		});

		it("uses only the production host when NODE_ENV is unset", async () => {
			darajaEnv();
			delete process.env.NODE_ENV;
			await billing(`{}`);
			const urls: string[] = [];

			try {
				await runChecks({
					cwd: dir,
					deps: {
						fetch: async (input) => {
							urls.push(String(input));
							return new Response("denied", { status: 400 });
						},
					},
				});
			} finally {
				process.env.NODE_ENV = "test";
			}

			expect(urls).toEqual([
				"https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
			]);
		});

		it.each([
			["sandbox", "production", "https://sandbox.safaricom.co.ke"],
			["production", "staging", "https://api.safaricom.co.ke"],
		])(
			"uses the host DARAJA_ENVIRONMENT=%s selects over NODE_ENV=%s",
			async (darajaEnvironment, nodeEnv, host) => {
				darajaEnv();
				process.env.NODE_ENV = nodeEnv;
				process.env.DARAJA_ENVIRONMENT = darajaEnvironment;
				await billing(`{}`);
				const urls: string[] = [];

				try {
					await runChecks({
						cwd: dir,
						deps: {
							fetch: async (input) => {
								urls.push(String(input));
								return Response.json({ access_token: "tok" });
							},
						},
					});
				} finally {
					process.env.NODE_ENV = "test";
					delete process.env.DARAJA_ENVIRONMENT;
				}

				expect(urls).toEqual([
					`${host}/oauth/v1/generate?grant_type=client_credentials`,
				]);
			},
		);

		it("makes no network call for a missing provider key", async () => {
			process.env.DARAJA_CONSUMER_KEY = "key";
			await billing(`{}`);
			let called = false;

			const check = byId(
				await runChecks({
					cwd: dir,
					deps: {
						fetch: async () => {
							called = true;
							return Response.json({});
						},
					},
				}),
				"providers",
			);

			expect(check.status).toBe("fail");
			expect(called).toBe(false);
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
		expect(stdout).toEqual([]);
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
});
