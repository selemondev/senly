import type { DatabaseSync } from "node:sqlite";

import type { CliCommandProperties } from "@senly/telemetry/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import worker, { type Env } from "../src/index";
import { createFakeD1 } from "./support/fake-d1";

const READ_TOKEN = "read-token-0123456789abcdef";
const NOW = new Date("2026-10-29T12:00:00.000Z");

const base = {
	schemaVersion: 1,
	anonymousId: "6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b",
	projectId: "a".repeat(64),
	timestamp: "2026-10-29T11:59:58.000Z",
	environment: {
		os: "linux",
		arch: "x64",
		runtime: "bun",
		runtimeVersion: "1.4.3",
		ci: false,
		nodeEnv: "development",
	},
} as const;

function cliEvent(overrides: Partial<CliCommandProperties> = {}) {
	return {
		...base,
		sessionId: crypto.randomUUID(),
		event: "cli.command",
		packageName: "@senly/cli",
		senlyVersion: "0.4.0",
		properties: {
			command: "init",
			subcommand: null,
			flags: ["--yes"],
			framework: "next",
			database: "postgres",
			redis: "ioredis",
			packageManager: "bun",
			agents: [],
			outcome: "success",
			errorCode: null,
			durationMs: 1200,
			...overrides,
		},
	};
}

function bootEvent(anonymousId: string = base.anonymousId) {
	return {
		...base,
		sessionId: crypto.randomUUID(),
		anonymousId,
		projectId: "b".repeat(64),
		event: "core.boot",
		packageName: "@senly/core",
		senlyVersion: "0.4.0",
		environment: {
			...base.environment,
			runtime: "node",
			runtimeVersion: "24.1.0",
		},
		properties: {
			database: "postgres",
			databaseDriver: "pg",
			redis: "ioredis",
			apiVersion: "2026-10-01",
			providers: ["mpesa"],
			plugins: ["subscriptions", "custom"],
			features: {
				testClocks: true,
				email: "resend",
				storage: false,
				trustedOrigins: true,
				rateLimitDisabled: false,
				queueConnection: true,
			},
		},
	};
}

let sqlite: DatabaseSync;
let env: Env;
let limiterKeys: string[];
let limiterAllows: boolean;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
	const fake = createFakeD1();
	sqlite = fake.sqlite;
	limiterKeys = [];
	limiterAllows = true;
	env = {
		DB: fake.db,
		TELEMETRY_READ_TOKEN: READ_TOKEN,
		EVENTS_RATE_LIMITER: {
			limit: async ({ key }) => {
				limiterKeys.push(key);
				return { success: limiterAllows };
			},
		},
	};
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function post(body: string, headers: Record<string, string> = {}) {
	return worker.fetch(
		new Request("https://telemetry.senly.dev/v1/events", {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body,
		}),
		env,
	);
}

function rows() {
	// SAFETY: the migration defines `id` as INTEGER and `properties` as TEXT NOT NULL.
	return sqlite.prepare("SELECT * FROM events ORDER BY id").all() as {
		id: number;
		properties: string;
	}[];
}

describe("POST /v1/events", () => {
	it("stores every event of a valid batch and answers 202", async () => {
		const cli = cliEvent();
		const response = await post(JSON.stringify({ events: [cli, bootEvent()] }));

		expect(response.status).toBe(202);
		const stored = rows();
		expect(stored).toHaveLength(2);
		expect(stored[0]).toMatchObject({
			received_at: NOW.toISOString(),
			client_timestamp: base.timestamp,
			event: "cli.command",
			schema_version: 1,
			anonymous_id: base.anonymousId,
			project_id: base.projectId,
			session_id: cli.sessionId,
			package_name: "@senly/cli",
			senly_version: "0.4.0",
			os: "linux",
			arch: "x64",
			runtime: "bun",
			runtime_version: "1.4.3",
			ci: 0,
			node_env: "development",
		});
		expect(JSON.parse(stored[0]?.properties ?? "")).toEqual(
			cliEvent().properties,
		);
		expect(stored[1]).toMatchObject({
			event: "core.boot",
			package_name: "@senly/core",
		});
	});

	it("rejects a batch with an invalid event with 400, the field path and nothing stored", async () => {
		const response = await post(
			JSON.stringify({
				events: [cliEvent(), { ...cliEvent(), anonymousId: "not-a-uuid" }],
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "invalid_payload",
			issues: expect.arrayContaining([
				expect.objectContaining({ path: "events.1.anonymousId" }),
			]),
		});
		expect(rows()).toHaveLength(0);
	});

	it("rejects an empty batch with 400", async () => {
		const response = await post(JSON.stringify({ events: [] }));

		expect(response.status).toBe(400);
		expect(rows()).toHaveLength(0);
	});

	it("rejects a body that is not JSON with 400", async () => {
		const response = await post("{events:");

		expect(response.status).toBe(400);
		expect(rows()).toHaveLength(0);
	});

	it("rejects a request that is not declared as JSON with 415", async () => {
		const response = await post(JSON.stringify({ events: [cliEvent()] }), {
			"content-type": "text/plain",
		});

		expect(response.status).toBe(415);
		expect(rows()).toHaveLength(0);
	});

	it("rejects a body over 16 KiB with 413 even without a content-length header", async () => {
		const padded = JSON.stringify({
			events: [cliEvent({ command: "x".repeat(17 * 1024) })],
		});

		const response = await post(padded);

		expect(response.status).toBe(413);
		expect(rows()).toHaveLength(0);
	});

	it("rejects a declared content-length over 16 KiB with 413", async () => {
		const response = await post(JSON.stringify({ events: [cliEvent()] }), {
			"content-length": String(16 * 1024 + 1),
		});

		expect(response.status).toBe(413);
	});

	it("never stores or logs the client IP, user agent or request headers", async () => {
		const log = vi.spyOn(console, "log");
		const error = vi.spyOn(console, "error");
		const warn = vi.spyOn(console, "warn");

		const response = await post(JSON.stringify({ events: [cliEvent()] }), {
			"cf-connecting-ip": "203.0.113.77",
			"x-forwarded-for": "198.51.100.23",
			"x-real-ip": "192.0.2.41",
			"user-agent": "SecretAgent/9.9",
			"cf-ipcountry": "KE",
		});

		expect(response.status).toBe(202);
		const dump = JSON.stringify(sqlite.prepare("SELECT * FROM events").all());
		for (const needle of [
			"203.0.113.77",
			"198.51.100.23",
			"192.0.2.41",
			"SecretAgent",
			"KE",
		]) {
			expect(dump).not.toContain(needle);
		}
		const logged = JSON.stringify([
			log.mock.calls,
			error.mock.calls,
			warn.mock.calls,
		]);
		expect(logged).not.toContain("203.0.113.77");
		expect(logged).not.toContain("SecretAgent");
	});

	it("answers 503 with a JSON body and stores no row of a batch whose second write fails", async () => {
		sqlite.exec(`CREATE TRIGGER fail_boot BEFORE INSERT ON events
			WHEN NEW.event = 'core.boot'
			BEGIN SELECT RAISE(ABORT, 'database is unavailable'); END`);

		const response = await post(
			JSON.stringify({ events: [cliEvent(), bootEvent()] }),
		);

		expect(response.status).toBe(503);
		expect(response.headers.get("content-type")).toContain("application/json");
		expect(await response.json()).toEqual({ error: "storage_unavailable" });
		expect(rows()).toHaveLength(0);
	});

	it("accepts and stores a valid batch sent after a failed write", async () => {
		sqlite.exec(`CREATE TRIGGER fail_boot BEFORE INSERT ON events
			WHEN NEW.event = 'core.boot'
			BEGIN SELECT RAISE(ABORT, 'database is unavailable'); END`);
		const failed = await post(
			JSON.stringify({ events: [cliEvent(), bootEvent()] }),
		);
		expect(failed.status).toBe(503);
		sqlite.exec("DROP TRIGGER fail_boot");

		const response = await post(
			JSON.stringify({ events: [cliEvent(), bootEvent()] }),
		);

		expect(response.status).toBe(202);
		expect(rows()).toHaveLength(2);
		expect(
			sqlite.prepare("SELECT event FROM events ORDER BY id").all(),
		).toEqual([{ event: "cli.command" }, { event: "core.boot" }]);
	});

	it("answers 405 for other methods on the events route", async () => {
		const response = await worker.fetch(
			new Request("https://telemetry.senly.dev/v1/events"),
			env,
		);

		expect(response.status).toBe(405);
	});

	it("answers 429 and stores nothing once the client's IP is over its rate limit", async () => {
		limiterAllows = false;

		const response = await post(JSON.stringify({ events: [cliEvent()] }), {
			"cf-connecting-ip": "203.0.113.77",
		});

		expect(response.status).toBe(429);
		expect(limiterKeys).toEqual(["203.0.113.77"]);
		expect(rows()).toHaveLength(0);
	});

	it("stores a replayed event once", async () => {
		const cli = cliEvent();
		const batch = JSON.stringify({ events: [cli, cli, bootEvent()] });

		expect((await post(batch)).status).toBe(202);
		expect((await post(batch)).status).toBe(202);

		expect(
			rows().map((row) => JSON.parse(row.properties).command ?? "boot"),
		).toEqual(["init", "boot"]);
	});
});

function summary(query = "", authorization?: string) {
	return worker.fetch(
		new Request(`https://telemetry.senly.dev/v1/summary${query}`, {
			headers: authorization ? { authorization } : {},
		}),
		env,
	);
}

describe("GET /v1/summary", () => {
	it("answers 401 without a bearer token", async () => {
		expect((await summary()).status).toBe(401);
	});

	it("answers 401 with the wrong bearer token", async () => {
		expect((await summary("", `Bearer ${READ_TOKEN}x`)).status).toBe(401);
		expect((await summary("", "Bearer short")).status).toBe(401);
	});

	it("answers 401 when no read token is configured", async () => {
		env = { ...env, TELEMETRY_READ_TOKEN: undefined };

		expect((await summary("", "Bearer ")).status).toBe(401);
	});

	it("rejects days outside 1..365 with 400", async () => {
		const auth = `Bearer ${READ_TOKEN}`;

		expect((await summary("?days=0", auth)).status).toBe(400);
		expect((await summary("?days=366", auth)).status).toBe(400);
		expect((await summary("?days=abc", auth)).status).toBe(400);
	});

	it("counts events by event, command, package manager, database, framework, runtime, version, plugin and feature", async () => {
		await post(
			JSON.stringify({
				events: [
					cliEvent(),
					cliEvent({
						command: "migrate",
						packageManager: "pnpm",
						framework: null,
					}),
					bootEvent(),
					bootEvent("7a1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b"),
				],
			}),
		);
		sqlite
			.prepare(
				"UPDATE events SET received_at = ? WHERE event = 'core.boot' AND anonymous_id <> ?",
			)
			.run("2026-10-28T08:00:00.000Z", base.anonymousId);

		const response = await summary("?days=30", `Bearer ${READ_TOKEN}`);

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toMatchObject({ days: 30 });
		expect(body.events).toEqual([
			{ value: "cli.command", count: 2, installs: 1 },
			{ value: "core.boot", count: 2, installs: 2 },
		]);
		expect(body.commands).toEqual([
			{ value: "init", count: 1, installs: 1 },
			{ value: "migrate", count: 1, installs: 1 },
		]);
		expect(body.packageManagers).toEqual([
			{ value: "bun", count: 1, installs: 1 },
			{ value: "pnpm", count: 1, installs: 1 },
		]);
		expect(body.frameworks).toEqual([
			{ value: null, count: 1, installs: 1 },
			{ value: "next", count: 1, installs: 1 },
		]);
		expect(body.databases).toEqual([
			{ value: "postgres", count: 4, installs: 2 },
		]);
		expect(body.runtimes).toEqual([
			{ value: "bun", count: 2, installs: 1 },
			{ value: "node", count: 2, installs: 2 },
		]);
		expect(body.senlyVersions).toEqual([
			{ value: "@senly/cli@0.4.0", count: 2, installs: 1 },
			{ value: "@senly/core@0.4.0", count: 2, installs: 2 },
		]);
		expect(body.plugins).toEqual([
			{ value: "custom", count: 2, installs: 2 },
			{ value: "subscriptions", count: 2, installs: 2 },
		]);
		expect(body.features).toEqual({
			boots: 2,
			testClocks: 2,
			storage: 0,
			trustedOrigins: 2,
			rateLimitDisabled: 0,
			queueConnection: 2,
			email: [{ value: "resend", count: 2, installs: 2 }],
		});
		expect(body.daily).toEqual([
			{ day: "2026-10-28", events: 1, anonymousIds: 1, projectIds: 1 },
			{ day: "2026-10-29", events: 3, anonymousIds: 1, projectIds: 2 },
		]);
	});

	it("leaves out events older than the requested window", async () => {
		await post(
			JSON.stringify({
				events: [cliEvent(), cliEvent({ command: "migrate" })],
			}),
		);
		sqlite
			.prepare(
				"UPDATE events SET received_at = ? WHERE json_extract(properties, '$.command') = 'migrate'",
			)
			.run("2026-10-20T08:00:00.000Z");

		const response = await summary("?days=7", `Bearer ${READ_TOKEN}`);
		const body = await response.json();

		expect(body.commands).toEqual([{ value: "init", count: 1, installs: 1 }]);
	});
});

describe("GET /health", () => {
	it("answers 200", async () => {
		const response = await worker.fetch(
			new Request("https://telemetry.senly.dev/health"),
			env,
		);

		expect(response.status).toBe(200);
	});
});

describe("scheduled retention", () => {
	it("deletes events received more than 400 days ago and keeps the rest", async () => {
		await post(
			JSON.stringify({ events: [cliEvent(), cliEvent(), cliEvent()] }),
		);
		const update = sqlite.prepare(
			"UPDATE events SET received_at = ? WHERE id = ?",
		);
		update.run("2025-09-23T11:59:59.000Z", 1);
		update.run("2025-09-24T12:00:01.000Z", 2);

		await worker.scheduled({ scheduledTime: NOW.getTime() }, env);

		expect(rows().map((row) => row.id)).toEqual([2, 3]);
	});
});
