import { EventsEnum, UsageAggregation } from "@senly/shared";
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

import { createMeteringKit, HOUR_MS, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

const LIMIT = 10;
const REQUESTS = 40;
const CLOCK_START = new Date("2030-01-20T12:00:00Z");

type UsageAlertInput = {
	customer_id: string;
	meter_id: string;
	limit: number;
	thresholds?: { type: "PERCENT" | "UNITS"; value: number }[];
	stop_at_limit: boolean;
};

type ErrorBody = {
	error: {
		code: string;
		type: string;
		context?: {
			usage_alert_id?: string;
			meter_id?: string | null;
			subscription_item_id?: string | null;
			limit?: number;
			usage?: number;
		};
	};
};
type UsageAlert = { id: string };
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
	"hard usage caps under concurrent meter events (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let clockId: string;
		let phone = 254708400000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
			clockId = (await app.clock("usage caps", CLOCK_START)).id;
			await app.database.pool.query(`
				create function slow_cap_insert() returns trigger language plpgsql as $$
				begin
					perform pg_sleep(0.05);
					return new;
				end $$;
				create constraint trigger slow_cap_usage_events after insert on usage_events
					deferrable initially deferred for each row execute function slow_cap_insert();
			`);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const buyer = async () => {
			phone += 1;
			const externalId = `caps_${crypto.randomUUID().slice(0, 8)}`;
			const created = await app.request<CustomerResponse>(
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
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return { id: created.json.id, externalId };
		};

		const createAlert = async (body: UsageAlertInput) => {
			const created = await app.request<UsageAlert>(
				"POST",
				"/usage_alerts",
				body,
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json;
		};

		const sendEvents = (
			externalId: string,
			eventName: string,
			quantity: number,
			spread: boolean,
		) =>
			Promise.all(
				Array.from({ length: REQUESTS }, (_, index) =>
					app.request<ErrorBody>("POST", "/meter_events", {
						external_customer_id: externalId,
						event_name: eventName,
						properties: { quantity },
						idempotency_key: `cap-${crypto.randomUUID()}`,
						...(spread && {
							timestamp: new Date(
								CLOCK_START.getTime() - index * HOUR_MS,
							).toISOString(),
						}),
					}),
				),
			);

		const storedEvents = async (customerId: string, eventName: string) => {
			const { rows } = await app.database.pool.query<{
				events: number;
				units: number;
			}>(
				"select count(*)::int as events, coalesce(sum((properties->>'quantity')::int), 0)::int as units from usage_events where customer_id = $1 and name = $2 and canceled_at is null",
				[stripPrefix(customerId), eventName],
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

		test.each([
			{ name: "the same moment", spread: false },
			{ name: "40 different hours of the period", spread: true },
		])(
			"40 concurrent meter events of 1 unit at $name against a limit of 10 store 10 units and refuse the other 30 with USAGE_LIMIT_REACHED",
			async ({ spread }) => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: LIMIT,
					thresholds: [{ type: "PERCENT", value: 50 }],
					stop_at_limit: true,
				});

				const results = await sendEvents(
					customer.externalId,
					meter.event_name,
					1,
					spread,
				);

				expect(outcomes(results)).toEqual({
					"201": LIMIT,
					"409 USAGE_LIMIT_REACHED": REQUESTS - LIMIT,
				});
				for (const { status, json } of results) {
					if (status === 409) {
						expect(json.error).toMatchObject({
							type: "invalid_request_error",
							context: {
								usage_alert_id: alert.id,
								meter_id: meter.id,
								subscription_item_id: null,
								limit: LIMIT,
								usage: LIMIT,
							},
						});
					}
				}
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: LIMIT,
					units: LIMIT,
				});
				expect(await usageLimit(customer.id, alert.id)).toMatchObject({
					limit: LIMIT,
					usage: LIMIT,
					blocked: true,
				});
				expect(await firedThresholds(alert.id)).toEqual([
					"PERCENT:100",
					"PERCENT:50",
				]);
			},
			120_000,
		);

		test("40 concurrent meter events of 3 units against a limit of 10 store 9 units, never past the limit", async () => {
			const customer = await buyer();
			const meter = await seeds.seedMeter();
			const alert = await createAlert({
				customer_id: customer.id,
				meter_id: meter.id,
				limit: LIMIT,
				stop_at_limit: true,
			});

			const results = await sendEvents(
				customer.externalId,
				meter.event_name,
				3,
				true,
			);

			expect(outcomes(results)).toEqual({
				"201": 3,
				"409 USAGE_LIMIT_REACHED": REQUESTS - 3,
			});
			expect(await storedEvents(customer.id, meter.event_name)).toEqual({
				events: 3,
				units: 9,
			});
			expect(await usageLimit(customer.id, alert.id)).toMatchObject({
				usage: 9,
				blocked: false,
			});
		}, 120_000);

		test("40 concurrent events on a COUNT meter against a limit of 3 store exactly 3", async () => {
			const customer = await buyer();
			const meter = await seeds.seedMeter(UsageAggregation.COUNT);
			const alert = await createAlert({
				customer_id: customer.id,
				meter_id: meter.id,
				limit: 3,
				stop_at_limit: true,
			});

			const results = await sendEvents(
				customer.externalId,
				meter.event_name,
				1,
				true,
			);

			expect(outcomes(results)).toEqual({
				"201": 3,
				"409 USAGE_LIMIT_REACHED": REQUESTS - 3,
			});
			expect(await storedEvents(customer.id, meter.event_name)).toMatchObject({
				events: 3,
			});
			expect(await usageLimit(customer.id, alert.id)).toMatchObject({
				usage: 3,
				blocked: true,
			});
		}, 120_000);
	},
);
