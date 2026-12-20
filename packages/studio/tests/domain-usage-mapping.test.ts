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
	DomainWhere,
	SdkCustomer,
	SdkMeter,
	SdkProduct,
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

const CUSTOMER_ID = "cus_0199a0a0-0000-7000-8000-000000000042";
const EVENT: SdkUsageEvent = {
	id: "uev_0199a0a0-0000-7000-8000-000000000041",
	external_customer_id: "ada-ext",
	customer_id: CUSTOMER_ID,
	event_name: "api.call",
	properties: { quantity: 3, region: "ke", tags: ["a"], billable: true },
	idempotency_key: "k1",
	timestamp: CREATED + 30,
	created_at: CREATED + 31,
};
const ADA: SdkCustomer = {
	id: CUSTOMER_ID,
	email: "ada@example.com",
	phone_number: null,
	first_name: "Ada",
	last_name: "Lovelace",
	external_id: "ada-ext",
	created_at: CREATED,
};
const PRODUCT_ID = "prod_0199a0a0-0000-7000-8000-00000000000c";
const API_PRODUCT: SdkProduct = {
	id: PRODUCT_ID,
	name: "API",
	description: null,
	type: null,
	images: [],
	active: true,
	metadata: null,
	marketing_features: null,
	package_dimensions: null,
	shippable: false,
	url: null,
	default_price: null,
	created_at: CREATED,
	updated_at: null,
};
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

type StubUsageEventRow = {
	created_at: Date;
	properties?: { region: string };
	canceled_at?: Date | null;
};

type StubContextParts = {
	adapter?: {
		countBy?: DomainContext["adapter"]["countBy"];
		findMany?: (query: {
			model: string;
			where?: DomainWhere[];
			limit?: number;
			sortBy?: { field: string; direction: "asc" | "desc" };
		}) => Promise<Array<StubUsageEventRow | typeof priceRow>>;
	};
	internalAdapter?: Partial<DomainContext["internalAdapter"]>;
};

const stubContext = (parts: StubContextParts): DomainContext => {
	// SAFETY: Usage mapping tests only call the stubbed adapter methods supplied in parts.adapter.
	const adapter: DomainContext["adapter"] = Object.assign(
		{} as DomainContext["adapter"],
		parts.adapter,
	);
	// SAFETY: Usage mapping tests only call the stubbed internalAdapter methods supplied in parts.internalAdapter.
	const internalAdapter: DomainContext["internalAdapter"] = Object.assign(
		{} as DomainContext["internalAdapter"],
		parts.internalAdapter,
	);
	// SAFETY: Usage mapping tests do not access paymentRegistry or unstubbed adapter methods.
	return Object.assign({} as DomainContext, {
		adapter,
		internalAdapter,
	} satisfies Partial<DomainContext>);
};

describe("readMeters", () => {
	const NOW = new Date("2023-11-15T00:00:00.000Z");
	const LAST_EVENT = new Date("2023-11-14T23:00:00.000Z");
	const meterContext = (events: StubUsageEventRow[]) => {
		const listed: unknown[][] = [];
		const counted: unknown[] = [];
		const ctx = stubContext({
			adapter: {
				countBy: async (data) => {
					counted.push(data);
					return data.model === "prices"
						? [{ key: METER.id.slice(4), count: 2 }]
						: [{ key: "api.call", count: 7 }];
				},
				findMany: async () => events,
			},
			internalAdapter: {
				listMeters: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [METER], has_more: true };
				},
			},
		});
		return { ctx, listed, counted };
	};

	it("hands both filters and the cursor to the finder and keeps its verdict on more", async () => {
		const { ctx, listed } = meterContext([{ created_at: LAST_EVENT }]);
		expect(
			await readMeters(
				ctx,
				{
					limit: 50,
					endingBefore: METER.id,
					active: false,
					eventName: "api.call",
					order: "asc",
				},
				NOW,
			),
		).toEqual({
			data: [
				{
					...toMeterSummary(METER),
					priceCount: 2,
					events24h: 7,
					lastEventAt: LAST_EVENT.toISOString(),
				},
			],
			hasMore: true,
		});
		await readMeters(ctx, { limit: 25 }, NOW);
		expect(listed).toEqual([
			[
				50,
				undefined,
				METER.id,
				{ active: false, event_name: "api.call" },
				"asc",
			],
			[25, undefined, undefined, {}, undefined],
		]);
	});

	it("counts live events of the last 24 hours and the active prices of each meter", async () => {
		const { ctx, counted } = meterContext([]);
		const page = await readMeters(ctx, { limit: 25 }, NOW);
		expect(page.data[0]).toMatchObject({ lastEventAt: null });
		expect(counted).toEqual([
			{
				model: "prices",
				groupBy: "meter_id",
				where: [
					{ field: "meter_id", value: [METER.id.slice(4)], operator: "in" },
					{ field: "archived_at", value: null },
				],
			},
			{
				model: "usage_events",
				groupBy: "name",
				where: [
					{ field: "name", value: "api.call" },
					{
						field: "created_at",
						value: new Date("2023-11-14T00:00:00.000Z"),
						operator: "gte",
					},
					{ field: "canceled_at", value: null },
				],
			},
		]);
	});

	it("counts only the events a filtered meter accepts", async () => {
		const filtered = { ...METER, filter: { region: "ke" } };
		const ctx = stubContext({
			adapter: {
				countBy: async () => [],
				findMany: async () => [
					{
						properties: { region: "ke" },
						created_at: LAST_EVENT,
						canceled_at: null,
					},
					{
						properties: { region: "ug" },
						created_at: LAST_EVENT,
						canceled_at: null,
					},
					{
						properties: { region: "ke" },
						created_at: LAST_EVENT,
						canceled_at: new Date(LAST_EVENT),
					},
				],
			},
			internalAdapter: {
				listMeters: async () => ({ data: [filtered], has_more: false }),
			},
		});
		const page = await readMeters(ctx, { limit: 25 }, NOW);
		expect(page.data[0]).toMatchObject({
			events24h: 1,
			lastEventAt: LAST_EVENT.toISOString(),
		});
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
		const ctx = stubContext({
			internalAdapter: {
				listUsageEvents: async (...args: unknown[]) => {
					listed.push(args);
					return { data: [EVENT, EVENT, orphan], has_more: false };
				},
				listMeters: async () => ({ data: [METER], has_more: false }),
				findCustomersByIds: async (ids: string[]) => {
					customerReads.push(ids);
					return [ADA];
				},
			},
		});
		const page = await readUsageEvents(ctx, {
			limit: 25,
			customer: EVENT.customer_id ?? "",
			eventName: "api.call",
			order: "asc",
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
				"asc",
			],
		]);
		expect(customerReads).toEqual([[EVENT.customer_id?.slice(4)]]);
		expect(page.data.map((row) => row.customerName)).toEqual([
			"Ada Lovelace",
			"Ada Lovelace",
			null,
		]);
		expect(page.data.map((row) => row.status)).toEqual([
			"accepted",
			"accepted",
			"unknown_customer",
		]);
		expect(page.data[0]).toMatchObject({
			idempotencyKey: "k1",
			meters: [{ id: METER.id, name: "API calls", active: true }],
		});
		expect(page.hasMore).toBe(false);
	});

	it("marks canceled events, events no meter accepts, and events whose properties miss a meter filter", async () => {
		const canceled = {
			...EVENT,
			id: "uev_0199a0a0-0000-7000-8000-000000000044",
			canceled_at: CREATED + 40,
		};
		const stray = {
			...EVENT,
			id: "uev_0199a0a0-0000-7000-8000-000000000045",
			event_name: "unmetered",
		};
		const filtered = {
			...EVENT,
			id: "uev_0199a0a0-0000-7000-8000-000000000046",
			event_name: "filtered",
			properties: { region: "ug" },
		};
		const ctx = stubContext({
			internalAdapter: {
				listUsageEvents: async () => ({
					data: [canceled, stray, filtered],
					has_more: false,
				}),
				listMeters: async (_limit, _after, _before, where) => ({
					data:
						where?.event_name === "api.call"
							? [METER]
							: where?.event_name === "filtered"
								? [
										{
											...METER,
											event_name: "filtered",
											filter: { region: "ke" },
										},
									]
								: [],
					has_more: false,
				}),
				findCustomersByIds: async () => [ADA],
			},
		});
		const page = await readUsageEvents(ctx, { limit: 25 });
		expect(page.data.map((row) => [row.status, row.meters.length])).toEqual([
			["canceled", 1],
			["no_meter", 0],
			["no_meter", 0],
		]);
	});
});

describe("readMeterDetail", () => {
	const detailContext = (meter: SdkMeter | null) => {
		const reads: unknown[][] = [];
		const ctx = stubContext({
			adapter: {
				findMany: async (query) => {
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
					return { data: [EVENT], has_more: false };
				},
				findProductsByIds: async (ids: string[]) => {
					reads.push(["products", ids]);
					return [API_PRODUCT];
				},
				findCustomersByIds: async (ids: string[]) => {
					reads.push(["customers", ids]);
					return [ADA];
				},
			},
		});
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
			["events", 100, undefined, undefined, { event_name: "api.call" }],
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
			recentEvents: [
				{ ...toUsageEventSummary(EVENT, "Ada Lovelace"), status: "counted" },
			],
			rejectedEvents: [],
			rejectedCount: 0,
			scannedCount: 1,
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
