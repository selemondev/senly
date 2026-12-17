import { setTimeout as sleep } from "node:timers/promises";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { Product } from "@senly/shared";
import { createPool } from "mysql2/promise";
import type { Pool as MySqlPoolHandle, RowDataPacket } from "mysql2/promise";
import { Pool as PgPool } from "pg";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { runWithTransaction } from "@/core/context/transaction";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { getAdapterOperations } from "@/core/db/hooks";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import { productCreateRequestSchema } from "@/core/schemas";
import type { InternalAdapter } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type { MySQLHarness } from "@/test-support/mysql-harness";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";

type DialectName = "pg" | "mysql";

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
}

interface Adversary {
	lock(rows: string[]): Promise<void>;
	request(id: string): Promise<void>;
	finish(): Promise<void>;
}

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const DEADLOCK_CODES = ["ER_LOCK_DEADLOCK", "40P01"];

interface CodedError {
	code?: unknown;
	cause?: unknown;
}

// STRUCTURAL: walks arbitrary pg, mysql2, or Drizzle error cause chains for SQL error codes.
const codesOf = (error: unknown): string[] => {
	const codes: string[] = [];
	let current: unknown = error;
	for (let depth = 0; depth < 10 && current instanceof Object; depth++) {
		// SAFETY: current was narrowed by instanceof Object; CodedError fields are all optional.
		const node = current as CodedError;
		if (Object.prototype.toString.call(node.code) === "[object String]") {
			// SAFETY: Object.prototype.toString verified node.code is a string.
			codes.push(node.code as string);
		}
		current = node.cause;
	}
	return codes;
};

const captureFailure = async <T>(
	operation: () => Promise<T>,
): Promise<{ value: T; error: null } | { value: null; error: unknown }> => {
	try {
		return { value: await operation(), error: null };
	} catch (error) {
		return { value: null, error };
	}
};

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"PostgreSQL and MySQL end deadlocks and lock waits cleanly",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		let shortWaitPool: MySqlPoolHandle;
		let shortWait: Backend;
		let pgShortWaitPool: PgPool;
		let pgShortWait: Backend;
		let backends: Record<DialectName, Backend>;

		beforeAll(async () => {
			[pg, mysql] = await Promise.all([
				createTestDatabase(),
				createMySQLHarness(),
			]);
			await mysql.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await mysql.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			const bind = async (pool: MySqlPoolHandle): Promise<Backend> => {
				const runtime = await createMySqlRuntime(pool, {
					portableSchema: senlySchema,
				});
				// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
				const adapter = drizzleAdapter(runtime)(
					options,
				) as DBAdapter<SenlyOptions>;
				return { adapter, internal: createInternalAdapter(adapter) };
			};
			backends = {
				pg: { adapter: pg.adapter, internal: pg.internalAdapter },
				mysql: await bind(mysql.pool),
			};
			const { host, port, user, password, database } = mysql.connection.config;
			shortWaitPool = createPool({
				host,
				port,
				user,
				password,
				database,
				connectionLimit: 5,
			});
			shortWaitPool.pool.on("connection", (connection) => {
				connection.query("set session innodb_lock_wait_timeout = 1");
			});
			shortWait = await bind(shortWaitPool);
			pgShortWaitPool = new PgPool({
				connectionString: pg.connectionString,
				max: 5,
				options: "-c lock_timeout=1000",
			});
			// SAFETY: drizzleAdapter's factory returns the DBAdapter its options describe.
			const pgAdapter = drizzleAdapter(
				await createPostgresRuntime(pgShortWaitPool, {
					portableSchema: senlySchema,
				}),
			)(options) as DBAdapter<SenlyOptions>;
			pgShortWait = {
				adapter: pgAdapter,
				internal: createInternalAdapter(pgAdapter),
			};
		}, 600_000);

		afterAll(async () => {
			await Promise.allSettled([
				shortWaitPool?.end(),
				pgShortWaitPool?.end(),
				pg?.teardown(),
				mysql?.teardown(),
			]);
		}, 60_000);

		let seq = 0;

		const seedCustomers = async (internal: InternalAdapter, count: number) => {
			const created = [];
			for (let index = 0; index < count; index++) {
				seq += 1;
				created.push(
					await internal.createCustomer({
						email: `deadlock-${seq}-${uuidv7()}@example.com`,
						first_name: "Njeri",
						last_name: "original",
					}),
				);
			}
			return created.map((customer) => stripPrefix(customer.id));
		};

		const blockedWaiters = async (dialect: DialectName): Promise<number> => {
			if (dialect === "pg") {
				const { rows } = await pg.pool.query<{ n: number }>(
					"select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
				);
				return rows[0]?.n ?? 0;
			}
			const [rows] = await mysql.pool.query<
				Array<RowDataPacket & { n: number | string }>
			>(
				"select count(*) as n from performance_schema.data_lock_waits w join performance_schema.data_locks l on l.engine_lock_id = w.requesting_engine_lock_id where l.object_schema = database()",
			);
			return Number(rows[0]?.n ?? 0);
		};

		const waitUntilBlocked = async (
			dialect: DialectName,
			finished: () => string | null,
		) => {
			for (let poll = 0; poll < 400; poll += 1) {
				if ((await blockedWaiters(dialect)) > 0) return;
				const early = finished();
				if (early !== null) {
					throw new Error(`the update finished without waiting: ${early}`);
				}
				await sleep(25);
			}
			throw new Error("the transaction never waited on the row lock");
		};

		const adversary = async (dialect: DialectName): Promise<Adversary> => {
			let pending: Promise<unknown> = Promise.resolve();
			if (dialect === "pg") {
				const client = await pg.pool.connect();
				await client.query("begin");
				await client.query("set local deadlock_timeout = '30s'");
				return {
					lock: async (rows) => {
						await client.query(
							"update customers set last_name = 'adversary' where id = any($1::uuid[])",
							[rows],
						);
					},
					request: async (id) => {
						pending = client
							.query(
								"update customers set last_name = 'adversary' where id = $1",
								[id],
							)
							.catch(() => undefined);
					},
					finish: async () => {
						await pending;
						await client.query("rollback").catch(() => undefined);
						client.release();
					},
				};
			}
			const connection = await mysql.pool.getConnection();
			await connection.query(
				"set session transaction isolation level read committed",
			);
			await connection.query("start transaction");
			return {
				lock: async (rows) => {
					await connection.query(
						"update customers set last_name = 'adversary' where id in (?)",
						[rows],
					);
				},
				request: async (id) => {
					pending = connection
						.query(
							"update customers set last_name = 'adversary' where id = ?",
							[id],
						)
						.catch(() => undefined);
				},
				finish: async () => {
					await pending;
					await connection.query("rollback").catch(() => undefined);
					connection.release();
				},
			};
		};

		const readState = async (
			{ adapter }: Backend,
			a: string,
			b: string,
			tag: string,
		) => {
			const customerA = await adapter.findOne({
				model: "customers",
				where: [{ field: "id", value: a }],
			});
			const customerB = await adapter.findOne({
				model: "customers",
				where: [{ field: "id", value: b }],
			});
			return {
				aFirstName: customerA?.first_name,
				bLastName: customerB?.last_name,
				markers: await adapter.count({
					model: "products",
					where: [{ field: "name", value: `half-written-${tag}` }],
				}),
			};
		};

		const runWithForcedDeadlocks = async (
			dialect: DialectName,
			forced: number,
		) => {
			const backend = backends[dialect];
			const { adapter, internal } = backend;
			const [a, b, ...heavy] = await seedCustomers(internal, 14);
			if (!a || !b) throw new Error("customers were not seeded");
			const tag = uuidv7();
			const ops = getAdapterOperations(adapter);
			let attempts = 0;
			interface AdversarySlot {
				current: Adversary | null;
			}
			const previous: AdversarySlot = { current: null };

			const outcome = await captureFailure(() =>
				runWithTransaction(adapter, async () => {
					attempts += 1;
					await previous.current?.finish();
					previous.current = null;
					await internal.createProduct(
						productCreateRequestSchema.parse({
							name: `half-written-${tag}`,
							type: Product.SERVICE,
						}),
					);
					await ops.update("customers", [{ field: "id", value: a }], {
						first_name: `attempt-${attempts}`,
					});
					if (attempts <= forced) {
						const other = await adversary(dialect);
						await other.lock([b, ...heavy]);
						await other.request(a);
						previous.current = other;
						await waitUntilBlocked(dialect, () => null);
						await ops.update("customers", [{ field: "id", value: b }], {
							last_name: `attempt-${attempts}`,
						});
					} else {
						await ops.update("customers", [{ field: "id", value: b }], {
							last_name: `attempt-${attempts}`,
						});
					}
					return "committed" as const;
				}),
			);
			await previous.current?.finish();
			return {
				...outcome,
				attempts,
				state: await readState(backend, a, b, tag),
				tag,
			};
		};

		it.each(["pg", "mysql"] as const)(
			"%s: three forced deadlocks in a row end in success with every write stored once",
			async (dialect) => {
				const run = await runWithForcedDeadlocks(dialect, 3);

				expect(run.error).toBeNull();
				expect(run.value).toBe("committed");
				expect(run.attempts).toBe(4);
				expect(run.state).toEqual({
					aFirstName: "attempt-4",
					bLastName: "attempt-4",
					markers: 1,
				});
			},
			120_000,
		);

		it.each(["pg", "mysql"] as const)(
			"%s: nine forced deadlocks in a row end in a deadlock error with nothing half written",
			async (dialect) => {
				const run = await runWithForcedDeadlocks(dialect, 9);

				expect(run.value).toBeNull();
				expect(
					codesOf(run.error).filter((code) => DEADLOCK_CODES.includes(code)),
					`attempts ${run.attempts}: ${String(run.error)}`,
				).not.toEqual([]);
				expect(run.attempts).toBeGreaterThan(3);
				expect(run.state).toEqual({
					aFirstName: "Njeri",
					bLastName: "original",
					markers: 0,
				});
			},
			180_000,
		);

		it.each(["pg", "mysql"] as const)(
			"%s: an exhausted deadlock reaches the API client as a retryable status, not a 500",
			async (dialect) => {
				const run = await runWithForcedDeadlocks(dialect, 9);

				const response = errorResponse(run.error, "deadlock-parity");

				expect(response.status).not.toBe(500);
				expect(response.status).toBe(503);
				expect(response.body.error.code).toBe("DATABASE_LOCK_CONFLICT");
				expect(response.body.error.agent?.retry).toBe("after_wait");
				expect(response.headers?.["Retry-After"]).toBe("5");
			},
			180_000,
		);

		it("mysql: a lock wait timeout rolls the whole transaction back, is not retried, and ends in a lock wait error with nothing half written", async () => {
			const { adapter, internal } = shortWait;
			const [a] = await seedCustomers(internal, 1);
			if (!a) throw new Error("customer was not seeded");
			const tag = uuidv7();
			const ops = getAdapterOperations(adapter);
			const holder = await mysql.pool.getConnection();
			let attempts = 0;
			try {
				await holder.query("start transaction");
				await holder.query(
					"update customers set last_name = 'holder' where id = ?",
					[a],
				);

				const { error } = await captureFailure(() =>
					runWithTransaction(adapter, async () => {
						attempts += 1;
						await internal.createProduct(
							productCreateRequestSchema.parse({
								name: `half-written-${tag}`,
								type: Product.SERVICE,
							}),
						);
						await ops.update("customers", [{ field: "id", value: a }], {
							first_name: "waited",
						});
					}),
				);

				expect(error).not.toBeNull();
				expect(codesOf(error)).toContain("ER_LOCK_WAIT_TIMEOUT");
				expect(attempts).toBe(1);
			} finally {
				await holder.query("rollback").catch(() => undefined);
				holder.release();
			}
			const customer = await adapter.findOne({
				model: "customers",
				where: [{ field: "id", value: a }],
			});
			expect(customer?.first_name).toBe("Njeri");
			expect(
				await adapter.count({
					model: "products",
					where: [{ field: "name", value: `half-written-${tag}` }],
				}),
			).toBe(0);
		}, 60_000);

		it("mysql: a lock wait timeout reaches the API client as a retryable status (409, 429 or 503), not a 500", async () => {
			const { adapter, internal } = shortWait;
			const [a] = await seedCustomers(internal, 1);
			if (!a) throw new Error("customer was not seeded");
			const ops = getAdapterOperations(adapter);
			const holder = await mysql.pool.getConnection();
			try {
				await holder.query("start transaction");
				await holder.query(
					"update customers set last_name = 'holder' where id = ?",
					[a],
				);

				const { error } = await captureFailure(() =>
					runWithTransaction(adapter, async () => {
						await ops.update("customers", [{ field: "id", value: a }], {
							first_name: "waited",
						});
					}),
				);

				const response = errorResponse(error, "lock-wait-parity");
				expect([409, 429, 503]).toContain(response.status);
				expect(response.status).toBe(503);
				expect(response.body.error.code).toBe("DATABASE_LOCK_CONFLICT");
				expect(response.body.error.agent?.retry).toBe("after_wait");
			} finally {
				await holder.query("rollback").catch(() => undefined);
				holder.release();
			}
		}, 60_000);
		it("pg: a lock timeout (55P03) rolls the whole transaction back, is not retried, and answers 503 DATABASE_LOCK_CONFLICT", async () => {
			const { adapter, internal } = pgShortWait;
			const [a] = await seedCustomers(internal, 1);
			if (!a) throw new Error("customer was not seeded");
			const tag = uuidv7();
			const ops = getAdapterOperations(adapter);
			const holder = await pg.pool.connect();
			let attempts = 0;
			try {
				await holder.query("begin");
				await holder.query(
					"update customers set last_name = 'holder' where id = $1",
					[a],
				);

				const { error } = await captureFailure(() =>
					runWithTransaction(adapter, async () => {
						attempts += 1;
						await internal.createProduct(
							productCreateRequestSchema.parse({
								name: `half-written-${tag}`,
								type: Product.SERVICE,
							}),
						);
						await ops.update("customers", [{ field: "id", value: a }], {
							first_name: "waited",
						});
					}),
				);

				expect(codesOf(error)).toContain("55P03");
				expect(attempts).toBe(1);
				const response = errorResponse(error, "pg-lock-timeout");
				expect(response.status).toBe(503);
				expect(response.body.error.code).toBe("DATABASE_LOCK_CONFLICT");
				expect(response.headers?.["Retry-After"]).toBe("5");
			} finally {
				await holder.query("rollback").catch(() => undefined);
				holder.release();
			}
			const customer = await adapter.findOne({
				model: "customers",
				where: [{ field: "id", value: a }],
			});
			expect(customer?.first_name).toBe("Njeri");
			expect(
				await adapter.count({
					model: "products",
					where: [{ field: "name", value: `half-written-${tag}` }],
				}),
			).toBe(0);
		}, 60_000);
	},
);
