import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { generateSQL, generateTriggers } from "@senly/schema/engine";
import { UsageAggregation } from "@senly/shared";
import type { RowDataPacket } from "mysql2/promise";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runWithTransaction } from "@/core/context";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import { createMySqlRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import {
	acquireIdempotencyRecord,
	hashIdempotencyRequest,
} from "@/core/idempotency";
import { meterCreateSchema } from "@/core/schemas";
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

const options = partialFake<SenlyOptions>({ version: "2026-11-26" });
const TIED_ROWS = 5_000;
const PAGE_SIZE = 100;
const CONCURRENCY = 6;

type Page = { data: Array<{ id: string }>; has_more: boolean };
type Lister = (
	limit: number,
	startingAfter?: string,
	endingBefore?: string,
) => Promise<Page>;

const rowId = (publicId: string) => publicId.replace(/^[a-z]+_/, "");

describe.skipIf((pgUnavailableReason() ?? mysqlUnavailableReason()) !== null)(
	"PostgreSQL and MySQL page, conflict and search the same way",
	() => {
		let pg: TestDatabase;
		let mysql: MySQLHarness;
		// SAFETY: populated for both dialects in beforeAll before any test runs.
		const backends = {} as Record<DialectName, Backend>;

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
			const runtime = await createMySqlRuntime(mysql.pool, {
				portableSchema: senlySchema,
			});
			// SAFETY: drizzleAdapter initialized with SenlyOptions returns DBAdapter<SenlyOptions>.
			const mysqlAdapter = drizzleAdapter(runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			backends.pg = { adapter: pg.adapter, internal: pg.internalAdapter };
			backends.mysql = {
				adapter: mysqlAdapter,
				internal: createInternalAdapter(mysqlAdapter),
			};
		}, 600_000);

		afterAll(async () => {
			await Promise.allSettled([pg?.teardown(), mysql?.teardown()]);
		}, 60_000);

		const tiedAt = new Date("2030-01-01T00:00:00.000Z");

		const seedTiedEvents = async (dialect: DialectName) => {
			if (dialect === "pg") {
				await pg.pool.query(
					`insert into events
					   (id, type, data, api_version, idempotency_key, delivery_count, created_at)
					 select gen_random_uuid(), 'customer.created', '{}', '2026-11-26',
					        'tied-' || n, 0, $1
					 from generate_series(1, ${TIED_ROWS}) as n`,
					[tiedAt],
				);
				return;
			}
			for (let from = 0; from < TIED_ROWS; from += 500) {
				const rows = Array.from({ length: 500 }, (_, offset) => [
					randomUUID(),
					"customer.created",
					"{}",
					"2026-11-26",
					`tied-${from + offset}`,
					0,
					tiedAt,
				]);
				await mysql.pool.query(
					"insert into events (id, type, data, api_version, idempotency_key, delivery_count, created_at) values ?",
					[rows],
				);
			}
		};

		const walk = async (list: Lister) => {
			const forward: Page[] = [await list(PAGE_SIZE)];
			while (forward.at(-1)?.has_more) {
				forward.push(await list(PAGE_SIZE, forward.at(-1)?.data.at(-1)?.id));
			}
			const backward: Page[] = [];
			let cursor = forward.at(-1)?.data[0]?.id;
			while (cursor) {
				const page = await list(PAGE_SIZE, undefined, cursor);
				if (page.data.length === 0) break;
				backward.unshift(page);
				cursor = page.has_more ? page.data[0]?.id : undefined;
			}
			const lastForward = forward.at(-1);
			if (!lastForward) throw new Error("expected at least one forward page");
			return {
				forward: forward.map((page) => page.data.map((row) => rowId(row.id))),
				backward: [...backward, lastForward].map((page) =>
					page.data.map((row) => rowId(row.id)),
				),
			};
		};

		it.each(["pg", "mysql"] as const)(
			`%s: paging forward and back through ${TIED_ROWS} events with one creation time returns each row exactly once`,
			async (dialect) => {
				await seedTiedEvents(dialect);
				const { internal } = backends[dialect];
				const stored = (
					dialect === "pg"
						? (
								await pg.pool.query<{ id: string }>(
									"select id from events order by created_at desc, id desc",
								)
							).rows
						: (
								await mysql.pool.query<(RowDataPacket & { id: string })[]>(
									"select id from events order by created_at desc, id desc",
								)
							)[0]
				).map((row) => row.id);

				const { forward, backward } = await walk((limit, after, before) =>
					internal.listEvents(limit, after, before),
				);

				expect(stored).toHaveLength(TIED_ROWS);
				expect(forward.flat()).toHaveLength(TIED_ROWS);
				expect(new Set(forward.flat()).size).toBe(TIED_ROWS);
				expect(forward.flat()).toEqual(stored);
				expect(backward).toEqual(forward);
			},
			300_000,
		);

		let seq = 0;
		const seedCustomer = (internal: InternalAdapter) => {
			seq += 1;
			return internal.createCustomer({
				email: `conflict-${seq}-${uuidv7()}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: `ext-${uuidv7()}`,
			});
		};

		const meterFor = (internal: InternalAdapter) => {
			seq += 1;
			return internal.createMeter(
				meterCreateSchema.parse({
					name: `API calls ${seq}`,
					slug: `api_calls_${seq}_${Date.now()}`,
					event_name: `api.call.${seq}.${Date.now()}`,
					aggregation: UsageAggregation.COUNT,
					active: true,
				}),
			);
		};

		const rejections = (results: PromiseSettledResult<unknown>[]) =>
			results.flatMap((result) =>
				result.status === "rejected"
					? [
							String(
								result.reason instanceof Error
									? result.reason.message
									: result.reason,
							).slice(0, 160),
						]
					: [],
			);

		it.each(["pg", "mysql"] as const)(
			"%s: a duplicate idempotency key claimed by several transactions at once lets every transaction commit",
			async (dialect) => {
				const { adapter, internal } = backends[dialect];
				const scope = `refund.create:${uuidv7()}`;

				const results = await Promise.allSettled(
					Array.from({ length: CONCURRENCY }, () =>
						runWithTransaction(adapter, async () => {
							await acquireIdempotencyRecord(
								{ internalAdapter: internal },
								{
									scope,
									key: "same-key",
									requestHash: hashIdempotencyRequest({ amount: 100 }),
								},
							);
							await internal.findIdempotencyRecord("probe", "probe");
							return 0;
						}),
					),
				);

				expect(rejections(results)).toEqual([]);
				expect(
					await adapter.count({
						model: "idempotency_records",
						where: [{ field: "scope", value: scope }],
					}),
				).toBe(1);
			},
			60_000,
		);

		it.each(["pg", "mysql"] as const)(
			"%s: a duplicate idempotency key inside one transaction leaves the rest of that transaction able to commit",
			async (dialect) => {
				const { adapter, internal } = backends[dialect];
				const scope = `refund.create:${uuidv7()}`;
				const email = `after-duplicate-${uuidv7()}@example.com`;
				const claim = () =>
					acquireIdempotencyRecord(
						{ internalAdapter: internal },
						{
							scope,
							key: "same-key",
							requestHash: hashIdempotencyRequest({ amount: 100 }),
						},
					);

				const kinds = await runWithTransaction(adapter, async () => {
					const first = await claim();
					const second = await claim();
					await internal.createCustomer({ email, first_name: "Achieng" });
					return [first.kind, second.kind];
				});

				expect(kinds[0]).toBe("acquired");
				expect(kinds[1]).not.toBe("acquired");
				expect(
					await adapter.count({
						model: "idempotency_records",
						where: [{ field: "scope", value: scope }],
					}),
				).toBe(1);
				expect(
					await adapter.count({
						model: "customers",
						where: [{ field: "email", value: email }],
					}),
				).toBe(1);
			},
			60_000,
		);

		const blockedWaiters = async (dialect: DialectName): Promise<number> => {
			if (dialect === "pg") {
				const { rows } = await pg.pool.query<{ n: number }>(
					"select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
				);
				return rows[0]?.n ?? 0;
			}
			const [rows] = await mysql.pool.query<
				(RowDataPacket & { n: number | string })[]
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
					throw new Error(
						`the second transaction finished without waiting: ${early}`,
					);
				}
				await sleep(25);
			}
			throw new Error(
				"the second transaction never waited on the unique index",
			);
		};

		it.each(["pg", "mysql"] as const)(
			"%s: a usage event whose key another transaction inserts first, uncommitted, still commits and returns the stored event",
			async (dialect) => {
				const { adapter, internal } = backends[dialect];
				const customer = await seedCustomer(internal);
				const meter = await meterFor(internal);
				const firstId = randomUUID();
				const key = `usage-${uuidv7()}`;
				const insert = {
					pg: `insert into usage_events (id, external_customer_id, customer_id, name, properties, idempotency_key, timestamp)
					     values ($1, $2, $3, $4, '{}'::jsonb, $5, now())`,
					mysql: `insert into usage_events (id, external_customer_id, customer_id, name, properties, idempotency_key, timestamp)
					        values (?, ?, ?, ?, '{}', ?, now(6))`,
				}[dialect];
				const params = [
					firstId,
					customer.external_id,
					stripPrefix(customer.id),
					meter.event_name,
					key,
				];

				const race = async () =>
					runWithTransaction(adapter, async () => {
						const event = await internal.createUsageEvent({
							external_customer_id: customer.external_id ?? "",
							event_name: meter.event_name,
							properties: {},
							idempotency_key: key,
							timestamp: new Date(),
						});
						await internal.findIdempotencyRecord("probe", "probe");
						return event;
					});

				let replayed: { id: string };
				if (dialect === "pg") {
					const holder = await pg.pool.connect();
					try {
						await holder.query("begin");
						await holder.query(insert, params);
						const raced = race();
						let early: string | null = null;
						void (async () => {
							try {
								await raced;
								early = "resolved";
							} catch (error) {
								early = String(error);
							}
						})();
						await waitUntilBlocked(dialect, () => early);
						await holder.query("commit");
						replayed = await raced;
					} catch (error) {
						await holder.query("rollback").catch(() => undefined);
						throw error;
					} finally {
						holder.release();
					}
				} else {
					const holder = await mysql.pool.getConnection();
					try {
						await holder.query("start transaction");
						await holder.query(insert, params);
						const raced = race();
						let early: string | null = null;
						void (async () => {
							try {
								await raced;
								early = "resolved";
							} catch (error) {
								early = String(error);
							}
						})();
						await waitUntilBlocked(dialect, () => early);
						await holder.query("commit");
						replayed = await raced;
					} catch (error) {
						await holder.query("rollback").catch(() => undefined);
						throw error;
					} finally {
						holder.release();
					}
				}

				expect(stripPrefix(replayed.id)).toBe(firstId);
				expect(
					await adapter.count({
						model: "usage_events",
						where: [{ field: "idempotency_key", value: key }],
					}),
				).toBe(1);
			},
			60_000,
		);
	},
);
