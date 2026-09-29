/**
 * The usage lane's own decisions, pure: the shapes it maps, the reads each
 * surface makes, and which lane code each SDK refusal becomes.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	DOMAIN_ERROR_STATUS,
	toMeterDomainError,
} from "../src/lanes/domain/errors";
import {
	readMeterDetail,
	readMeters,
	readUsageEvents,
	toMeterSummary,
	toUsageEventSummary,
} from "../src/lanes/domain/read";
import type {
	DomainContext,
	SdkMeter,
	SdkUsageEvent,
} from "../src/lanes/domain/read";

const CREATED = 1_700_000_000;
const METER: SdkMeter = {
	id: "mtr_0199a0a0-0000-7000-8000-000000000040",
	name: "API calls",
	slug: "api-calls",
	event_name: "api.call",
	filter: null,
	aggregation: "SUM",
	aggregation_property: "quantity",
	active: true,
	created_at: CREATED,
	updated_at: CREATED + 60,
};

describe("toMeterSummary", () => {
	it("carries the property and status and turns seconds into ISO strings", () => {
		expect(toMeterSummary(METER)).toEqual({
			id: METER.id,
			name: "API calls",
			slug: "api-calls",
			eventName: "api.call",
			aggregation: "SUM",
			aggregationProperty: "quantity",
			active: true,
			createdAt: "2023-11-14T22:13:20.000Z",
		});
	});
});

/** An `ApiError` as a callable rejects with it, one link deep. */
const refusal = (
	statusCode: number,
	errorCode: string,
	message: string,
): Error =>
	Object.assign(new Error(message), {
		name: "ENDPOINT_ERROR",
		cause: Object.assign(new Error(message), { statusCode, errorCode }),
	});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("toMeterDomainError", () => {
	it("re-codes each meter refusal, keeps the api's sentence and answers its status", () => {
		const cases: Array<[number, string, string, number]> = [
			[404, "METER_NOT_FOUND", "unknown_meter", 404],
			[404, "CUSTOMER_NOT_FOUND", "invalid_input", 400],
			[400, "NO_ACTIVE_METER", "invalid_input", 400],
			[400, "INVALID_METER_PROPERTY", "invalid_input", 400],
			[400, "VALIDATION_ERROR", "invalid_input", 400],
		];
		for (const [status, sdkCode, laneCode, answered] of cases) {
			const error = toMeterDomainError(
				refusal(status, sdkCode, `sentence for ${sdkCode}`),
			);
			expect(error.code, sdkCode).toBe(laneCode);
			expect(error.message, sdkCode).toBe(`sentence for ${sdkCode}`);
			expect(DOMAIN_ERROR_STATUS[error.code], sdkCode).toBe(answered);
		}
	});
	it("leaves a failure it does not know to the shared translation", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(toMeterDomainError(new Error("connection reset")).code).toBe(
			"write_failed",
		);
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
	it("answers an uncoded failure of the usage read as unavailable, not as a failed write", () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		expect(
			toMeterDomainError(new Error("connection reset"), "domain_unavailable")
				.code,
		).toBe("domain_unavailable");
		expect(
			toMeterDomainError(
				refusal(404, "METER_NOT_FOUND", "no such meter"),
				"domain_unavailable",
			).code,
		).toBe("unknown_meter");
		expect(log).toHaveBeenCalledWith("studio domain lane: connection reset");
	});
});

const EVENT: SdkUsageEvent = {
	id: "uev_0199a0a0-0000-7000-8000-000000000041",
	external_customer_id: "ada-ext",
	customer_id: "cus_0199a0a0-0000-7000-8000-000000000042",
	event_name: "api.call",
	properties: { quantity: 3, region: "ke", tags: ["a"], billable: true },
	idempotency_key: "k1",
	timestamp: CREATED + 30,
	created_at: CREATED + 31,
};
const ADA = {
	id: EVENT.customer_id,
	email: "ada@example.com",
	phone_number: null,
	first_name: "Ada",
	last_name: "Lovelace",
	external_id: "ada-ext",
	created_at: CREATED,
};
const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-00000000000c";
const priceRow = {
	id: "0199a0a0-0000-7000-8000-00000000000d",
	product_id: PRODUCT_ID.slice(5),
	unit_amount: 0,
	currency: "KES",
	type: "METERED",
	model: "PER_UNIT",
	billing_interval: "MONTH",
	billing_interval_count: 1,
	active: true,
	archived_at: null,
	created_at: new Date(CREATED * 1000),
};

describe("toUsageEventSummary", () => {
	it("keeps strings and numbers and writes any other property as its JSON", () => {
		expect(toUsageEventSummary(EVENT, "Ada Lovelace")).toEqual({
			id: EVENT.id,
			customerId: EVENT.customer_id,
			customerName: "Ada Lovelace",
			externalCustomerId: "ada-ext",
			eventName: "api.call",
			properties: {
				quantity: 3,
				region: "ke",
				tags: '["a"]',
				billable: "true",
			},
			timestamp: "2023-11-14T22:13:50.000Z",
			createdAt: "2023-11-14T22:13:51.000Z",
		});
	});
});

describe("readMeters", () => {
	it("hands both filters and the cursor to the finder and keeps its verdict on more", async () => {
		const listed: unknown[][] = [];
		// SAFETY: readMeters reaches only this member.
		const ctx = {
			internalAdapter: {
				listMeters: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [METER], has_more: true };
				},
			},
		} as unknown as DomainContext;
		expect(
			await readMeters(ctx, {
				limit: 50,
				endingBefore: METER.id,
				active: false,
				eventName: "api.call",
			}),
		).toEqual({ data: [toMeterSummary(METER)], hasMore: true });
		await readMeters(ctx, { limit: 25 });
		expect(listed).toEqual([
			[50, undefined, METER.id, { active: false, event_name: "api.call" }],
			[25, undefined, undefined, {}],
		]);
	});
});

describe("readUsageEvents", () => {
	it("turns the window into Date bounds and names each customer once a page", async () => {
		const listed: unknown[][] = [];
		const customerReads: unknown[] = [];
		const orphan = {
			...EVENT,
			id: "uev_0199a0a0-0000-7000-8000-000000000043",
			customer_id: null,
		};
		// SAFETY: readUsageEvents reaches only these members.
		const ctx = {
			internalAdapter: {
				listUsageEvents: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [EVENT, EVENT, orphan], has_more: false };
				},
				findCustomersByIds: async (ids: string[]) => {
					customerReads.push(ids);
					return [ADA];
				},
			},
		} as unknown as DomainContext;
		const page = await readUsageEvents(ctx, {
			limit: 25,
			customer: EVENT.customer_id ?? "",
			eventName: "api.call",
			from: "2026-09-01T00:00:00.000Z",
			to: "2026-09-30T00:00:00.000Z",
		});
		expect(listed).toEqual([
			[
				25,
				undefined,
				undefined,
				{
					customer_id: EVENT.customer_id,
					event_name: "api.call",
					timestamp_gte: new Date("2026-09-01T00:00:00.000Z"),
					timestamp_lte: new Date("2026-09-30T00:00:00.000Z"),
				},
			],
		]);
		expect(customerReads).toEqual([[EVENT.customer_id?.slice(4)]]);
		expect(page.data.map((row) => row.customerName)).toEqual([
			"Ada Lovelace",
			"Ada Lovelace",
			null,
		]);
		expect(page.hasMore).toBe(false);
	});
});

describe("readMeterDetail", () => {
	const detailContext = (meter: SdkMeter | null) => {
		const reads: unknown[][] = [];
		// SAFETY: the detail reaches only these members.
		const ctx = {
			adapter: {
				findMany: async (query: {
					where: unknown;
					limit: number;
					sortBy: unknown;
				}) => {
					reads.push(["prices", query.where, query.limit, query.sortBy]);
					return [priceRow];
				},
			},
			internalAdapter: {
				findMeterById: async (id: string) => {
					reads.push(["meter", id]);
					return meter;
				},
				listUsageEvents: async (...args: unknown[]) => {
					reads.push(["events", ...args]);
					return { data: [EVENT], has_more: true };
				},
				findProductsByIds: async (ids: string[]) => {
					reads.push(["products", ids]);
					return [{ id: PRODUCT_ID, name: "API", default_price: null }];
				},
				findCustomersByIds: async (ids: string[]) => {
					reads.push(["customers", ids]);
					return [ADA];
				},
			},
		} as unknown as DomainContext;
		return { ctx, reads };
	};

	it("reads the meter, its prices by meter_id, and its newest events by event name", async () => {
		const { ctx, reads } = detailContext(METER);
		const detail = await readMeterDetail(ctx, METER.id);
		expect(reads).toEqual([
			["meter", METER.id.slice(4)],
			[
				"prices",
				[{ field: "meter_id", value: METER.id.slice(4) }],
				100,
				{ field: "id", direction: "desc" },
			],
			["events", 10, undefined, undefined, { event_name: "api.call" }],
			["products", [PRODUCT_ID]],
			["customers", [EVENT.customer_id?.slice(4)]],
		]);
		expect(detail).toEqual({
			meter: toMeterSummary(METER),
			filter: null,
			updatedAt: "2023-11-14T22:14:20.000Z",
			prices: [
				{
					id: "price_0199a0a0-0000-7000-8000-00000000000d",
					productId: PRODUCT_ID,
					unitAmount: 0,
					currency: "KES",
					type: "METERED",
					model: "PER_UNIT",
					billingInterval: "MONTH",
					billingIntervalCount: 1,
					active: true,
					archivedAt: null,
					isDefault: false,
					createdAt: "2023-11-14T22:13:20.000Z",
					productName: "API",
				},
			],
			recentEvents: [toUsageEventSummary(EVENT, "Ada Lovelace")],
		});
	});
	it("answers unknown_meter for a malformed id before any read, and for a missing one", async () => {
		const malformed = detailContext(METER);
		await expect(
			readMeterDetail(malformed.ctx, "mtr_nope"),
		).rejects.toMatchObject({ code: "unknown_meter" });
		expect(malformed.reads).toEqual([]);

		const missing = detailContext(null);
		await expect(readMeterDetail(missing.ctx, METER.id)).rejects.toMatchObject({
			code: "unknown_meter",
		});
		expect(missing.reads).toEqual([["meter", METER.id.slice(4)]]);
	});
});
