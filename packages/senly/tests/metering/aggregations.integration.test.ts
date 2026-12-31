import { randomUUID } from "node:crypto";

import { UsageAggregation } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit, HOUR_MS, type MeteringSeeds } from "./kit";

const skip = integrationUnavailableReason();

type Mode = "raw events" | "rollups";

describe.skipIf(skip !== null)(
	"meter aggregations and reported-usage aggregations (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let seeds: MeteringSeeds;

		beforeAll(async () => {
			kit = await createTestDatabase();
			seeds = createMeteringKit(kit);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const hourStart = (offsetHours: number) =>
			new Date(
				Math.floor(Date.now() / HOUR_MS) * HOUR_MS + offsetHours * HOUR_MS,
			);

		const usageWindow = () => ({
			start: hourStart(-72),
			end: hourStart(1),
		});

		const measured = async (meterId: string, customerId: string) => {
			const { start, end } = usageWindow();
			return (
				await kit.internalAdapter.getMeterUsage(
					meterId,
					stripPrefix(customerId),
					start,
					end,
				)
			).measured_usage;
		};

		const switchToRollups = (meterId: string) =>
			kit.internalAdapter.rebuildMeterUsageRollups(
				stripPrefix(meterId),
				undefined,
				true,
			);

		const measuredInBothModes = async (
			meterId: string,
			customerId: string,
		): Promise<Record<Mode, number>> => {
			const raw = await measured(meterId, customerId);
			await switchToRollups(meterId);
			return {
				"raw events": raw,
				rollups: await measured(meterId, customerId),
			};
		};

		test("a matching meter after 1,000 filtered meters receives the event and its cancellation", async () => {
			const customer = await seeds.seedCustomer();
			const meter = await seeds.seedMeter(UsageAggregation.SUM, "quantity");
			await kit.pool.query(
				`insert into meters (id, name, slug, event_name, aggregation, filter)
				 select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
				 'Filtered ' || n, 'filtered-' || n, $1, 'COUNT', '{"region":"other"}'
				 from generate_series(1, 1000) n`,
				[meter.event_name],
			);
			await switchToRollups(meter.id);
			const event = await seeds.recordEvent(
				customer.external_id!,
				meter.event_name,
				{ quantity: 17 },
				hourStart(-2),
			);
			expect(await measured(meter.id, customer.id)).toBe(17);
			await kit.internalAdapter.cancelUsageEvent(event.id);
			expect(await measured(meter.id, customer.id)).toBe(0);
		});

		const meterWith = async (
			aggregation: UsageAggregation,
			values: readonly unknown[],
			property = "value",
		) => {
			const meter = await seeds.seedMeter(aggregation, property);
			const customer = await seeds.seedCustomer();
			for (const [index, value] of values.entries()) {
				await seeds.recordEvent(
					customer.external_id!,
					meter.event_name,
					{ [property]: value },
					new Date(hourStart(-2).getTime() - index * 60_000),
				);
			}
			return { meter, customer };
		};

		test.each([
			{ values: [7, 3, 9], expected: 3 },
			{ values: [5], expected: 5 },
			{ values: [0, 4], expected: 0 },
			{ values: [], expected: 0 },
		])(
			"a MIN meter over $values reports $expected from raw events and from rollups",
			async ({ values, expected }) => {
				const { meter, customer } = await meterWith(
					UsageAggregation.MIN,
					values,
				);

				expect(await measuredInBothModes(meter.id, customer.id)).toEqual({
					"raw events": expected,
					rollups: expected,
				});
			},
			60_000,
		);

		test.each([
			{ values: [3, 4, 10], expected: 6 },
			{ values: [1, 2], expected: 2 },
			{ values: [2, 2, 3], expected: 2 },
			{ values: [0, 0, 1], expected: 0 },
			{ values: [], expected: 0 },
		])(
			"an AVG meter over $values reports $expected from raw events and from rollups",
			async ({ values, expected }) => {
				const { meter, customer } = await meterWith(
					UsageAggregation.AVG,
					values,
				);

				expect(await measuredInBothModes(meter.id, customer.id)).toEqual({
					"raw events": expected,
					rollups: expected,
				});
			},
			60_000,
		);

		test("an AVG meter whose bucket sums add up past 2^53 reports the exact rounded mean", async () => {
			const meter = await seeds.seedMeter(UsageAggregation.AVG, "value");
			const customer = await seeds.seedCustomer();
			const sums = [9_007_199_254_740_991n, 9_007_199_254_740_990n];
			for (const [index, sum] of sums.entries()) {
				await kit.pool.query(
					"insert into meter_usage_rollups (id, meter_id, customer_id, bucket_start, event_count, value_count, value_sum, min_value, max_value) values ($1, $2, $3, $4, 1, 1, $5, $5, $5)",
					[
						randomUUID(),
						stripPrefix(meter.id),
						stripPrefix(customer.id),
						hourStart(-10 - index),
						sum.toString(),
					],
				);
			}
			await kit.pool.query(
				"update meters set rollups_ready_at = now() where id = $1",
				[stripPrefix(meter.id)],
			);
			const total = sums.reduce((sum, value) => sum + value, 0n);
			const count = BigInt(sums.length);

			expect(await measured(meter.id, customer.id)).toBe(
				Number((2n * total + count) / (2n * count)),
			);
		}, 60_000);

		test("a UNIQUE_COUNT meter counts the string 42 and the integer 42 as one value and skips values of any other type", async () => {
			const { meter, customer } = await meterWith(
				UsageAggregation.UNIQUE_COUNT,
				["42", 42, "a", "a", "b", 7],
				"user",
			);
			const events = [1.5, true, null, { id: 1 }, [3]];
			for (const [index, value] of events.entries()) {
				await kit.pool.query(
					"insert into usage_events (id, external_customer_id, customer_id, name, properties, idempotency_key, timestamp) values ($1, $2, $3, $4, $5::jsonb, $6, $7)",
					[
						randomUUID(),
						customer.external_id,
						stripPrefix(customer.id),
						meter.event_name,
						JSON.stringify({ user: value }),
						`legacy-${index}`,
						hourStart(-5),
					],
				);
			}

			expect(await measuredInBothModes(meter.id, customer.id)).toEqual({
				"raw events": 4,
				rollups: 4,
			});
		}, 60_000);

		test.each([
			{ aggregation: UsageAggregation.MIN, quantities: [8, 3, 12], billed: 3 },
			{ aggregation: UsageAggregation.AVG, quantities: [3, 4, 10], billed: 6 },
			{ aggregation: UsageAggregation.AVG, quantities: [1, 2], billed: 2 },
			{
				aggregation: UsageAggregation.LAST_DURING_PERIOD,
				quantities: [0, 5],
				billed: 0,
			},
			{
				aggregation: UsageAggregation.LAST_EVER,
				quantities: [0, 5],
				billed: 0,
			},
			{ aggregation: UsageAggregation.MAX, quantities: [0], billed: 0 },
		])(
			"usage records $quantities on a $aggregation price bill $billed reported units at renewal",
			async ({ aggregation, quantities, billed }) => {
				const window = seeds.period();
				const tiered = await seeds.seedTieredPrice(aggregation);
				const licensed = await seeds.seedLicensedPrice();
				const customer = await seeds.seedCustomer();
				const subscription = await seeds.subscribe(customer.id, [
					licensed.id,
					tiered.id,
				]);
				await seeds.setPeriod(subscription.id, window.start, window.end);
				const item = seeds.itemOf(subscription, tiered.id);
				for (const [index, quantity] of quantities.entries()) {
					await kit.internalAdapter.createUsageRecord({
						subscription_item_id: item.id,
						quantity,
						recorded_at: Math.floor(
							(window.end.getTime() - (index + 1) * HOUR_MS) / 1000,
						),
						idempotency_key: randomUUID(),
					});
				}

				const renewal = await seeds.closePeriod(subscription.id, window);

				expect(renewal.lines).toHaveLength(1);
				expect(renewal.lines[0]).toMatchObject({
					description: expect.stringContaining(`${billed} reported units`),
					quantity: billed,
					amount: billed * 10,
				});
			},
			60_000,
		);
	},
);
