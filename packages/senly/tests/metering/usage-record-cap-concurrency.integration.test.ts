import { CollectionMethod, EventsEnum, UsageAggregation } from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import type {
	ApiResult,
	CustomerResponse,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

const LIMIT = 10;
const REQUESTS = 40;

type ErrorBody = {
	error: {
		code: string;
		context?: {
			usage_alert_id?: string;
			subscription_item_id?: string | null;
			limit?: number;
			usage?: number;
		};
	};
};
type UsageAlert = { id: string };
type Subscription = { id: string; items: { id: string }[] };
type CustomerState = {
	usage_limits: {
		usage_alert_id: string;
		limit: number;
		usage: number;
		blocked: boolean;
	}[];
};

const outcomes = (results: ApiResult<ErrorBody>[]) => {
	const tally: Record<string, number> = {};
	for (const { status, json } of results) {
		const key = status === 201 ? "201" : `${status} ${json.error.code}`;
		tally[key] = (tally[key] ?? 0) + 1;
	}
	return tally;
};

describe.skipIf(unavailable !== null)(
	"hard usage caps under concurrent usage records (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let clockId: string;
		let phone = 254708410000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
			clockId = (
				await app.clock("usage record caps", new Date("2030-01-20T12:00:00Z"))
			).id;
			await app.database.pool.query(`
				create function slow_cap_insert() returns trigger language plpgsql as $$
				begin
					perform pg_sleep(0.05);
					return new;
				end $$;
				create constraint trigger slow_cap_usage_records after insert on usage_records
					deferrable initially deferred for each row execute function slow_cap_insert();
			`);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const cappedItem = async () => {
			phone += 1;
			const externalId = `caps_${crypto.randomUUID().slice(0, 8)}`;
			const customer = await app.request<CustomerResponse>(
				"POST",
				"/customers",
				{
					email: `${externalId}@example.com`,
					first_name: "Achieng",
					phone_number: `+${phone}`,
					external_id: externalId,
					test_clock_id: clockId,
				},
			);
			expect(customer.status, JSON.stringify(customer.json)).toBe(201);
			const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
			const subscription = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.json.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 30,
				},
			);
			expect(subscription.status, JSON.stringify(subscription.json)).toBe(201);
			await app.database.pool.query(
				"update subscriptions set status = 'ACTIVE' where id = $1",
				[stripPrefix(subscription.json.id)],
			);
			const item = subscription.json.items[0];
			if (!item) throw new Error("The subscription has no item");
			const alert = await app.request<UsageAlert>("POST", "/usage_alerts", {
				subscription_item_id: item.id,
				limit: LIMIT,
				thresholds: [{ type: "PERCENT", value: 50 }],
				stop_at_limit: true,
			});
			expect(alert.status, JSON.stringify(alert.json)).toBe(201);
			return {
				customerId: customer.json.id,
				itemId: item.id,
				alertId: alert.json.id,
			};
		};

		const reportConcurrently = (itemId: string, quantity: number) =>
			Promise.all(
				Array.from({ length: REQUESTS }, () =>
					app.request<ErrorBody>("POST", "/usage_records", {
						subscription_item_id: itemId,
						quantity,
						idempotency_key: uuidv7(),
					}),
				),
			);

		const storedRecords = async (itemId: string) => {
			const { rows } = await app.database.pool.query<{
				records: number;
				units: number;
			}>(
				"select count(*)::int as records, coalesce(sum(quantity), 0)::int as units from usage_records where subscription_item_id = $1",
				[stripPrefix(itemId)],
			);
			return rows[0];
		};

		const usageLimit = async (customerId: string, alertId: string) => {
			const state = await app.request<CustomerState>(
				"GET",
				`/customers/${customerId}/state`,
			);
			expect(state.status, JSON.stringify(state.json)).toBe(200);
			return state.json.usage_limits.find(
				(limit) => limit.usage_alert_id === alertId,
			);
		};

		const firedThresholds = async (alertId: string) => {
			const fired: string[] = [];
			for (const event of await app.events(
				EventsEnum.METER_THRESHOLD_REACHED,
			)) {
				// SAFETY: the events table stores meter.threshold_reached with this payload.
				const { usage_alert, threshold } = event.data as {
					usage_alert: { id: string };
					threshold: { type: string; value: number };
				};
				if (usage_alert.id === alertId) {
					fired.push(`${threshold.type}:${threshold.value}`);
				}
			}
			return fired.toSorted();
		};

		test("40 concurrent usage records of 1 unit on a subscription item alert with a limit of 10 store exactly 10 units", async () => {
			const { customerId, itemId, alertId } = await cappedItem();

			const results = await reportConcurrently(itemId, 1);

			expect(outcomes(results)).toEqual({
				"201": LIMIT,
				"409 USAGE_LIMIT_REACHED": REQUESTS - LIMIT,
			});
			for (const { status, json } of results) {
				if (status === 409) {
					expect(json.error).toMatchObject({
						context: {
							usage_alert_id: alertId,
							subscription_item_id: itemId,
							limit: LIMIT,
							usage: LIMIT,
						},
					});
				}
			}
			expect(await storedRecords(itemId)).toEqual({
				records: LIMIT,
				units: LIMIT,
			});
			expect(await usageLimit(customerId, alertId)).toMatchObject({
				limit: LIMIT,
				usage: LIMIT,
				blocked: true,
			});
			expect(await firedThresholds(alertId)).toEqual([
				"PERCENT:100",
				"PERCENT:50",
			]);
		}, 120_000);

		test("40 concurrent usage records of 3 units against a limit of 10 store 9 units, never past the limit", async () => {
			const { customerId, itemId, alertId } = await cappedItem();

			const results = await reportConcurrently(itemId, 3);

			expect(outcomes(results)).toEqual({
				"201": 3,
				"409 USAGE_LIMIT_REACHED": REQUESTS - 3,
			});
			expect(await storedRecords(itemId)).toEqual({ records: 3, units: 9 });
			expect(await usageLimit(customerId, alertId)).toMatchObject({
				usage: 9,
				blocked: false,
			});
		}, 120_000);
	},
);
