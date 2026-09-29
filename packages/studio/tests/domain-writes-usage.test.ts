/**
 * The meter and usage event writes.
 *
 * The pure half pins the lane's own edges: the exact body, path and query
 * each write sends, and what each refuses before any callable or read.
 */
import { describe, expect, it } from "vitest";

import type { MeterSummary } from "../src/lanes/domain/contract";
import { StudioDomainError } from "../src/lanes/domain/errors";
import type { UsageCustomer } from "../src/lanes/domain/read";
import {
	createMeter,
	createUsageEvent,
	meterUsage,
	updateMeter,
} from "../src/lanes/domain/write";
import type {
	DomainWriteCallable,
	DomainWriteCallables,
	UsageCustomerOf,
} from "../src/lanes/domain/write";

const METER_ID = "mtr_0199a0a0-0000-7000-8000-000000000050";
const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000051";
const EVENT_ID = "uev_0199a0a0-0000-7000-8000-000000000052";
const NOW = new Date("2026-09-29T10:05:00.000Z");
const ADA: UsageCustomer = { name: "Ada Lovelace", externalId: "ada-ext" };

const METER_ANSWER = {
	id: METER_ID,
	object: "meter",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	metadata: {},
	created_at: 1_788_220_800,
	updated_at: null,
};
const METER_SUMMARY: MeterSummary = {
	id: METER_ID,
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
	active: true,
	createdAt: "2026-09-01T00:00:00.000Z",
};
const EVENT_ANSWER = {
	id: EVENT_ID,
	object: "meter_event",
	external_customer_id: "ada-ext",
	customer_id: CUSTOMER_ID,
	event_name: "api.call",
	properties: { quantity: 3 },
	idempotency_key: "studio-9c1d",
	timestamp: 1_790_676_000,
	created_at: 1_790_676_001,
};
const RECORD = {
	customerId: CUSTOMER_ID,
	eventName: "api.call",
	properties: { quantity: 3 },
	timestamp: "2026-09-29T10:00:00.000Z",
	idempotencyKey: "studio-9c1d",
};

const rejection = async (
	pending: Promise<unknown>,
): Promise<StudioDomainError> => {
	try {
		await pending;
	} catch (error) {
		if (error instanceof StudioDomainError) return error;
		throw error;
	}
	throw new Error("expected the write to reject, but it resolved");
};

const refuse: DomainWriteCallable = async () => {
	throw new Error("not under test here");
};

type Step =
	| "meters.create"
	| "meters.update"
	| "meters.usage"
	| "meterEvents.create"
	| "customer";

/**
 * A callable tree whose meter callables record each call in order and answer
 * from `answers`, and a customer reader that records its reads in the same
 * log. A step with no answer fails the case.
 */
const meterApi = (
	answers: Partial<Record<Exclude<Step, "customer">, DomainWriteCallable>>,
	customer: UsageCustomer | null = ADA,
) => {
	const calls: Array<{
		op: Step;
		context?: Parameters<DomainWriteCallable>[0];
	}> = [];
	const record =
		(op: Exclude<Step, "customer">): DomainWriteCallable =>
		async (context) => {
			calls.push({ op, context });
			const answer = answers[op];
			if (answer === undefined) throw new Error(`${op} was not expected`);
			return answer(context);
		};
	const api: DomainWriteCallables = {
		customers: { create: refuse, update: refuse, delete: refuse },
		webhookDeliveries: { replay: refuse },
		products: { create: refuse, update: refuse, delete: refuse },
		prices: {
			create: refuse,
			update: refuse,
			archive: refuse,
			tiers: { create: refuse },
		},
		discounts: { create: refuse, update: refuse, delete: refuse },
		invoices: {
			create: refuse,
			update: refuse,
			finalize: refuse,
			void: refuse,
			markUncollectible: refuse,
		},
		invoiceItems: {
			create: refuse,
			retrieve: refuse,
			update: refuse,
			delete: refuse,
		},
		subscriptions: {
			update: refuse,
			cancel: refuse,
			pause: refuse,
			resume: refuse,
		},
		checkout: { sessions: { create: refuse, expire: refuse } },
		meters: {
			create: record("meters.create"),
			update: record("meters.update"),
			usage: record("meters.usage"),
		},
		meterEvents: { create: record("meterEvents.create") },
	};
	const customerOf: UsageCustomerOf = async (customerId) => {
		calls.push({ op: "customer", context: { params: { id: customerId } } });
		return customer;
	};
	return {
		api,
		customerOf,
		calls,
		ops: () => calls.map((call) => call.op),
		sent: () => calls.find((call) => call.op !== "customer")?.context,
	};
};

describe("meter and usage event writes", () => {
	it("creates a meter with the sdk's field names, and no property for COUNT", async () => {
		const sum = meterApi({ "meters.create": async () => METER_ANSWER });
		expect(
			await createMeter(sum.api, {
				name: "API calls",
				slug: "api-calls",
				eventName: "api.call",
				aggregation: "SUM",
				aggregationProperty: "quantity",
			}),
		).toEqual(METER_SUMMARY);
		expect(sum.sent()).toEqual({
			body: {
				name: "API calls",
				slug: "api-calls",
				event_name: "api.call",
				aggregation: "SUM",
				aggregation_property: "quantity",
			},
		});

		const count = meterApi({
			"meters.create": async () => ({
				...METER_ANSWER,
				aggregation: "COUNT",
				aggregation_property: null,
			}),
		});
		await createMeter(count.api, {
			name: "Logins",
			slug: "logins",
			eventName: "auth.login",
			aggregation: "COUNT",
		});
		expect(count.sent()).toEqual({
			body: {
				name: "Logins",
				slug: "logins",
				event_name: "auth.login",
				aggregation: "COUNT",
			},
		});
	});

	it("updates by the path id and sends only the fields given", async () => {
		for (const patch of [
			{ name: "API requests" },
			{ active: false },
			{ name: "API requests", active: true },
		]) {
			const { api, sent } = meterApi({
				"meters.update": async () => METER_ANSWER,
			});
			await updateMeter(api, METER_ID, patch);
			expect(sent(), JSON.stringify(patch)).toEqual({
				params: { id: METER_ID },
				body: patch,
			});
		}
	});

	it("asks for usage with Date bounds and answers the figures with ISO bounds", async () => {
		const { api, sent } = meterApi({
			"meters.usage": async () => ({
				object: "meter_usage",
				meter_id: METER_ID,
				customer_id: CUSTOMER_ID,
				period_start: 1_788_220_800,
				period_end: 1_790_812_800,
				measured_usage: 12,
				available_credits: 5,
				billable_usage: 7,
			}),
		});
		expect(
			await meterUsage(api, METER_ID, {
				customer: CUSTOMER_ID,
				start: "2026-09-01T00:00:00.000Z",
				end: "2026-10-01T00:00:00.000Z",
			}),
		).toEqual({
			meterId: METER_ID,
			customerId: CUSTOMER_ID,
			periodStart: "2026-09-01T00:00:00.000Z",
			periodEnd: "2026-10-01T00:00:00.000Z",
			measured: 12,
			credited: 5,
			billable: 7,
		});
		// An in-process call skips the query schema's coercion: a string here
		// reaches the SDK's `toISOString` and throws.
		expect(sent()?.query?.period_start).toBeInstanceOf(Date);
		expect(sent()).toEqual({
			params: { id: METER_ID },
			query: {
				customer_id: CUSTOMER_ID,
				period_start: new Date("2026-09-01T00:00:00.000Z"),
				period_end: new Date("2026-10-01T00:00:00.000Z"),
			},
		});
	});

	it("records an event under the customer's external id with the form's key", async () => {
		const { api, customerOf, sent, ops } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		expect(await createUsageEvent(api, RECORD, customerOf, NOW)).toEqual({
			id: EVENT_ID,
			customerId: CUSTOMER_ID,
			customerName: "Ada Lovelace",
			externalCustomerId: "ada-ext",
			eventName: "api.call",
			properties: { quantity: 3 },
			timestamp: "2026-09-29T10:00:00.000Z",
			createdAt: "2026-09-29T10:00:01.000Z",
		});
		expect(ops()).toEqual(["customer", "meterEvents.create"]);
		expect(sent()).toEqual({
			body: {
				external_customer_id: "ada-ext",
				event_name: "api.call",
				properties: { quantity: 3 },
				idempotency_key: "studio-9c1d",
				timestamp: new Date("2026-09-29T10:00:00.000Z"),
			},
		});
	});

	it("stamps an event without a timestamp with the lane's clock, as a Date", async () => {
		const { api, customerOf, sent } = meterApi({
			"meterEvents.create": async () => EVENT_ANSWER,
		});
		const { timestamp: _timestamp, ...untimed } = RECORD;
		await createUsageEvent(api, untimed, customerOf, NOW);
		expect(sent()?.body).toMatchObject({ timestamp: NOW });
	});

	it("refuses a customer without an external id, or no customer, before the sdk", async () => {
		const bare = meterApi({}, { name: "Grace Hopper", externalId: null });
		expect(
			(
				await rejection(
					createUsageEvent(bare.api, RECORD, bare.customerOf, NOW),
				)
			).code,
		).toBe("customer_has_no_external_id");
		expect(bare.ops()).toEqual(["customer"]);

		const gone = meterApi({}, null);
		expect(
			(
				await rejection(
					createUsageEvent(gone.api, RECORD, gone.customerOf, NOW),
				)
			).code,
		).toBe("invalid_input");
		expect(gone.ops()).toEqual(["customer"]);
	});

	it("refuses a bad body and a malformed id before any callable or read", async () => {
		const { api, customerOf, calls } = meterApi({});
		// Thunks, so each call starts only when its case is awaited and no
		// rejection sits unhandled while an earlier case runs.
		const refused: Array<[string, () => Promise<unknown>, string]> = [
			[
				"COUNT with a property",
				() =>
					createMeter(api, {
						name: "Logins",
						slug: "logins",
						eventName: "auth.login",
						aggregation: "COUNT",
						aggregationProperty: "n",
					}),
				"invalid_input",
			],
			["empty patch", () => updateMeter(api, METER_ID, {}), "invalid_input"],
			[
				"billing term in the patch",
				() => updateMeter(api, METER_ID, { eventName: "api.request" }),
				"invalid_input",
			],
			[
				"malformed id on update",
				() => updateMeter(api, "mtr_nope", { name: "x" }),
				"unknown_meter",
			],
			[
				"malformed id on usage",
				() =>
					meterUsage(api, "mtr_nope", {
						customer: CUSTOMER_ID,
						start: "2026-09-01T00:00:00.000Z",
						end: "2026-10-01T00:00:00.000Z",
					}),
				"unknown_meter",
			],
			[
				"blank key",
				() =>
					createUsageEvent(
						api,
						{ ...RECORD, idempotencyKey: " " },
						customerOf,
						NOW,
					),
				"invalid_input",
			],
		];
		for (const [label, run, code] of refused) {
			expect((await rejection(run())).code, label).toBe(code);
		}
		expect(calls).toEqual([]);
	});
});
