import { setDefaultTimeout } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import type { Pool as MySql2Pool } from "mysql2/promise";
import { Pool } from "pg";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

import {
	refuseUnservableSchema,
	SCHEMA_CHECK_INTERVAL_MS,
} from "@/core/context/schema-guard";
import { SENLY_SCHEMA_VERSION } from "@/core/db/schema";
import { createSenly } from "@/core/init";
import { describeProviders } from "@/core/providers/catalog";
import { closeRunningSenly } from "@/core/runtime/instance";
import type { SenlyOptions } from "@/core/types/init";
import type { Payment } from "@/core/types/payment";
import type {
	MigratedDatabase,
	MigratedEngine,
} from "@/test-support/migrated-database";
import {
	MIGRATED_ENGINES,
	schemaWithout,
	startMigratedDatabase,
} from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

import { runChecks } from "../../../cli/src/commands/doctor";
import {
	clearMigrating,
	readMigrationState,
	setMigrating,
} from "../../../cli/src/migrations/state";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();
const DATABASE_KEY = "__senlySchemaGuardDatabase";
const LOSSY_DATABASE_KEY = "__senlySchemaGuardLossyDatabase";
const BASE = "http://127.0.0.1:3000/api/billing";
const LATER_STEP = "2099-01-01-01-later-step";
const SERVED_STEP =
	SENLY_SCHEMA_VERSION ?? "2026-11-20-01-payment-attempts-backfill";

const BILLING = `const database = globalThis.${DATABASE_KEY};
export const billing = { $schema: database.schema, options: { database: database.pool } };
`;

const CREATE_MIGRATIONS: Record<"postgres" | "mysql", string> = {
	postgres:
		"create table if not exists senly_migrations (id varchar(64) primary key, applied_at timestamp(6) with time zone not null default now())",
	mysql:
		"create table if not exists senly_migrations (id varchar(64) not null primary key, applied_at datetime(6) not null default current_timestamp(6))",
};

const EVERY_ROUTE = [
	new Request(`${BASE}/customers`),
	new Request(`${BASE}/payment_intents`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ amount: 150_000, currency: "KES" }),
	}),
	new Request(`${BASE}/payment_intents/callback`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ Body: {} }),
	}),
	new Request(`${BASE}/no-such-route`),
];

const keepPoolOpen = (pool: MigratedDatabase["pool"]) => {
	if (pool instanceof Pool) {
		return {
			query: pool.query.bind(pool),
			connect: pool.connect.bind(pool),
			end: async () => {},
		};
	}
	// SAFETY: non-pg pools from startMigratedDatabase are mysql2/promise Pool instances.
	const mysqlPool = pool as MySql2Pool;
	return {
		query: mysqlPool.query.bind(mysqlPool),
		getConnection: mysqlPool.getConnection.bind(mysqlPool),
		end: async () => {},
	};
};

describe.skipIf(skip !== null).each(MIGRATED_ENGINES)(
	"the schema guard on %s",
	(engine: MigratedEngine) => {
		setDefaultTimeout(120_000);
		const dialect = engine.startsWith("postgres") ? "postgres" : "mysql";
		let db: MigratedDatabase;
		let redis: TestRedis;
		let client: Redis;
		let cwd: string;

		beforeAll(async () => {
			[db, redis] = await Promise.all([
				startMigratedDatabase(engine, schemaWithout([])),
				createTestRedis(),
			]);
			client = new Redis({
				host: redis.host,
				port: redis.port,
				lazyConnect: true,
			});
			await client.connect();
			await db.query(CREATE_MIGRATIONS[dialect]);
			await db.query(
				`insert into senly_migrations (id) values ('${SERVED_STEP}')`,
			);
			const kept = keepPoolOpen(db.pool);
			Object.assign(globalThis, {
				[DATABASE_KEY]: { schema: schemaWithout([]), pool: kept },
			});
			cwd = await mkdtemp(join(tmpdir(), "senly-schema-guard-"));
			await writeFile(join(cwd, "billing.ts"), BILLING);
			await writeFile(
				join(cwd, "lossy-billing.ts"),
				BILLING.replaceAll(DATABASE_KEY, LOSSY_DATABASE_KEY),
			);
		}, 300_000);

		afterAll(async () => {
			Reflect.deleteProperty(globalThis, DATABASE_KEY);
			client?.disconnect();
			await Promise.allSettled([db?.teardown(), redis?.teardown()]);
			if (cwd) await rm(cwd, { recursive: true, force: true });
		}, 60_000);

		beforeEach(() => {
			vi.stubEnv(
				"SENLY_SECRET",
				"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f3b5d8c6a9e2f1b0d4c7a3e6f9b8d2c1a",
			);
			vi.stubEnv("NODE_ENV", "test");
			vi.stubEnv("SENLY_STUDIO", undefined);
			vi.stubEnv("SENLY_INTAKE", undefined);
			for (const { variables } of describeProviders()) {
				for (const { name } of variables) vi.stubEnv(name, undefined);
			}
		});

		afterEach(async () => {
			vi.useRealTimers();
			await closeRunningSenly();
			vi.unstubAllEnvs();
			await clearMigrating(db.query).catch(() => undefined);
			await db.query(`delete from senly_migrations where id = '${LATER_STEP}'`);
		});

		const start = (
			database: MigratedDatabase["pool"] = db.pool,
		): Payment<SenlyOptions> => {
			// SAFETY: ioredis Redis satisfies ioRedisAdapter's IORedisClient contract at runtime.
			const redis = ioRedisAdapter({ client: client as never });
			const options: SenlyOptions = {
				version: "2026-11-26",
				appName: "schema-guard",
				baseURL: "http://127.0.0.1:3000",
				// SAFETY: createSenly accepts both pg.Pool and mysql2 Pool at runtime.
				database: database as never,
				redis,
				telemetry: { enabled: false },
			};
			return createSenly(options);
		};

		const customerCount = async () =>
			Number(
				(await db.query("select count(*) as n from customers")).rows[0]?.n,
			);

		const createCustomer = (
			senly: Payment<SenlyOptions>,
			email = "amina@example.com",
			first_name = "Amina",
		) =>
			senly.customers.create(
				// SAFETY: customerCreateSchema supplies defaults for omitted fields at runtime.
				{ email, first_name } as never,
			);

		const paymentWorkers = async (senly: Payment<SenlyOptions>) => {
			const queue = (await senly.$queues)?.payment;
			if (!queue) throw new Error("createSenly built no payment queue");
			return new Queue(queue.name, {
				connection: { host: redis.host, port: redis.port },
				prefix: queue.opts.prefix,
			});
		};

		it("refuses a changed minor-unit precision even at the expected schema version", async () => {
			await db.withConnection(async (query) => {
				const reader = {
					dialect: db.dialect,
					rows: async (sql: string) => (await query(sql)).rows,
				};
				await refuseUnservableSchema(reader);
				await query(
					"create temporary table currencies (code varchar(3), exponent integer, active boolean)",
				);
				try {
					await query("insert into currencies values ('KWD', 2, true)");
					await expect(refuseUnservableSchema(reader)).rejects.toThrow(
						/Unexpected currency definition for KWD/,
					);
				} finally {
					await query(
						dialect === "postgres"
							? "drop table pg_temp.currencies"
							: "drop temporary table currencies",
					);
				}
			});
		});

		it("holds a start while the migrating row is set, senly doctor reports the row, and the start finishes once the row clears", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await setMigrating(db.query, dialect, LATER_STEP);
			const since = (await readMigrationState(db.query, dialect)).migrating
				?.since;
			const senly = start();

			for (const request of EVERY_ROUTE) {
				const response = await senly.handler(request.clone());
				expect(response.status).toBe(503);
				expect(response.headers.get("retry-after")).toBe("30");
				expect((await response.json()).error.code).toBe("SCHEMA_MIGRATING");
			}
			const waiting = await senly.handler(new Request(`${BASE}/ready`));
			expect(waiting.status).toBe(503);
			expect(await waiting.json()).toEqual({
				status: "not_ready",
				reasons: ["migrating"],
			});
			const rowsBefore = await customerCount();
			const calledAt = performance.now();
			await expect(createCustomer(senly)).rejects.toMatchObject({
				errorCode: "SCHEMA_MIGRATING",
				statusCode: 503,
			});
			expect(performance.now() - calledAt).toBeLessThan(1_000);
			expect(await customerCount()).toBe(rowsBefore);

			const checks = await runChecks({
				cwd,
				config: "billing.ts",
				deps: {
					pingRedis: async () => {},
					fetch: async () => new Response(null, { status: 404 }),
				},
			});
			const migration = checks.find((check) => check.id === "migration");
			expect(migration?.status).toBe("fail");
			expect(migration?.message).toContain(
				`hasn't finished: the database has been migrating since ${since} to ${LATER_STEP}`,
			);

			await clearMigrating(db.query);
			await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
			await vi.waitFor(
				async () => {
					const probe = await senly.handler(new Request(`${BASE}/ready`));
					expect(probe.status).toBe(200);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const before = await customerCount();
			await createCustomer(senly);
			expect(await customerCount()).toBe(before + 1);
		});

		it.runIf(dialect === "postgres")(
			"answers 500 STARTUP_FAILED with no unhandled rejection when the database is unreachable at start",
			async () => {
				const unhandled: unknown[] = [];
				// STRUCTURAL: Node's unhandledRejection listener receives arbitrary rejection reasons.
				const record = (reason: unknown) => {
					unhandled.push(reason);
				};
				process.on("unhandledRejection", record);
				const unreachable = new Pool({
					connectionString: "postgres://postgres:senly@127.0.0.1:1/none",
					connectionTimeoutMillis: 1_000,
				});
				try {
					const senly = start(unreachable);
					const response = await senly.handler(
						new Request(`${BASE}/customers`),
					);
					expect(response.status).toBe(500);
					expect((await response.json()).error.code).toBe("STARTUP_FAILED");
					await new Promise((resolve) => setImmediate(resolve));
					expect(unhandled).toEqual([]);
				} finally {
					process.off("unhandledRejection", record);
					await unreachable.end();
				}
			},
		);

		it("refuses to start and fails the senly doctor decimals check when the pool reads decimals as numbers", async () => {
			const doctor = (config: string) =>
				runChecks({
					cwd,
					config,
					deps: {
						pingRedis: async () => {},
						fetch: async () => new Response(null, { status: 404 }),
					},
				});
			expect(
				(await doctor("billing.ts")).find((check) => check.id === "decimals"),
			).toMatchObject({
				status: "pass",
				message: "A 38-digit decimal reads back unchanged",
			});

			const lossy = db.openNumericDecimalPool();
			Object.assign(globalThis, {
				[LOSSY_DATABASE_KEY]: { schema: schemaWithout([]), pool: lossy.pool },
			});
			try {
				await expect(start(lossy.pool).$context).rejects.toMatchObject({
					name: "LossyDecimalError",
					readBack: "the number 1.2345678901234568e+37",
				});

				const decimals = (await doctor("lossy-billing.ts")).find(
					(check) => check.id === "decimals",
				);
				expect(decimals?.status).toBe("fail");
				expect(decimals?.message).toContain(
					"read the 38-digit value 12345678901234567890123456789012345678 back as the number 1.2345678901234568e+37",
				);
				expect(decimals?.fix).toContain("decimalNumbers");
			} finally {
				Reflect.deleteProperty(globalThis, LOSSY_DATABASE_KEY);
				await lossy.close();
			}
		});

		it("keeps holding through a failed version read, then starts once the row clears", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await setMigrating(db.query, dialect, LATER_STEP);
			const senly = start();
			const errors = vi.spyOn(senly.logger, "error");
			const held = await senly.handler(new Request(`${BASE}/ready`));
			expect(held.status).toBe(503);

			await db.query(
				"alter table senly_migration_state rename column migrating_since to since_unreadable",
			);
			await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
			await vi.waitFor(
				() =>
					expect(errors).toHaveBeenCalledWith(
						expect.any(Error),
						expect.objectContaining({ action: "schema.recheck_failed" }),
					),
				{ timeout: 10_000, interval: 100 },
			);
			await db.query(
				"alter table senly_migration_state rename column since_unreadable to migrating_since",
			);
			await clearMigrating(db.query);
			await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
			await vi.waitFor(
				async () => {
					const probe = await senly.handler(new Request(`${BASE}/ready`));
					expect(probe.status).toBe(200);
				},
				{ timeout: 30_000, interval: 100 },
			);
			const before = await customerCount();
			await createCustomer(senly, "baraka@example.com", "Baraka");
			expect(await customerCount()).toBe(before + 1);
		});

		it("closes within 1 s during a hold and starts no worker afterwards", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await setMigrating(db.query, dialect, LATER_STEP);
			const senly = start();
			const held = await senly.handler(new Request(`${BASE}/ready`));
			expect(held.status).toBe(503);

			const closingAt = performance.now();
			await senly.close();
			expect(performance.now() - closingAt).toBeLessThan(1_000);
			await expect(senly.$context).rejects.toThrow(
				"Senly was closed before its start finished.",
			);

			await clearMigrating(db.query);
			await vi.advanceTimersByTimeAsync(2 * SCHEMA_CHECK_INTERVAL_MS);
			const workers = new Queue("payment-process", {
				connection: { host: redis.host, port: redis.port },
				prefix: "senly",
			});
			try {
				expect(await workers.getWorkersCount()).toBe(0);
			} finally {
				await workers.close();
			}
		});

		it("refuses in-process calls in intake mode and writes no row", async () => {
			vi.stubEnv("SENLY_INTAKE", "1");
			const senly = start();
			await senly.$context;
			const before = await customerCount();

			await expect(createCustomer(senly)).rejects.toMatchObject({
				errorCode: "SERVICE_UNAVAILABLE",
				statusCode: 503,
			});
			expect(await customerCount()).toBe(before);
		});

		it("holds a start while the stored version differs from the build's, and starts once it matches", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await db.query(
				`insert into senly_migrations (id) values ('${LATER_STEP}')`,
			);
			const senly = start();

			const refused = await senly.handler(new Request(`${BASE}/ready`));
			expect(refused.status).toBe(503);
			expect(await refused.json()).toEqual({
				status: "not_ready",
				reasons: ["schema_version_mismatch"],
			});
			const route = await senly.handler(new Request(`${BASE}/customers`));
			expect(route.status).toBe(503);
			expect((await route.json()).error.code).toBe("SCHEMA_VERSION_MISMATCH");

			await db.query(`delete from senly_migrations where id = '${LATER_STEP}'`);
			await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
			await vi.waitFor(
				async () => {
					const probe = await senly.handler(new Request(`${BASE}/ready`));
					expect(probe.status).toBe(200);
				},
				{ timeout: 30_000, interval: 100 },
			);
		});

		it.runIf(SENLY_SCHEMA_VERSION === null)(
			"starts on a database with no recorded step",
			async () => {
				await db.query("delete from senly_migrations");
				try {
					const senly = start();
					await senly.$context;
					const ready = await senly.handler(new Request(`${BASE}/ready`));
					expect(ready.status).toBe(200);
					const before = await customerCount();
					await createCustomer(senly);
					expect(await customerCount()).toBe(before + 1);
				} finally {
					await db.query(
						`insert into senly_migrations (id) values ('${SERVED_STEP}')`,
					);
				}
			},
		);

		it("holds a start while payment_instance_state is missing, and starts once the table exists", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await db.query(
				"alter table payment_instance_state rename to payment_instance_state_held",
			);
			try {
				const senly = start();

				const refused = await senly.handler(new Request(`${BASE}/ready`));
				expect(refused.status).toBe(503);
				expect(await refused.json()).toEqual({
					status: "not_ready",
					reasons: ["schema_version_mismatch"],
				});
				const route = await senly.handler(new Request(`${BASE}/customers`));
				expect(route.status).toBe(503);
				expect((await route.json()).error.code).toBe("SCHEMA_VERSION_MISMATCH");

				await db.query(
					"alter table payment_instance_state_held rename to payment_instance_state",
				);
				await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
				await vi.waitFor(
					async () => {
						const probe = await senly.handler(new Request(`${BASE}/ready`));
						expect(probe.status).toBe(200);
					},
					{ timeout: 30_000, interval: 100 },
				);
				const before = await customerCount();
				await createCustomer(senly);
				expect(await customerCount()).toBe(before + 1);
			} finally {
				await db
					.query(
						"alter table payment_instance_state_held rename to payment_instance_state",
					)
					.catch(() => undefined);
			}
		});

		it("holds a start while a column the build needs is missing, names senly migrate, and starts once the column exists", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			await db.query(
				"alter table payment_receipts rename column raw to raw_held",
			);
			try {
				const senly = start();
				const warnings = vi.spyOn(senly.logger, "logWarning");

				const refused = await senly.handler(new Request(`${BASE}/ready`));
				expect(refused.status).toBe(503);
				expect(await refused.json()).toEqual({
					status: "not_ready",
					reasons: ["schema_version_mismatch"],
				});
				expect(warnings).toHaveBeenCalledWith(
					"The database is missing column payment_receipts.raw, which this build needs. Run senly migrate with this build; Senly finishes starting once the database has them.",
					expect.objectContaining({ action: "schema.start_refused" }),
				);

				await db.query(
					"alter table payment_receipts rename column raw_held to raw",
				);
				await vi.advanceTimersByTimeAsync(SCHEMA_CHECK_INTERVAL_MS);
				await vi.waitFor(
					async () => {
						const probe = await senly.handler(new Request(`${BASE}/ready`));
						expect(probe.status).toBe(200);
					},
					{ timeout: 30_000, interval: 100 },
				);
			} finally {
				await db
					.query("alter table payment_receipts rename column raw_held to raw")
					.catch(() => undefined);
			}
		});

		it("answers 503 on every route within two ticks after a later step id is recorded", async () => {
			vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
			const senly = start();
			await senly.$context;
			const workers = await paymentWorkers(senly);
			await vi.waitFor(
				async () => expect(await workers.getWorkersCount()).toBeGreaterThan(0),
				{ timeout: 10_000, interval: 100 },
			);
			const ready = await senly.handler(new Request(`${BASE}/ready`));
			expect(ready.status).toBe(200);
			expect(await ready.json()).toEqual({ status: "ready" });

			await db.query(
				`insert into senly_migrations (id) values ('${LATER_STEP}')`,
			);
			await vi.advanceTimersByTimeAsync(2 * SCHEMA_CHECK_INTERVAL_MS);
			await vi.waitFor(
				async () => {
					const probe = await senly.handler(new Request(`${BASE}/ready`));
					expect(probe.status).toBe(503);
				},
				{ timeout: 10_000, interval: 100 },
			);

			for (const request of EVERY_ROUTE) {
				const response = await senly.handler(request.clone());
				expect(response.status).toBe(503);
				expect(response.headers.get("retry-after")).toBe("30");
				expect((await response.json()).error.code).toBe(
					"SCHEMA_VERSION_MISMATCH",
				);
			}
			const notReady = await senly.handler(new Request(`${BASE}/ready`));
			expect(await notReady.json()).toEqual({
				status: "not_ready",
				reasons: ["schema_version_mismatch"],
			});

			const before = await customerCount();
			await expect(createCustomer(senly)).rejects.toMatchObject({
				errorCode: "SCHEMA_VERSION_MISMATCH",
				statusCode: 503,
			});
			expect(await customerCount()).toBe(before);
			await vi.waitFor(
				async () => expect(await workers.getWorkersCount()).toBe(0),
				{ timeout: 10_000, interval: 100 },
			);
			await workers.close();
		});
	},
);
