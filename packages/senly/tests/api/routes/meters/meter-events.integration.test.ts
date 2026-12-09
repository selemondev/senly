import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import { UsageAggregation } from "@senly/shared";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createMeterEvent,
	getMeterUsage,
	listMeters,
} from "@/core/api/routes/meters/index";
import type {
	MeterListResponse,
	MeterUsageResponse,
	UsageEventResponse,
} from "@/core/schemas";
import { meterCreateSchema, meterUpdateSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type EventPropertyValue =
	| string
	| number
	| boolean
	| null
	| undefined
	| EventPropertyValue[]
	| { [key: string]: EventPropertyValue };

interface MeterEventBody {
	external_customer_id: string;
	event_name: string;
	properties?: Record<string, EventPropertyValue>;
	idempotency_key: string;
	timestamp?: string;
}

const expectApiError = async <T>(
	operation: () => Promise<T>,
): Promise<ApiError> => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		if (!(cause instanceof ApiError)) {
			throw new Error("Expected ApiError");
		}
		return cause;
	}
	throw new Error("Expected ApiError");
};

describe.skipIf(skip !== null)("meter events (real PostgreSQL)", () => {
	let kit: TestDatabase;
	let context: PaymentContext;

	beforeAll(async () => {
		kit = await createTestDatabase();
		context = partialFake<PaymentContext & { requestId: string }>({
			options: { version: "2026-11-26" },
			version: "2026-11-26",
			appName: "test",
			baseURL: "https://merchant.example.com",
			tunnelURL: "",
			adapter: kit.adapter,
			internalAdapter: kit.internalAdapter,
			runtimeEvents: { emit: <T>(value: T) => value },
			requestId: "meter-events-test",
			plugins: [],
			pluginEvents: {},
			logger: {
				info: () => {},
				warn: () => {},
				error: () => {},
			},
		});
	}, 120_000);

	afterAll(async () => {
		await kit?.teardown();
	});

	const sendMeterEvent = async (body: MeterEventBody): Promise<Response> => {
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const endpoint = createMeterEvent(rateLimiters) as DirectEndpoint;
		const response = await endpoint({ body, context, asResponse: true });
		if (!(response instanceof Response)) {
			throw new Error("Expected Response");
		}
		return response;
	};

	const recordEvent = async (
		body: MeterEventBody,
	): Promise<UsageEventResponse> => {
		const response = await sendMeterEvent(body);
		// SAFETY: createMeterEvent returns a JSON body matching UsageEventResponse.
		return (await response.json()) as UsageEventResponse;
	};

	let seq = 0;
	const seedMeter = async (
		eventName: string,
		active: boolean,
		filter?: Record<string, string>,
	) => {
		seq += 1;
		return kit.internalAdapter.createMeter(
			meterCreateSchema.parse({
				name: `API calls ${seq}`,
				slug: `api_calls_${Date.now()}_${seq}`,
				event_name: eventName,
				aggregation: UsageAggregation.SUM,
				aggregation_property: "quantity",
				active,
				filter,
			}),
		);
	};
	const seedCustomer = async () => {
		seq += 1;
		const externalId = `user_${randomUUID()}`;
		await kit.internalAdapter.createCustomer({
			email: `usage-${Date.now()}-${seq}@example.com`,
			first_name: "Achieng",
			phone_number: `+2547${String(seq).padStart(8, "0")}`,
			external_id: externalId,
		});
		return externalId;
	};
	const eventBody = (externalId: string, eventName: string) => ({
		external_customer_id: externalId,
		event_name: eventName,
		properties: { quantity: 3 },
		idempotency_key: `usage-${randomUUID()}`,
	});

	test("an event without a timestamp is recorded at the current time", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = eventBody(externalId, eventName);
		const before = Date.now();

		const response = await sendMeterEvent(body);
		const stored = await kit.adapter.findOne({
			model: "usage_events",
			where: [{ field: "idempotency_key", value: body.idempotency_key }],
		});

		expect(response.status).toBe(201);
		expect(stored?.timestamp.getTime()).toBeGreaterThanOrEqual(before - 1000);
		expect(stored?.timestamp.getTime()).toBeLessThanOrEqual(Date.now());
	});

	test("an unknown external customer id is a coded 404", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);

		const error = await expectApiError(() =>
			recordEvent(eventBody(`user_${randomUUID()}`, eventName)),
		);

		expect(error.errorCode).toBe("CUSTOMER_NOT_FOUND");
		expect(error.statusCode).toBe(404);
	});

	test("an event no active meter accepts is a coded 400", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, false);
		const externalId = await seedCustomer();

		const error = await expectApiError(() =>
			recordEvent(eventBody(externalId, eventName)),
		);

		expect(error.errorCode).toBe("NO_ACTIVE_METER");
		expect(error.statusCode).toBe(400);
	});

	test("a replay answers the stored event after its meter retires", async () => {
		const eventName = `api.call.${randomUUID()}`;
		const meter = await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = eventBody(externalId, eventName);

		const first = await recordEvent(body);
		await kit.internalAdapter.updateMeter(
			meter.id,
			meterUpdateSchema.parse({ active: false }),
		);
		const replay = await recordEvent(body);

		expect(first.id).toMatch(/^uev_/);
		expect(replay.id).toBe(first.id);
	});

	const storedEventCount = (idempotencyKey: string) =>
		kit.adapter.count({
			model: "usage_events",
			where: [{ field: "idempotency_key", value: idempotencyKey }],
		});

	test.each([
		["fractional", { quantity: 1.5 }],
		["negative", { quantity: -1 }],
		["text", { quantity: "ten" }],
		["missing", { region: "eu" }],
	])(
		"a %s meter property is a coded 400 and stores nothing",
		async (_, properties) => {
			const eventName = `api.call.${randomUUID()}`;
			await seedMeter(eventName, true);
			const externalId = await seedCustomer();
			const body = { ...eventBody(externalId, eventName), properties };

			const error = await expectApiError(() => recordEvent(body));

			expect(error.errorCode).toBe("INVALID_METER_PROPERTY");
			expect(error.statusCode).toBe(400);
			expect(error.message).toContain("'quantity'");
			await expect(storedEventCount(body.idempotency_key)).resolves.toBe(0);
		},
	);

	test("a non-negative integer meter property is stored", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = {
			...eventBody(externalId, eventName),
			properties: { quantity: 0 },
		};

		const event = await recordEvent(body);

		expect(event.id).toMatch(/^uev_/);
		await expect(storedEventCount(body.idempotency_key)).resolves.toBe(1);
	});

	test("only meters whose filter matches the event check its property", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true, { kind: "storage" });
		await seedMeter(eventName, true, { kind: "api" });
		const externalId = await seedCustomer();

		const matching = await recordEvent({
			...eventBody(externalId, eventName),
			properties: { kind: "api", quantity: 2 },
		});
		const error = await expectApiError(() =>
			recordEvent({
				...eventBody(externalId, eventName),
				properties: { kind: "storage", quantity: 2.5 },
			}),
		);

		expect(matching.id).toMatch(/^uev_/);
		expect(error.errorCode).toBe("INVALID_METER_PROPERTY");
	});

	test("a replay with a different meter property is a coded 422 and keeps the stored event", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = eventBody(externalId, eventName);

		await recordEvent(body);
		const error = await expectApiError(() =>
			recordEvent({ ...body, properties: { quantity: -1 } }),
		);

		expect(error.errorCode).toBe("IDEMPOTENCY_KEY_REUSE");
		expect(error.statusCode).toBe(422);
		await expect(storedEventCount(body.idempotency_key)).resolves.toBe(1);
	});

	test("a replay with the same body and timestamp answers the stored event", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		const body = {
			...eventBody(externalId, eventName),
			timestamp: new Date(Date.now() - 60_000).toISOString(),
		};

		const first = await recordEvent(body);
		const replay = await recordEvent(body);

		expect(replay).toEqual(first);
	});

	test.each([
		["omitted properties", undefined],
		["empty properties", {}],
		["extra keys in any order", { region: "eu", quantity: 3, tier: "b" }],
		["a string next to the property", { quantity: 3, note: "5" }],
		["nested values and null", { quantity: 3, meta: { a: null, b: [1, "x"] } }],
	])(
		"a first send with %s answers 201 and a replay answers the stored event",
		async (_, properties) => {
			const eventName = `api.call.${randomUUID()}`;
			await seedMeter(eventName, true);
			const externalId = await seedCustomer();
			const body: MeterEventBody = eventBody(externalId, eventName);
			if (properties === undefined) {
				delete body.properties;
			} else {
				body.properties = properties;
			}
			if (properties === undefined || !("quantity" in properties)) {
				await kit.pool.query(
					"update meters set aggregation = 'COUNT', aggregation_property = null where event_name = $1",
					[eventName],
				);
			}

			const first = await sendMeterEvent(body);
			// SAFETY: createMeterEvent returns a JSON body matching UsageEventResponse.
			const firstBody = (await first.json()) as UsageEventResponse;
			const replay = await recordEvent(body);

			expect(first.status, JSON.stringify(firstBody)).toBe(201);
			expect(replay).toEqual(firstBody);
			await expect(storedEventCount(body.idempotency_key)).resolves.toBe(1);
		},
	);

	const usageOverHttp = async (
		meterId: string,
		customerId: string,
	): Promise<MeterUsageResponse> => {
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const endpoint = getMeterUsage(rateLimiters) as DirectEndpoint;
		const response = await endpoint({
			params: { id: meterId },
			query: {
				customer_id: customerId,
				period_start: new Date(Date.now() - 3_600_000).toISOString(),
				period_end: new Date(Date.now() + 3_600_000).toISOString(),
			},
			context,
			asResponse: true,
		});
		if (!(response instanceof Response)) {
			throw new Error("Expected Response");
		}
		// SAFETY: getMeterUsage returns a JSON body matching MeterUsageResponse.
		return (await response.json()) as MeterUsageResponse;
	};

	test.each([
		[UsageAggregation.SUM, 13],
		[UsageAggregation.MAX, 7],
		[UsageAggregation.LAST_DURING_PERIOD, 2],
		[UsageAggregation.LAST_EVER, 2],
	])(
		"%s usage skips older events without a numeric property",
		async (aggregation, expected) => {
			const eventName = `api.call.${randomUUID()}`;
			seq += 1;
			const counter = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Calls ${seq}`,
					slug: `calls_${Date.now()}_${seq}`,
					event_name: eventName,
					aggregation: UsageAggregation.COUNT,
				}),
			);
			const externalId = await seedCustomer();
			for (const properties of [{ region: "eu" }, { tokens: "ten" }]) {
				await recordEvent({ ...eventBody(externalId, eventName), properties });
			}
			seq += 1;
			const tokens = await kit.internalAdapter.createMeter(
				meterCreateSchema.parse({
					name: `Tokens ${seq}`,
					slug: `tokens_${Date.now()}_${seq}`,
					event_name: eventName,
					aggregation,
					aggregation_property: "tokens",
				}),
			);
			let customerId = "";
			for (const value of [4, 7, 2]) {
				const event = await recordEvent({
					...eventBody(externalId, eventName),
					properties: { tokens: value },
				});
				if (!event.customer_id) {
					throw new Error("Expected customer_id on recorded event");
				}
				customerId = event.customer_id;
			}

			const usage = await usageOverHttp(tokens.id, customerId);
			const count = await usageOverHttp(counter.id, customerId);

			expect(usage.measured_usage).toBe(expected);
			expect(count.measured_usage).toBe(5);
		},
	);

	const listOverHttp = async (
		query: Record<string, string>,
	): Promise<MeterListResponse> => {
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const endpoint = listMeters(rateLimiters) as DirectEndpoint;
		const response = await endpoint({ query, context, asResponse: true });
		if (!(response instanceof Response)) {
			throw new Error("Expected Response");
		}
		// SAFETY: listMeters returns a JSON body matching MeterListResponse.
		return (await response.json()) as MeterListResponse;
	};

	test("active=false over HTTP lists only inactive meters", async () => {
		const eventName = `api.call.${randomUUID()}`;
		const live = await seedMeter(eventName, true);
		const retired = await seedMeter(eventName, false);

		const inactive = await listOverHttp({
			active: "false",
			event_name: eventName,
		});
		const active = await listOverHttp({
			active: "true",
			event_name: eventName,
		});

		expect(inactive.data.map((meter) => meter.id)).toEqual([retired.id]);
		expect(active.data.map((meter) => meter.id)).toEqual([live.id]);
	});

	test("an active value other than true or false is a coded 400", async () => {
		await expect(listOverHttp({ active: "yes" })).rejects.toMatchObject({
			statusCode: 400,
			body: {
				code: "VALIDATION_ERROR",
				message: "active must be true or false.",
			},
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test.for([
		{ timestamp: "2099-01-01T00:00:00.000Z", code: "TIMESTAMP_IN_FUTURE" },
		{ timestamp: "2030-01-01T00:05:00.001Z", code: "TIMESTAMP_IN_FUTURE" },
		{ timestamp: "2030-01-01T00:05:00.000Z", code: null },
		{ timestamp: "2029-11-27T00:00:00.000Z", code: null },
		{ timestamp: "2029-11-26T23:59:59.999Z", code: "TIMESTAMP_TOO_OLD" },
		{ timestamp: "1970-01-21T00:00:00.000Z", code: "TIMESTAMP_TOO_OLD" },
	])(
		"an event dated $timestamp at 2030-01-01T00:00:00Z is refused with $code",
		async ({ timestamp, code }) => {
			const eventName = `api.call.${randomUUID()}`;
			await seedMeter(eventName, true);
			const externalId = await seedCustomer();
			vi.useFakeTimers({ toFake: ["Date"] });
			vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
			const body = { ...eventBody(externalId, eventName), timestamp };

			let outcome:
				| { code: null; timestamp: number }
				| { code: string; status: number };
			try {
				const event = await recordEvent(body);
				outcome = { code: null, timestamp: event.timestamp };
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (!(cause instanceof ApiError)) throw error;
				outcome = { code: cause.errorCode, status: cause.statusCode };
			}
			const stored = await kit.adapter.findOne({
				model: "usage_events",
				where: [{ field: "idempotency_key", value: body.idempotency_key }],
			});

			expect(outcome).toEqual(
				code === null
					? { code, timestamp: Math.floor(Date.parse(timestamp) / 1000) }
					: { code, status: 400 },
			);
			expect(stored?.timestamp.toISOString() ?? null).toBe(
				code === null ? timestamp : null,
			);
		},
	);

	test("a stored event retried after its timestamp leaves the 35-day window replays instead of 400", async () => {
		const eventName = `api.call.${randomUUID()}`;
		await seedMeter(eventName, true);
		const externalId = await seedCustomer();
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
		const body = {
			...eventBody(externalId, eventName),
			timestamp: "2029-11-27T00:00:00.000Z",
		};
		const first = await recordEvent(body);
		vi.setSystemTime(new Date("2030-01-01T00:05:00.000Z"));

		let retried: UsageEventResponse | { code: string; status: number };
		try {
			retried = await recordEvent(body);
		} catch (error) {
			const cause = error instanceof EndpointError ? error.cause : error;
			if (!(cause instanceof ApiError)) throw error;
			retried = { code: cause.errorCode, status: cause.statusCode };
		}
		const stored = await kit.adapter.findMany({
			model: "usage_events",
			where: [{ field: "idempotency_key", value: body.idempotency_key }],
		});

		expect(retried).toEqual(first);
		expect(stored).toHaveLength(1);
	});
});
