import { setTimeout as sleep } from "node:timers/promises";

import { UsageAggregation } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { runWithTransaction } from "@/core/context";
import { stripPrefix } from "@/core/db/utils";
import {
	acquireIdempotencyRecord,
	hashIdempotencyRequest,
} from "@/core/idempotency";
import { meterCreateSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const CONCURRENCY = 6;

describe.skipIf(skip !== null)(
	"a unique conflict inside an open transaction (real PostgreSQL)",
	() => {
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 180_000);

		afterAll(async () => {
			await kit?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		let seq = 0;
		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `conflict-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: `ext-${seq}`,
			});
		};
		const seedMeter = () =>
			kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `API calls ${seq}`,
					slug: `api_calls_${seq}`,
					event_name: `api.call.${seq}`,
					aggregation: UsageAggregation.COUNT,
					active: true,
				}),
			);

		const inConcurrentTransactions = async <T>(
			write: () => Promise<T>,
		): Promise<PromiseSettledResult<number>[]> =>
			Promise.allSettled(
				Array.from({ length: CONCURRENCY }, () =>
					runWithTransaction(kit.adapter, async () => {
						await write();
						await kit.internalAdapter.findIdempotencyRecord("probe", "probe");
						return 0;
					}),
				),
			);

		const rejections = (results: PromiseSettledResult<number>[]) =>
			results.flatMap((result) =>
				result.status === "rejected"
					? [
							(result.reason instanceof Error
								? result.reason.message
								: String(result.reason)
							).slice(0, 120),
						]
					: [],
			);

		test("an idempotency key claimed by several transactions at once", async () => {
			const results = await inConcurrentTransactions(() =>
				acquireIdempotencyRecord(
					{ internalAdapter: kit.internalAdapter },
					{
						scope: "refund.create:pi_conflict",
						key: "same-key",
						requestHash: hashIdempotencyRequest({ amount: 100 }),
					},
				),
			);

			expect(rejections(results)).toEqual([]);
			expect(await kit.adapter.count({ model: "idempotency_records" })).toBe(1);
		}, 60_000);

		test("one customer's OAuth link written by several transactions at once", async () => {
			const customer = await seedCustomer();
			const results = await inConcurrentTransactions(() =>
				kit.internalAdapter.upsertBenefitOauthLink({
					customer_id: customer.id,
					provider: "DISCORD",
					external_id: "discord-user-1",
				}),
			);

			expect(rejections(results)).toEqual([]);
			expect(await kit.adapter.count({ model: "benefit_oauth_links" })).toBe(1);
		}, 60_000);

		const waitUntilBlockedOnLock = async () => {
			for (let poll = 0; poll < 400; poll += 1) {
				const { rows } = await kit.pool.query<{ n: number }>(
					"select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
				);
				if ((rows[0]?.n ?? 0) > 0) return;
				// Polling pg_stat_activity costs up to 25 ms per check but is the only signal that the other session is blocked on the index.
				await sleep(25);
			}
			throw new Error(
				"the second transaction never waited on the unique index",
			);
		};

		const raceAgainstUncommittedRow = async <T>(
			insert: { sql: string; params: unknown[] },
			race: () => Promise<T>,
		): Promise<T> => {
			const holder = await kit.pool.connect();
			try {
				await holder.query("begin");
				await holder.query(insert.sql, insert.params);
				const raced = race();
				raced.catch(() => undefined);
				await waitUntilBlockedOnLock();
				await holder.query("commit");
				return await raced;
			} catch (error) {
				await holder.query("rollback").catch(() => undefined);
				throw error;
			} finally {
				holder.release();
			}
		};

		test("a usage event whose key another transaction inserts before it, uncommitted", async () => {
			const customer = await seedCustomer();
			const meter = await seedMeter();
			const { rows } = await kit.pool.query<{ id: string }>(
				"select gen_random_uuid()::text as id",
			);
			const firstId = rows[0]?.id ?? "";

			const replayed = await raceAgainstUncommittedRow(
				{
					sql: `insert into usage_events (id, external_customer_id, customer_id, name, properties, idempotency_key, timestamp)
					      values ($1, $2, $3, $4, '{}'::jsonb, 'usage-key', now())`,
					params: [
						firstId,
						customer.external_id,
						stripPrefix(customer.id),
						meter.event_name,
					],
				},
				() =>
					runWithTransaction(kit.adapter, async () => {
						const event = await kit.internalAdapter.createUsageEvent({
							external_customer_id: customer.external_id ?? "",
							event_name: meter.event_name,
							properties: {},
							idempotency_key: "usage-key",
							timestamp: new Date(),
						});
						await kit.internalAdapter.findIdempotencyRecord("probe", "probe");
						return event;
					}),
			);

			expect(stripPrefix(replayed.id)).toBe(firstId);
			expect(await kit.adapter.count({ model: "usage_events" })).toBe(1);
		}, 60_000);

		test("a customer's first meter credits whose balance row another transaction inserts first, uncommitted", async () => {
			const customer = await seedCustomer();
			const meter = await seedMeter();

			await raceAgainstUncommittedRow(
				{
					sql: `insert into customer_meter_credit_balances (id, customer_id, meter_id, available, updated_at)
					      values (gen_random_uuid(), $1, $2, 5, now())`,
					params: [stripPrefix(customer.id), stripPrefix(meter.id)],
				},
				() =>
					runWithTransaction(kit.adapter, async () => {
						await kit.internalAdapter.insertCustomerMeterCredit({
							customer_id: customer.id,
							meter_id: meter.id,
							amount: 10,
						});
						await kit.internalAdapter.findIdempotencyRecord("probe", "probe");
					}),
			);

			const [balance] = await kit.internalAdapter.findMeterCreditBalances(
				customer.id,
				[meter.id],
				new Date(),
			);
			const {
				rows: [row],
			} = await kit.pool.query<{ available: string }>(
				"select available from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
				[stripPrefix(customer.id), stripPrefix(meter.id)],
			);
			expect(balance?.available).toBe(10);
			expect(Number(row?.available)).toBe(15);
			expect(await kit.adapter.count({ model: "customer_meter_credits" })).toBe(
				1,
			);
		}, 60_000);
	},
);
