import {
	CollectionMethod,
	checkUsage,
	type CustomerState,
	EventsEnum,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { legacyThresholdEventKey } from "@/core/db/adapters/internal/usage-alerts";
import { stripPrefix } from "@/core/db/utils";
import type { UsageAlertResponse } from "@/core/schemas";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type {
	CustomerResponse,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();

const unix = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

type UsageAlertInput = {
	customer_id?: string;
	meter_id?: string;
	subscription_item_id?: string;
	limit?: number;
	thresholds?: { type: "PERCENT" | "UNITS"; value: number }[];
	channels?: UsageAlertResponse["channels"];
	stop_at_limit?: boolean;
	metadata?: Record<string, string>;
};

type ErrorBody = {
	error: {
		code: string;
		type: string;
		message: string;
		param?: string;
		action?: string;
		agent?: { retry: string; needs_customer: boolean };
		context?: {
			usage_alert_id?: string;
			meter_id?: string | null;
			subscription_item_id?: string | null;
			limit?: number;
			usage?: number;
			param?: string;
		};
	};
};
type UsageAlert = UsageAlertResponse;
type AlertList = { object: string; data: UsageAlert[]; has_more: boolean };
type Subscription = { id: string; items: { id: string }[] };
type MeterEvent = { id: string };
type ThresholdPayload = {
	usage_alert: { id: string };
	threshold: { type: string; value: number };
	usage: number;
	limit: number | null;
	period_start: number;
	blocked: boolean;
};

describe.skipIf(unavailable !== null)(
	"usage alerts through the API (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let clockId: string;
		let phone = 254708500000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
			clockId = (
				await app.clock("usage alerts", new Date("2030-01-01T00:00:00Z"))
			).id;
			const endpoint = await app.request("POST", "/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [EventsEnum.METER_THRESHOLD_REACHED],
				api_version: DEFAULT_VERSION,
			});
			expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const buyer = async (onClock = clockId) => {
			phone += 1;
			const externalId = `alerts_${crypto.randomUUID().slice(0, 8)}`;
			const created = await app.request<CustomerResponse>(
				"POST",
				"/customers",
				{
					email: `${externalId}@example.com`,
					first_name: "Njeri",
					phone_number: `+${phone}`,
					external_id: externalId,
					test_clock_id: onClock,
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

		const sendEvent = (
			customer: { externalId: string },
			meter: { event_name: string },
			quantity: number,
			extra: { idempotency_key?: string; timestamp?: string } = {},
		) =>
			app.request<MeterEvent & ErrorBody>("POST", "/meter_events", {
				external_customer_id: customer.externalId,
				event_name: meter.event_name,
				properties: { quantity },
				idempotency_key: extra.idempotency_key ?? `alert-${uuidv7()}`,
				...(extra.timestamp && { timestamp: extra.timestamp }),
			});

		const accepted = async (
			customer: { externalId: string },
			meter: { event_name: string },
			quantity: number,
			extra: { idempotency_key?: string; timestamp?: string } = {},
		) => {
			const sent = await sendEvent(customer, meter, quantity, extra);
			expect(sent.status, JSON.stringify(sent.json)).toBe(201);
			return sent.json;
		};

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

		const alertRows = async (alertId: string) => {
			const { rows } = await app.database.pool.query<{ total: number }>(
				"select count(*)::int as total from usage_alerts where id = $1",
				[stripPrefix(alertId)],
			);
			return rows[0]?.total;
		};

		const stateOf = async (customerId: string) => {
			const state = await app.request<CustomerState>(
				"GET",
				`/customers/${customerId}/state`,
			);
			expect(state.status, JSON.stringify(state.json)).toBe(200);
			return state.json;
		};

		const thresholdEvents = async (alertId: string) => {
			const found: ThresholdPayload[] = [];
			for (const event of await app.events(
				EventsEnum.METER_THRESHOLD_REACHED,
			)) {
				// SAFETY: the events table stores meter.threshold_reached with this payload.
				const data = event.data as ThresholdPayload;
				if (data.usage_alert.id === alertId) found.push(data);
			}
			return found;
		};

		const stateChanges = async (customerId: string) => {
			let total = 0;
			for (const event of await app.events(EventsEnum.CUSTOMER_STATE_CHANGED)) {
				if (event.object_id === stripPrefix(customerId)) total += 1;
			}
			return total;
		};

		const deliveredThresholds = async (alertId: string, count: number) =>
			app.waitFor(
				async () => {
					const delivered: ThresholdPayload[] = [];
					for (const hit of app.webhooks()) {
						if (hit.type !== EventsEnum.METER_THRESHOLD_REACHED) continue;
						// SAFETY: the webhook worker posts the stored event payload.
						const data = hit.body.data as ThresholdPayload;
						if (data.usage_alert.id === alertId) delivered.push(data);
					}
					return delivered;
				},
				(delivered) => delivered.length >= count,
			);

		const subscribedItem = async (
			customer: { id: string },
			priceId: string,
			active = true,
		) => {
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 30,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			if (active) {
				await app.database.pool.query(
					"update subscriptions set status = 'ACTIVE' where id = $1",
					[stripPrefix(created.json.id)],
				);
			}
			const item = created.json.items[0];
			if (!item) throw new Error("The subscription has no item");
			return { subscriptionId: created.json.id, itemId: item.id };
		};

		const report = (itemId: string, quantity: number, key = uuidv7()) =>
			app.request<{ id: string } & ErrorBody>("POST", "/usage_records", {
				subscription_item_id: itemId,
				quantity,
				idempotency_key: key,
			});

		describe("refusing usage past the limit", () => {
			test("a meter event past the limit answers 409 USAGE_LIMIT_REACHED with the alert, meter, limit and usage, and stores nothing", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});
				await accepted(customer, meter, 6);
				await accepted(customer, meter, 4);
				const changesAtLimit = await stateChanges(customer.id);

				const refused = await sendEvent(customer, meter, 1);

				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error).toMatchObject({
					type: "invalid_request_error",
					code: "USAGE_LIMIT_REACHED",
					message: expect.stringContaining(alert.id),
					context: {
						usage_alert_id: alert.id,
						meter_id: meter.id,
						subscription_item_id: null,
						limit: 10,
						usage: 10,
					},
					agent: { retry: "none", needs_customer: false },
				});
				expect(refused.json.error.action).toEqual(expect.any(String));
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 2,
					units: 10,
				});
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toMatchObject([
					{ usage_alert_id: alert.id, usage: 10, blocked: true },
				]);
				expect(await stateChanges(customer.id)).toBe(changesAtLimit);
				expect(await thresholdEvents(alert.id)).toHaveLength(1);
			}, 120_000);

			test("an event that would cross the limit is refused whole, an event that reaches it exactly is accepted", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});
				await accepted(customer, meter, 8);

				const crossing = await sendEvent(customer, meter, 5);
				const afterCrossing = await storedEvents(customer.id, meter.event_name);
				await accepted(customer, meter, 2);
				const atLimit = await storedEvents(customer.id, meter.event_name);
				const past = await sendEvent(customer, meter, 1);

				expect(crossing.status).toBe(409);
				expect(crossing.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 10, usage: 8 },
				});
				expect(afterCrossing).toEqual({ events: 1, units: 8 });
				expect(atLimit).toEqual({ events: 2, units: 10 });
				expect(past.status).toBe(409);
				expect(past.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 10, usage: 10 },
				});
				expect(await storedEvents(customer.id, meter.event_name)).toEqual(
					atLimit,
				);
			}, 120_000);

			test("a COUNT meter refuses the event after the limit-th event", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter(UsageAggregation.COUNT);
				await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 3,
					stop_at_limit: true,
				});
				for (let sent = 0; sent < 3; sent += 1) {
					await accepted(customer, meter, 1);
				}

				const refused = await sendEvent(customer, meter, 1);

				expect(refused.status).toBe(409);
				expect(refused.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 3, usage: 3 },
				});
				expect(await storedEvents(customer.id, meter.event_name)).toMatchObject(
					{
						events: 3,
					},
				);
			}, 120_000);

			test("replaying an accepted event after the limit is reached returns the stored event instead of a refusal", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});
				const key = `alert-replay-${uuidv7()}`;
				const first = await accepted(customer, meter, 10, {
					idempotency_key: key,
				});

				const replay = await sendEvent(customer, meter, 10, {
					idempotency_key: key,
				});

				expect(replay.status, JSON.stringify(replay.json)).toBe(201);
				expect(replay.json.id).toBe(first.id);
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 1,
					units: 10,
				});
			}, 120_000);

			test("a batch stops at the first event past the limit, names its index, and keeps the events before it", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 2,
					stop_at_limit: true,
				});
				const events = ["a", "b", "c", "d"].map((suffix) => ({
					external_customer_id: customer.externalId,
					event_name: meter.event_name,
					properties: { quantity: 1 },
					idempotency_key: `alert-batch-${uuidv7()}-${suffix}`,
				}));

				const batch = await app.request<ErrorBody>(
					"POST",
					"/meter_events/batch",
					{ events },
				);
				const again = await app.request<ErrorBody>(
					"POST",
					"/meter_events/batch",
					{ events },
				);

				for (const result of [batch, again]) {
					expect(result.status, JSON.stringify(result.json)).toBe(409);
					expect(result.json.error).toMatchObject({
						code: "USAGE_LIMIT_REACHED",
						param: "events.2",
						context: { limit: 2, usage: 2 },
					});
				}
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 2,
					units: 2,
				});
			}, 120_000);

			test("a usage record past the limit answers 409 USAGE_LIMIT_REACHED with the item and limit, and stores nothing", async () => {
				const customer = await buyer();
				const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const { itemId } = await subscribedItem(customer, price.id);
				const alert = await createAlert({
					subscription_item_id: itemId,
					limit: 10,
					stop_at_limit: true,
				});
				const first = await report(itemId, 6);
				const second = await report(itemId, 4);
				expect([first.status, second.status]).toEqual([201, 201]);

				const refused = await report(itemId, 1);

				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error).toMatchObject({
					type: "invalid_request_error",
					code: "USAGE_LIMIT_REACHED",
					message: expect.stringContaining(alert.id),
					context: {
						usage_alert_id: alert.id,
						meter_id: null,
						subscription_item_id: itemId,
						limit: 10,
						usage: 10,
					},
					agent: { retry: "none", needs_customer: false },
				});
				expect(await storedRecords(itemId)).toEqual({ records: 2, units: 10 });
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toMatchObject([
					{
						usage_alert_id: alert.id,
						subscription_item_id: itemId,
						usage: 10,
						blocked: true,
					},
				]);
			}, 120_000);

			test("a usage record that would cross the limit is refused whole, and replaying an accepted record at the limit returns it", async () => {
				const customer = await buyer();
				const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const { itemId } = await subscribedItem(customer, price.id);
				await createAlert({
					subscription_item_id: itemId,
					limit: 10,
					stop_at_limit: true,
				});
				const key = uuidv7();
				const first = await report(itemId, 6, key);

				const crossing = await report(itemId, 5);
				const atLimit = await report(itemId, 4);
				const replay = await report(itemId, 6, key);

				expect(first.status).toBe(201);
				expect(crossing.status).toBe(409);
				expect(crossing.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 10, usage: 6 },
				});
				expect(atLimit.status).toBe(201);
				expect(replay.status, JSON.stringify(replay.json)).toBe(201);
				expect(replay.json.id).toBe(first.json.id);
				expect(await storedRecords(itemId)).toEqual({ records: 2, units: 10 });
			}, 120_000);

			test("an alert on a metered subscription item refuses meter events past its limit with the item and meter in the details", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const price = await seeds.seedMeteredPrice(meter.id, 100);
				const { itemId } = await subscribedItem(customer, price.id);
				const alert = await createAlert({
					subscription_item_id: itemId,
					limit: 5,
					stop_at_limit: true,
				});
				await accepted(customer, meter, 3);
				await accepted(customer, meter, 2);

				const refused = await sendEvent(customer, meter, 1);

				expect(refused.status, JSON.stringify(refused.json)).toBe(409);
				expect(refused.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: {
						usage_alert_id: alert.id,
						meter_id: meter.id,
						subscription_item_id: itemId,
						limit: 5,
						usage: 5,
					},
				});
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 2,
					units: 5,
				});
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toMatchObject([
					{
						usage_alert_id: alert.id,
						meter_id: meter.id,
						subscription_item_id: itemId,
						usage: 5,
						blocked: true,
					},
				]);
			}, 120_000);

			test("an alert without stop_at_limit never refuses usage and reports blocked false", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 5,
					thresholds: [{ type: "PERCENT", value: 100 }],
				});

				await accepted(customer, meter, 5);
				await accepted(customer, meter, 3);

				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 2,
					units: 8,
				});
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toMatchObject([
					{ usage_alert_id: alert.id, limit: 5, usage: 8, blocked: false },
				]);
				expect(await thresholdEvents(alert.id)).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 100 },
						usage: 5,
						blocked: false,
					},
				]);
			}, 120_000);

			test("an event dated in an ended period still open in the grace counts against that period, and the next period starts empty", async () => {
				const clock = await app.clock(
					"alert grace",
					new Date("2030-01-01T00:00:00Z"),
				);
				const customer = await buyer(clock.id);
				const meter = await seeds.seedMeter();
				const price = await seeds.seedMeteredPrice(meter.id, 100);
				const { subscriptionId } = await subscribedItem(customer, price.id);
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});
				await accepted(customer, meter, 10);
				const { rows } = await app.database.pool.query<{
					current_period_end: Date;
				}>("select current_period_end from subscriptions where id = $1", [
					stripPrefix(subscriptionId),
				]);
				const periodEnd = rows[0]?.current_period_end;
				if (!periodEnd) throw new Error("The subscription has no period");

				await app.advance(
					clock.id,
					new Date(periodEnd.getTime() + 30 * 60 * 1000),
				);
				const inEndedPeriod = await sendEvent(customer, meter, 1, {
					timestamp: new Date(periodEnd.getTime() - 60 * 1000).toISOString(),
				});
				const nextStart = Math.floor(periodEnd.getTime() / 1000);
				expect((await stateOf(customer.id)).usage_limits).toMatchObject([
					{
						usage_alert_id: alert.id,
						period_start: nextStart,
						usage: 0,
						blocked: false,
					},
				]);
				const inNextPeriod = await sendEvent(customer, meter, 1, {
					timestamp: new Date(periodEnd.getTime() + 60 * 1000).toISOString(),
				});

				expect(inEndedPeriod.status, JSON.stringify(inEndedPeriod.json)).toBe(
					409,
				);
				expect(inEndedPeriod.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { usage_alert_id: alert.id, limit: 10, usage: 10 },
				});
				expect(inNextPeriod.status, JSON.stringify(inNextPeriod.json)).toBe(
					201,
				);
				expect((await stateOf(customer.id)).usage_limits).toMatchObject([
					{
						usage_alert_id: alert.id,
						period_start: nextStart,
						usage: 1,
						blocked: false,
					},
				]);
			}, 180_000);
		});

		describe("meter.threshold_reached", () => {
			test("fires once for each threshold in a period, with the payload, and again in the next period", async () => {
				const clock = await app.clock(
					"alert periods",
					new Date("2030-03-10T08:00:00Z"),
				);
				const customer = await buyer(clock.id);
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [
						{ type: "PERCENT", value: 50 },
						{ type: "UNITS", value: 8 },
					],
					channels: ["email"],
				});

				await accepted(customer, meter, 4);
				const belowEvery = await thresholdEvents(alert.id);
				await accepted(customer, meter, 1);
				const atHalf = await thresholdEvents(alert.id);
				await accepted(customer, meter, 1);
				const pastHalf = await thresholdEvents(alert.id);
				await accepted(customer, meter, 2);
				const atEight = await thresholdEvents(alert.id);
				await accepted(customer, meter, 4);
				await accepted(customer, meter, 3);
				const afterLimit = await thresholdEvents(alert.id);

				expect(belowEvery).toEqual([]);
				expect(atHalf).toMatchObject([
					{
						usage_alert: { id: alert.id },
						threshold: { type: "PERCENT", value: 50 },
						usage: 5,
						limit: 10,
						period_start: unix("2030-03-01T00:00:00Z"),
						blocked: false,
					},
				]);
				expect(pastHalf).toHaveLength(1);
				expect(atEight).toMatchObject([
					{ threshold: { type: "PERCENT", value: 50 } },
					{
						threshold: { type: "UNITS", value: 8 },
						usage: 8,
						period_start: unix("2030-03-01T00:00:00Z"),
					},
				]);
				expect(afterLimit).toHaveLength(2);

				await app.advance(clock.id, new Date("2030-04-02T08:00:00Z"));
				await accepted(customer, meter, 5);
				await accepted(customer, meter, 3);
				const nextPeriod = await thresholdEvents(alert.id);

				expect(nextPeriod).toHaveLength(4);
				expect(nextPeriod.slice(2)).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 50 },
						usage: 5,
						period_start: unix("2030-04-01T00:00:00Z"),
					},
					{
						threshold: { type: "UNITS", value: 8 },
						usage: 8,
						period_start: unix("2030-04-01T00:00:00Z"),
					},
				]);
				const delivered = await deliveredThresholds(alert.id, 4);
				expect(delivered).toHaveLength(4);
			}, 180_000);

			test("duplicate thresholds fire once per alert, even when one alert already fired under the legacy key", async () => {
				const clock = await app.clock(
					"legacy alert keys",
					new Date("2030-03-10T08:00:00Z"),
				);
				const customer = await buyer(clock.id);
				const meter = await seeds.seedMeter();
				const threshold = { type: "PERCENT", value: 50 } as const;
				const body: UsageAlertInput = {
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [threshold, threshold],
					channels: ["email"],
				};
				const fired = await createAlert(body);
				const other = await createAlert(body);
				await app.database.internalAdapter.createEvent({
					type: EventsEnum.METER_THRESHOLD_REACHED,
					data: {
						usage_alert: fired,
						threshold,
						usage: 5,
						limit: 10,
						period_start: unix("2030-03-01T00:00:00Z"),
						blocked: false,
					},
					object_type: "usage_alert",
					object_id: fired.id,
					api_version: DEFAULT_VERSION,
					request_id: "legacy-alert-key",
					idempotency_key: legacyThresholdEventKey(
						fired,
						unix("2030-03-01T00:00:00Z"),
						threshold,
					),
				});

				await accepted(customer, meter, 5);

				expect(await thresholdEvents(fired.id)).toHaveLength(1);
				expect(await thresholdEvents(other.id)).toMatchObject([
					{
						threshold,
						usage: 5,
						period_start: unix("2030-03-01T00:00:00Z"),
					},
				]);
			}, 180_000);

			test("after a subscription renews, the cap resets and each threshold fires again with the new period start", async () => {
				const clock = await app.clock(
					"alert renewal",
					new Date("2030-01-01T00:00:00Z"),
				);
				const customer = await buyer(clock.id);
				const meter = await seeds.seedMeter();
				const price = await seeds.seedMeteredPrice(meter.id, 100);
				const { subscriptionId } = await subscribedItem(customer, price.id);
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
					stop_at_limit: true,
				});
				const { rows } = await app.database.pool.query<{
					current_period_start: Date;
					current_period_end: Date;
				}>(
					"select current_period_start, current_period_end from subscriptions where id = $1",
					[stripPrefix(subscriptionId)],
				);
				const period = rows[0];
				if (!period) throw new Error("The subscription has no period");
				const firstStart = Math.floor(
					period.current_period_start.getTime() / 1000,
				);
				const secondStart = Math.floor(
					period.current_period_end.getTime() / 1000,
				);

				await accepted(customer, meter, 10);
				const refusedInFirst = await sendEvent(customer, meter, 1);
				const firstPeriod = await thresholdEvents(alert.id);
				await app.advance(
					clock.id,
					new Date(period.current_period_end.getTime() + 2 * 60 * 60 * 1000),
				);
				await accepted(customer, meter, 5);
				await accepted(customer, meter, 5);
				const refusedInSecond = await sendEvent(customer, meter, 1);
				const bothPeriods = await thresholdEvents(alert.id);

				expect(refusedInFirst.status).toBe(409);
				expect(firstPeriod).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 50 },
						period_start: firstStart,
					},
					{
						threshold: { type: "PERCENT", value: 100 },
						period_start: firstStart,
					},
				]);
				expect(
					refusedInSecond.status,
					JSON.stringify(refusedInSecond.json),
				).toBe(409);
				expect(refusedInSecond.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 10, usage: 10 },
				});
				expect(bothPeriods).toHaveLength(4);
				expect(bothPeriods.slice(2)).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 50 },
						usage: 5,
						period_start: secondStart,
					},
					{
						threshold: { type: "PERCENT", value: 100 },
						usage: 10,
						blocked: true,
						period_start: secondStart,
					},
				]);
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toMatchObject([
					{
						usage_alert_id: alert.id,
						usage: 10,
						blocked: true,
						period_start: secondStart,
					},
				]);
			}, 180_000);

			test("a stop_at_limit alert fires its 100% threshold with blocked true once, and reports one customer state change", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 5,
					stop_at_limit: true,
				});
				const changesBefore = await stateChanges(customer.id);

				await accepted(customer, meter, 3);
				const belowLimit = {
					events: await thresholdEvents(alert.id),
					changes: (await stateChanges(customer.id)) - changesBefore,
				};
				await accepted(customer, meter, 2);
				const refused = await sendEvent(customer, meter, 1);

				expect(belowLimit).toEqual({ events: [], changes: 0 });
				expect(refused.status).toBe(409);
				expect(await thresholdEvents(alert.id)).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 100 },
						usage: 5,
						limit: 5,
						blocked: true,
					},
				]);
				expect((await stateChanges(customer.id)) - changesBefore).toBe(1);
			}, 120_000);

			test("a stop_at_limit alert with its own 100% threshold fires that threshold once, not a second 100% event", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 5,
					thresholds: [{ type: "PERCENT", value: 100 }],
					stop_at_limit: true,
				});

				await accepted(customer, meter, 5);
				const refused = await sendEvent(customer, meter, 1);

				expect(refused.status).toBe(409);
				expect(await thresholdEvents(alert.id)).toMatchObject([
					{
						threshold: { type: "PERCENT", value: 100 },
						usage: 5,
						blocked: true,
					},
				]);
			}, 120_000);

			test("an alert without a limit fires its UNITS threshold with a null limit", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					thresholds: [{ type: "UNITS", value: 3 }],
				});

				await accepted(customer, meter, 2);
				await accepted(customer, meter, 2);
				await accepted(customer, meter, 2);

				expect(await thresholdEvents(alert.id)).toMatchObject([
					{
						threshold: { type: "UNITS", value: 3 },
						usage: 4,
						limit: null,
						blocked: false,
					},
				]);
				const state = await stateOf(customer.id);
				expect(state.usage_limits).toEqual([]);
			}, 120_000);

			test("a usage record alert on a subscription item fires once per threshold", async () => {
				const customer = await buyer();
				const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const { itemId } = await subscribedItem(customer, price.id);
				const alert = await createAlert({
					subscription_item_id: itemId,
					limit: 20,
					thresholds: [{ type: "UNITS", value: 5 }],
				});

				await report(itemId, 3);
				const below = await thresholdEvents(alert.id);
				await report(itemId, 3);
				await report(itemId, 3);

				expect(below).toEqual([]);
				expect(await thresholdEvents(alert.id)).toMatchObject([
					{
						threshold: { type: "UNITS", value: 5 },
						usage: 6,
						limit: 20,
						blocked: false,
					},
				]);
			}, 120_000);
		});

		describe("usage alert routes", () => {
			test.each(["sms", "unregistered"])(
				"selecting %s requires a sender on create and update",
				async (channel) => {
					const customer = await buyer();
					const meter = await seeds.seedMeter();
					const input: UsageAlertInput = {
						customer_id: customer.id,
						meter_id: meter.id,
						thresholds: [{ type: "UNITS", value: 3 }],
					};
					const create = await app.request<ErrorBody>("POST", "/usage_alerts", {
						...input,
						channels: [channel],
					});
					const saved = await createAlert({ ...input, channels: ["email"] });
					const update = await app.request<ErrorBody>(
						"PUT",
						`/usage_alerts/${saved.id}`,
						{ channels: ["email", channel] },
					);
					for (const response of [create, update]) {
						expect(response.status).toBe(400);
						expect(response.json.error).toMatchObject({
							code: "VALIDATION_ERROR",
							param: "channels",
						});
					}
					const unchanged = await app.request<UsageAlert>(
						"GET",
						`/usage_alerts/${saved.id}`,
					);
					expect(unchanged.json.channels).toEqual(["email"]);
				},
				120_000,
			);

			test("POST /usage_alerts creates a customer meter alert, GET /usage_alerts/:id returns it, and the create is audited", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();

				const created = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 100,
					thresholds: [
						{ type: "PERCENT", value: 80 },
						{ type: "UNITS", value: 50 },
					],
					channels: ["email", "email"],
					stop_at_limit: true,
					metadata: { plan: "pro" },
				});
				const retrieved = await app.request<UsageAlert>(
					"GET",
					`/usage_alerts/${created.id}`,
				);

				expect(created).toMatchObject({
					id: expect.stringMatching(/^ua_/),
					object: "usage_alert",
					customer_id: customer.id,
					meter_id: meter.id,
					subscription_item_id: null,
					limit: 100,
					thresholds: [
						{ type: "PERCENT", value: 80 },
						{ type: "UNITS", value: 50 },
					],
					channels: ["email"],
					stop_at_limit: true,
					metadata: { plan: "pro" },
					created_at: expect.any(Number),
					updated_at: expect.any(Number),
				});
				expect(retrieved.status).toBe(200);
				expect(retrieved.json).toEqual(created);
				const { rows } = await app.database.pool.query<{ action: string }>(
					"select action from audit_logs where object_type = 'usage_alert' and object_id = $1",
					[stripPrefix(created.id)],
				);
				expect(rows).toEqual([{ action: "CREATE" }]);
			}, 120_000);

			test("POST /usage_alerts on a subscription item takes the meter of the item or its price, and none for a reported price", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const metered = await seeds.seedMeteredPrice(meter.id, 100);
				const tiered = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const meteredItem = await subscribedItem(customer, metered.id);
				const other = await buyer();
				const reportedItem = await subscribedItem(other, tiered.id);

				const onMetered = await createAlert({
					subscription_item_id: meteredItem.itemId,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				const onReported = await createAlert({
					subscription_item_id: reportedItem.itemId,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});

				expect(onMetered).toMatchObject({
					customer_id: customer.id,
					meter_id: meter.id,
					subscription_item_id: meteredItem.itemId,
				});
				expect(onReported).toMatchObject({
					customer_id: other.id,
					meter_id: null,
					subscription_item_id: reportedItem.itemId,
				});
			}, 120_000);

			test("POST /usage_alerts on a licensed item answers 400 USAGE_ALERT_ITEM_NOT_METERED and stores no alert", async () => {
				const customer = await buyer();
				const licensed = await seeds.seedLicensedPrice();
				const { itemId } = await subscribedItem(customer, licensed.id);

				const refused = await app.request<ErrorBody>("POST", "/usage_alerts", {
					subscription_item_id: itemId,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});

				expect(refused.status, JSON.stringify(refused.json)).toBe(400);
				expect(refused.json.error).toMatchObject({
					type: "invalid_request_error",
					code: "USAGE_ALERT_ITEM_NOT_METERED",
					param: "subscription_item_id",
				});
				const listed = await app.request<AlertList>(
					"GET",
					`/usage_alerts?subscription_item_id=${itemId}`,
				);
				expect(listed.json.data).toEqual([]);
			}, 120_000);

			test("POST /usage_alerts refuses unknown customers, meters and items with 404, and invalid bodies with 400", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const unknown = (prefix: string) => `${prefix}_${uuidv7()}`;
				const cases: {
					name: string;
					body: unknown;
					status: number;
					code: string;
				}[] = [
					{
						name: "unknown customer",
						body: {
							customer_id: unknown("cus"),
							meter_id: meter.id,
							limit: 10,
							stop_at_limit: true,
						},
						status: 404,
						code: "CUSTOMER_NOT_FOUND",
					},
					{
						name: "unknown meter",
						body: {
							customer_id: customer.id,
							meter_id: unknown("mtr"),
							limit: 10,
							stop_at_limit: true,
						},
						status: 404,
						code: "METER_NOT_FOUND",
					},
					{
						name: "unknown item",
						body: {
							subscription_item_id: unknown("si"),
							limit: 10,
							stop_at_limit: true,
						},
						status: 404,
						code: "SUBSCRIPTION_ITEM_NOT_FOUND",
					},
					{
						name: "customer and item together",
						body: {
							customer_id: customer.id,
							subscription_item_id: unknown("si"),
							meter_id: meter.id,
							limit: 10,
							stop_at_limit: true,
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "neither customer nor item",
						body: { meter_id: meter.id, limit: 10, stop_at_limit: true },
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "customer without a meter",
						body: { customer_id: customer.id, limit: 10, stop_at_limit: true },
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "stop_at_limit without a limit",
						body: {
							customer_id: customer.id,
							meter_id: meter.id,
							stop_at_limit: true,
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "PERCENT threshold without a limit",
						body: {
							customer_id: customer.id,
							meter_id: meter.id,
							thresholds: [{ type: "PERCENT", value: 50 }],
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "no threshold and no stop_at_limit",
						body: { customer_id: customer.id, meter_id: meter.id, limit: 10 },
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "PERCENT above 100",
						body: {
							customer_id: customer.id,
							meter_id: meter.id,
							limit: 10,
							thresholds: [{ type: "PERCENT", value: 101 }],
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "UNITS of zero",
						body: {
							customer_id: customer.id,
							meter_id: meter.id,
							limit: 10,
							thresholds: [{ type: "UNITS", value: 0 }],
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
					{
						name: "limit of zero",
						body: {
							customer_id: customer.id,
							meter_id: meter.id,
							limit: 0,
							stop_at_limit: true,
						},
						status: 400,
						code: "VALIDATION_ERROR",
					},
				];

				for (const { name, body, status, code } of cases) {
					const refused = await app.request<ErrorBody>(
						"POST",
						"/usage_alerts",
						body,
					);
					expect(
						[refused.status, refused.json.error.code],
						`${name}: ${JSON.stringify(refused.json)}`,
					).toEqual([status, code]);
				}
				const listed = await app.request<AlertList>(
					"GET",
					`/usage_alerts?customer_id=${customer.id}`,
				);
				expect(listed.json.data).toEqual([]);
			}, 120_000);

			test("GET /usage_alerts filters by customer, meter and subscription item, and pages newest first", async () => {
				const first = await buyer();
				const second = await buyer();
				const meterA = await seeds.seedMeter();
				const meterB = await seeds.seedMeter();
				const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const { itemId } = await subscribedItem(second, price.id);
				const body = { limit: 10, stop_at_limit: true };
				const firstA = await createAlert({
					...body,
					customer_id: first.id,
					meter_id: meterA.id,
				});
				const firstB = await createAlert({
					...body,
					customer_id: first.id,
					meter_id: meterB.id,
				});
				const secondA = await createAlert({
					...body,
					customer_id: second.id,
					meter_id: meterA.id,
				});
				const secondItem = await createAlert({
					...body,
					subscription_item_id: itemId,
				});
				const ids = (list: AlertList) => {
					const found: string[] = [];
					for (const alert of list.data) found.push(alert.id);
					return found;
				};
				const list = async (query: string) => {
					const result = await app.request<AlertList>(
						"GET",
						`/usage_alerts?${query}`,
					);
					expect(result.status, JSON.stringify(result.json)).toBe(200);
					expect(result.json.object).toBe("list");
					return result.json;
				};

				const byFirst = await list(`customer_id=${first.id}`);
				const bySecond = await list(`customer_id=${second.id}`);
				const byMeterA = await list(`meter_id=${meterA.id}`);
				const byMeterB = await list(`meter_id=${meterB.id}`);
				const byItem = await list(`subscription_item_id=${itemId}`);
				const byBoth = await list(
					`customer_id=${first.id}&meter_id=${meterA.id}`,
				);
				const byNone = await list(
					`customer_id=${first.id}&meter_id=mtr_${uuidv7()}`,
				);
				const firstPage = await list(`customer_id=${first.id}&limit=1`);
				const secondPage = await list(
					`customer_id=${first.id}&limit=1&starting_after=${firstB.id}`,
				);
				const backPage = await list(
					`customer_id=${first.id}&limit=1&ending_before=${firstA.id}`,
				);

				expect(ids(byFirst)).toEqual([firstB.id, firstA.id]);
				expect(byFirst.has_more).toBe(false);
				expect(ids(bySecond)).toEqual([secondItem.id, secondA.id]);
				expect(ids(byMeterA)).toEqual([secondA.id, firstA.id]);
				expect(ids(byMeterB)).toEqual([firstB.id]);
				expect(ids(byItem)).toEqual([secondItem.id]);
				expect(ids(byBoth)).toEqual([firstA.id]);
				expect(byNone).toMatchObject({ data: [], has_more: false });
				expect(ids(firstPage)).toEqual([firstB.id]);
				expect(firstPage.has_more).toBe(true);
				expect(ids(secondPage)).toEqual([firstA.id]);
				expect(secondPage.has_more).toBe(false);
				expect(ids(backPage)).toEqual([firstB.id]);
			}, 120_000);

			test("GET /usage_alerts refuses a cursor that is not an alert, and both cursors together", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});

				const unknownCursor = await app.request<ErrorBody>(
					"GET",
					`/usage_alerts?starting_after=ua_${uuidv7()}`,
				);
				const bothCursors = await app.request<ErrorBody>(
					"GET",
					`/usage_alerts?starting_after=${alert.id}&ending_before=${alert.id}`,
				);
				const retrieveUnknown = await app.request<ErrorBody>(
					"GET",
					`/usage_alerts/ua_${uuidv7()}`,
				);

				expect(unknownCursor.status).toBe(400);
				expect(unknownCursor.json.error.code).toBe("INVALID_CURSOR");
				expect(bothCursors.status).toBe(400);
				expect(bothCursors.json.error.code).toBe("VALIDATION_ERROR");
				expect(retrieveUnknown.status).toBe(404);
				expect(retrieveUnknown.json.error.code).toBe("USAGE_ALERT_NOT_FOUND");
			}, 120_000);

			test("PUT /usage_alerts/:id changes the fields sent, keeps the others, and audits each update", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const created = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 100,
					thresholds: [{ type: "PERCENT", value: 80 }],
					channels: ["email"],
					metadata: { plan: "pro" },
				});

				const first = await app.request<UsageAlert>(
					"PUT",
					`/usage_alerts/${created.id}`,
					{ limit: 200, thresholds: [{ type: "UNITS", value: 50 }] },
				);
				const second = await app.request<UsageAlert>(
					"PUT",
					`/usage_alerts/${created.id}`,
					{ channels: [], metadata: { plan: "team" }, stop_at_limit: true },
				);
				const retrieved = await app.request<UsageAlert>(
					"GET",
					`/usage_alerts/${created.id}`,
				);

				expect(first.status, JSON.stringify(first.json)).toBe(200);
				expect(first.json).toMatchObject({
					id: created.id,
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 200,
					thresholds: [{ type: "UNITS", value: 50 }],
					channels: ["email"],
					stop_at_limit: false,
					metadata: { plan: "pro" },
					created_at: created.created_at,
				});
				expect(second.status, JSON.stringify(second.json)).toBe(200);
				expect(second.json).toMatchObject({
					limit: 200,
					thresholds: [{ type: "UNITS", value: 50 }],
					channels: [],
					stop_at_limit: true,
					metadata: { plan: "team" },
				});
				expect(retrieved.json).toEqual(second.json);
				const { rows } = await app.database.pool.query<{ action: string }>(
					"select action from audit_logs where object_type = 'usage_alert' and object_id = $1 order by created_at, id",
					[stripPrefix(created.id)],
				);
				expect(rows).toEqual([
					{ action: "CREATE" },
					{ action: "UPDATE" },
					{ action: "UPDATE" },
				]);
			}, 120_000);

			test("PUT /usage_alerts/:id refuses an empty body, a result that breaks the creation rules, and an unknown alert, and changes nothing", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const capped = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					stop_at_limit: true,
				});
				const percent = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				const unlimited = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					thresholds: [{ type: "UNITS", value: 3 }],
				});
				const cases: { name: string; id: string; body: unknown }[] = [
					{ name: "empty body", id: capped.id, body: {} },
					{
						name: "no limit under stop_at_limit",
						id: capped.id,
						body: { limit: null },
					},
					{
						name: "no threshold without stop_at_limit",
						id: percent.id,
						body: { thresholds: [] },
					},
					{
						name: "PERCENT threshold without a limit",
						id: percent.id,
						body: { limit: null },
					},
					{
						name: "stop_at_limit without a limit",
						id: unlimited.id,
						body: { stop_at_limit: true },
					},
					{ name: "limit of zero", id: capped.id, body: { limit: 0 } },
				];

				for (const { name, id, body } of cases) {
					const refused = await app.request<ErrorBody>(
						"PUT",
						`/usage_alerts/${id}`,
						body,
					);
					expect(
						[refused.status, refused.json.error.code],
						`${name}: ${JSON.stringify(refused.json)}`,
					).toEqual([400, "VALIDATION_ERROR"]);
				}
				const unknown = await app.request<ErrorBody>(
					"PUT",
					`/usage_alerts/ua_${uuidv7()}`,
					{ limit: 5 },
				);
				const listed = await app.request<AlertList>(
					"GET",
					`/usage_alerts?customer_id=${customer.id}`,
				);

				expect(unknown.status).toBe(404);
				expect(unknown.json.error.code).toBe("USAGE_ALERT_NOT_FOUND");
				expect(listed.json.data).toEqual([unlimited, percent, capped]);
			}, 120_000);

			test("raising the limit of a blocked alert accepts usage again, and ending stop_at_limit stops refusals, each with one customer state change", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 5,
					thresholds: [{ type: "PERCENT", value: 100 }],
					stop_at_limit: true,
				});
				await accepted(customer, meter, 5);
				const refused = await sendEvent(customer, meter, 1);
				const changesBefore = await stateChanges(customer.id);

				const raised = await app.request<UsageAlert>(
					"PUT",
					`/usage_alerts/${alert.id}`,
					{ limit: 8 },
				);
				const afterRaise = await sendEvent(customer, meter, 1);
				const changesAfterRaise = await stateChanges(customer.id);
				const raisedState = await stateOf(customer.id);
				const crossing = await sendEvent(customer, meter, 5);
				const ended = await app.request<UsageAlert>(
					"PUT",
					`/usage_alerts/${alert.id}`,
					{ stop_at_limit: false },
				);
				const afterEnd = await sendEvent(customer, meter, 5);
				const endedState = await stateOf(customer.id);

				expect(refused.status).toBe(409);
				expect(raised.status, JSON.stringify(raised.json)).toBe(200);
				expect(afterRaise.status, JSON.stringify(afterRaise.json)).toBe(201);
				expect(changesAfterRaise - changesBefore).toBe(1);
				expect(raisedState.usage_limits).toMatchObject([
					{ limit: 8, usage: 6, blocked: false },
				]);
				expect(crossing.status).toBe(409);
				expect(crossing.json.error).toMatchObject({
					code: "USAGE_LIMIT_REACHED",
					context: { limit: 8, usage: 6 },
				});
				expect(ended.status, JSON.stringify(ended.json)).toBe(200);
				expect(afterEnd.status, JSON.stringify(afterEnd.json)).toBe(201);
				expect(endedState.usage_limits).toMatchObject([
					{ limit: 8, usage: 11, blocked: false },
				]);
				expect((await stateChanges(customer.id)) - changesAfterRaise).toBe(1);
			}, 120_000);

			test("a threshold that fired in the period does not fire again after a change that keeps its units", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [
						{ type: "UNITS", value: 5 },
						{ type: "PERCENT", value: 50 },
					],
				});
				const fired = async () => {
					const found: string[] = [];
					for (const event of await thresholdEvents(alert.id)) {
						found.push(`${event.threshold.type}:${event.threshold.value}`);
					}
					return found.toSorted();
				};
				await accepted(customer, meter, 5);
				const atFive = await fired();
				const changesBefore = await stateChanges(customer.id);

				await app.request("PUT", `/usage_alerts/${alert.id}`, {
					channels: ["email"],
				});
				await accepted(customer, meter, 1);
				const afterChannels = await fired();
				await app.request("PUT", `/usage_alerts/${alert.id}`, { limit: 20 });
				await accepted(customer, meter, 1);
				const afterLimit = await fired();
				await accepted(customer, meter, 3);
				const atTen = await thresholdEvents(alert.id);

				expect(atFive).toEqual(["PERCENT:50", "UNITS:5"]);
				expect(afterChannels).toEqual(atFive);
				expect(afterLimit).toEqual(atFive);
				expect(atTen).toHaveLength(3);
				expect(atTen.at(-1)).toMatchObject({
					threshold: { type: "PERCENT", value: 50 },
					usage: 10,
					limit: 20,
				});
				expect(await stateChanges(customer.id)).toBe(changesBefore);
			}, 120_000);

			test("DELETE /usage_alerts/:id removes the alert, audits it, and answers 404 afterwards", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				const changesBefore = await stateChanges(customer.id);

				const deleted = await app.request(
					"DELETE",
					`/usage_alerts/${alert.id}`,
				);
				const retrieved = await app.request<ErrorBody>(
					"GET",
					`/usage_alerts/${alert.id}`,
				);
				const deletedAgain = await app.request<ErrorBody>(
					"DELETE",
					`/usage_alerts/${alert.id}`,
				);
				const listed = await app.request<AlertList>(
					"GET",
					`/usage_alerts?customer_id=${customer.id}`,
				);

				expect(deleted.status, JSON.stringify(deleted.json)).toBe(200);
				expect(deleted.json).toEqual({
					id: alert.id,
					object: "usage_alert",
					deleted: true,
				});
				expect(retrieved.status).toBe(404);
				expect(retrieved.json.error.code).toBe("USAGE_ALERT_NOT_FOUND");
				expect(deletedAgain.status).toBe(404);
				expect(deletedAgain.json.error.code).toBe("USAGE_ALERT_NOT_FOUND");
				expect(listed.json.data).toEqual([]);
				expect(await alertRows(alert.id)).toBe(0);
				const { rows } = await app.database.pool.query<{ action: string }>(
					"select action from audit_logs where object_type = 'usage_alert' and object_id = $1 order by created_at, id",
					[stripPrefix(alert.id)],
				);
				expect(rows).toEqual([{ action: "CREATE" }, { action: "DELETE" }]);
				expect(await stateChanges(customer.id)).toBe(changesBefore);
			}, 120_000);

			test("deleting a stop_at_limit alert lets the meter accept usage again and reports a customer state change", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 5,
					stop_at_limit: true,
				});
				await accepted(customer, meter, 5);
				const refused = await sendEvent(customer, meter, 1);
				const blockedState = await stateOf(customer.id);
				const changesBefore = await stateChanges(customer.id);

				const deleted = await app.request(
					"DELETE",
					`/usage_alerts/${alert.id}`,
				);
				const afterDelete = await sendEvent(customer, meter, 1);
				const freeState = await stateOf(customer.id);

				expect(refused.status).toBe(409);
				expect(blockedState.usage_limits).toMatchObject([
					{ usage_alert_id: alert.id, blocked: true },
				]);
				expect(deleted.status).toBe(200);
				expect(afterDelete.status, JSON.stringify(afterDelete.json)).toBe(201);
				expect(freeState.usage_limits).toEqual([]);
				expect((await stateChanges(customer.id)) - changesBefore).toBe(1);
				expect(freeState.version).toBeGreaterThan(blockedState.version);
				expect(await storedEvents(customer.id, meter.event_name)).toEqual({
					events: 2,
					units: 6,
				});
			}, 120_000);
		});

		describe("usage_limits in the customer state", () => {
			test("lists each alert with a limit with its meter, period usage and blocked flag, and checkUsage follows blocked", async () => {
				const customer = await buyer();
				const capped = await seeds.seedMeter();
				const soft = await seeds.seedMeter();
				const unlimited = await seeds.seedMeter();
				const price = await seeds.seedTieredPrice(UsageAggregation.SUM);
				const { itemId } = await subscribedItem(customer, price.id);
				const cap = await createAlert({
					customer_id: customer.id,
					meter_id: capped.id,
					limit: 10,
					stop_at_limit: true,
				});
				const softAlert = await createAlert({
					customer_id: customer.id,
					meter_id: soft.id,
					limit: 20,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				await createAlert({
					customer_id: customer.id,
					meter_id: unlimited.id,
					thresholds: [{ type: "UNITS", value: 3 }],
				});
				const itemAlert = await createAlert({
					subscription_item_id: itemId,
					limit: 100,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				await accepted(customer, capped, 10);
				await accepted(customer, soft, 4);
				await report(itemId, 7);

				const state = await stateOf(customer.id);
				const byExternalId = await app.request<CustomerState>(
					"GET",
					`/customers/external/${customer.externalId}/state`,
				);

				const periodStart = unix("2030-01-01T00:00:00Z");
				expect(state.usage_limits).toEqual([
					{
						usage_alert_id: cap.id,
						meter_id: capped.id,
						meter_slug: capped.slug,
						subscription_item_id: null,
						limit: 10,
						usage: 10,
						period_start: periodStart,
						blocked: true,
					},
					{
						usage_alert_id: softAlert.id,
						meter_id: soft.id,
						meter_slug: soft.slug,
						subscription_item_id: null,
						limit: 20,
						usage: 4,
						period_start: periodStart,
						blocked: false,
					},
					{
						usage_alert_id: itemAlert.id,
						meter_id: null,
						meter_slug: null,
						subscription_item_id: itemId,
						limit: 100,
						usage: 7,
						period_start: periodStart,
						blocked: false,
					},
				]);
				expect(byExternalId.status).toBe(200);
				expect(byExternalId.json.usage_limits).toEqual(state.usage_limits);
				expect(checkUsage(state, capped.slug)).toMatchObject({
					allowed: false,
					limits: [{ usage_alert_id: cap.id }],
				});
				expect(checkUsage(state, soft.slug)).toMatchObject({ allowed: true });
				expect(checkUsage(state, unlimited.slug)).toEqual({
					allowed: true,
					limits: [],
				});
			}, 120_000);

			test("a customer with no alerts has an empty usage_limits list, and a deleted alert leaves it", async () => {
				const customer = await buyer();
				const meter = await seeds.seedMeter();
				const before = await stateOf(customer.id);
				const alert = await createAlert({
					customer_id: customer.id,
					meter_id: meter.id,
					limit: 10,
					thresholds: [{ type: "PERCENT", value: 50 }],
				});
				const during = await stateOf(customer.id);

				await app.request("DELETE", `/usage_alerts/${alert.id}`);
				const after = await stateOf(customer.id);

				expect(before.usage_limits).toEqual([]);
				expect(during.usage_limits).toMatchObject([
					{ usage_alert_id: alert.id, usage: 0, blocked: false },
				]);
				expect(after.usage_limits).toEqual([]);
			}, 120_000);
		});
	},
);
