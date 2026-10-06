import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { QueryFn } from "@senly/schema/engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../../src/commands/database";
import { type Check, type CheckId, runChecks } from "../../src/commands/doctor";
import { CliError } from "../../src/core/errors";
import { main, runCli } from "../../src/main";

class ExitCalled extends Error {
	constructor(readonly code: number) {
		super(`process.exit(${code})`);
	}
}

const ENV_KEYS = [
	"SENLY_WEBHOOK_SECRET",
	"SENLY_URL",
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

/** A billing file exporting a plain object shaped like a Senly instance, with no tables. */
const billing = (options: string): Promise<void> =>
	put(
		"src/billing.ts",
		`export const billing = { $schema: {}, options: ${options} };\n`,
	);

// The fixture lives outside the repo, so it imports the schema builder by absolute path.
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

const serve = async (status: number): Promise<string> => {
	const server = createServer((_req, res) => {
		res.statusCode = status;
		res.end("ok");
	});
	servers.push(server);
	await once(server.listen(0, "127.0.0.1"), "listening");
	// SAFETY: listen(port, host) binds TCP, so address() is an AddressInfo.
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

/** A port nothing listens on: bind one, then close it. */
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

/** An empty PostgreSQL database: the catalog queries the real introspection runs all come back empty. */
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
	"database",
	"schema",
	"providers",
	"tunnel",
	"route",
];

describe("doctor", () => {
	it("fails with a fix line when the webhook secret is missing", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run();

		expect(code).toBe(1);
		const text = stripVTControlCharacters(stdout.join("") + stderr.join(""));
		expect(text).toContain("Webhook secret: SENLY_WEBHOOK_SECRET isn't set");
		expect(text).toContain("fix: add SENLY_WEBHOOK_SECRET to .env");
	});

	it("prints a stable JSON shape", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const code = await run("--json");

		expect(code).toBe(1);
		// The mocked process.exit throws and runCli renders that as a second document; a real exit stops first.
		const doc = JSON.parse(stdout[0] ?? "");
		expect(doc.ok).toBe(true);
		const checks: Check[] = doc.data.checks;
		expect(checks.map((check) => check.id)).toEqual(IDS);
		for (const check of checks) {
			expect(["pass", "warn", "fail"]).toContain(check.status);
			expect(check.message).toEqual(expect.any(String));
			expect(Object.keys(check).sort()).toEqual(
				check.status === "pass"
					? ["id", "message", "status"]
					: ["fix", "id", "message", "status"],
			);
		}
		expect(byId(checks, "secret")).toMatchObject({ status: "fail" });
	});

	it("treats a dev server that isn't running as a warning", async () => {
		await billing(`{ baseURL: "${await closedPort()}" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "route")).toMatchObject({ status: "warn" });
		expect(byId(checks, "route").fix).toContain("dev server");
	});

	it("passes the route when the Senly router answers, fails it on a 404", async () => {
		await billing(`{ baseURL: "${await serve(200)}" }`);
		expect(byId(await runChecks({ cwd: dir }), "route").status).toBe("pass");

		await billing(`{ baseURL: "${await serve(404)}" }`);
		expect(byId(await runChecks({ cwd: dir }), "route").status).toBe("fail");
	});

	it("passes every check on a healthy project", async () => {
		Object.assign(process.env, PROVIDER_ENV, {
			SENLY_WEBHOOK_SECRET: "s".repeat(64),
		});
		await billing(`{ baseURL: "${await serve(200)}", database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: { openDatabase: async () => emptyPostgres() },
		});

		expect(checks.map((check) => [check.id, check.status])).toEqual(
			IDS.map((id) => [id, "pass"]),
		);
	});

	it("fails when both the env secret and options.secret are set", async () => {
		process.env.SENLY_WEBHOOK_SECRET = "a";
		await billing(`{ secret: "b" }`);

		const checks = await runChecks({ cwd: dir });

		expect(byId(checks, "secret")).toMatchObject({ status: "fail" });
	});

	it("accepts options.secret without the env variable", async () => {
		await billing(`{ secret: "b" }`);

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

	it("reports an unsupported database adapter with its own fix", async () => {
		await billing(`{ database: {} }`);

		const checks = await runChecks({
			cwd: dir,
			deps: {
				openDatabase: async () => {
					throw new CliError({
						code: "DATABASE_UNSUPPORTED",
						message: "Unsupported database",
						why: "Unknown adapter.",
						fix: "pass a pg Pool",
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

	it("checks the tunnel env only when the plugin is enabled", async () => {
		await billing(`{}`);
		expect(byId(await runChecks({ cwd: dir }), "tunnel").status).toBe("pass");

		await billing(`{ plugins: [{ id: "tunnel" }] }`);
		const check = byId(await runChecks({ cwd: dir }), "tunnel");
		expect(check.status).toBe("fail");
		expect(check.message).toContain("SENLY_TUNNEL_CLOUDFLARE_TOKEN");
	});
});
