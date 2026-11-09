import { describe, expect, it } from "vitest";

import {
	decodeMeterListQuery,
	decodeMeterUsageQuery,
	decodeUsageEventListQuery,
	encodeMeterListQuery,
	encodeMeterUsageQuery,
	encodeUsageEventListQuery,
	meterCreateInputSchema,
	meterUpdateInputSchema,
	usageEventCreateInputSchema,
	usageEventIdSchema,
} from "../src/lanes/domain/contract";

const METER_ID = "mtr_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_METER_ID = "mtr_fedcba98-7654-3210-fedc-ba9876543210";
const EVENT_ID = "uev_01234567-89ab-cdef-0123-456789abcdef";
const OTHER_EVENT_ID = "uev_fedcba98-7654-3210-fedc-ba9876543210";
const CUSTOMER_ID = "cus_01234567-89ab-cdef-0123-456789abcdef";
const SEPT = "2026-09-01T00:00:00.000Z";
const OCT = "2026-10-01T00:00:00.000Z";
const params = (query: string) => new URLSearchParams(query);

describe("usage event ids", () => {
	it("accepts uev_<uuid> and refuses another prefix or a bare uuid", () => {
		expect(usageEventIdSchema.safeParse(EVENT_ID).success).toBe(true);
		for (const id of [
			METER_ID,
			"01234567-89ab-cdef-0123-456789abcdef",
			"uev_nope",
		]) {
			expect(usageEventIdSchema.safeParse(id).success, id).toBe(false);
		}
	});
});

describe("meter list query", () => {
	it("defaults the limit, holds it to 1..100 and decodes both filters", () => {
		expect(
			decodeMeterListQuery(params("active=false&event_name=api.call")).data,
		).toEqual({ limit: 50, active: false, eventName: "api.call" });
		expect(decodeMeterListQuery(params("limit=100")).data?.limit).toBe(100);
		for (const query of [
			"limit=0",
			"limit=101",
			"limit=ten",
			"active=yes",
			"active=",
			"event_name=",
			`starting_after=${CUSTOMER_ID}`,
		]) {
			expect(decodeMeterListQuery(params(query)).success, query).toBe(false);
		}
	});
	it("refuses both cursors at once", () => {
		const parsed = decodeMeterListQuery(
			params(`starting_after=${METER_ID}&ending_before=${OTHER_METER_ID}`),
		);
		expect(parsed.error?.issues[0]?.message).toContain("mutually exclusive");
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: METER_ID,
				active: true,
				eventName: "api.call",
			},
			{ limit: 10, endingBefore: OTHER_METER_ID, active: false },
		]) {
			expect(
				decodeMeterListQuery(params(encodeMeterListQuery(query))).data,
			).toEqual(query);
		}
	});
});

describe("usage event list query", () => {
	it("decodes every filter and refuses a date without a time", () => {
		expect(
			decodeUsageEventListQuery(
				params(
					`customer=${CUSTOMER_ID}&event_name=api.call&from=${SEPT}&to=${OCT}`,
				),
			).data,
		).toEqual({
			limit: 50,
			customer: CUSTOMER_ID,
			eventName: "api.call",
			from: SEPT,
			to: OCT,
		});
		for (const query of [
			"from=2026-09-01",
			"to=yesterday",
			"customer=nope",
			`customer=${METER_ID}`,
			`starting_after=${METER_ID}`,
			"limit=101",
		]) {
			expect(decodeUsageEventListQuery(params(query)).success, query).toBe(
				false,
			);
		}
	});
	it("refuses a window that ends before it starts, and takes a one-instant window", () => {
		expect(
			decodeUsageEventListQuery(params(`from=${OCT}&to=${SEPT}`)).success,
		).toBe(false);
		expect(
			decodeUsageEventListQuery(params(`from=${SEPT}&to=${SEPT}`)).success,
		).toBe(true);
	});
	it("round-trips every field through encode and decode", () => {
		for (const query of [
			{
				limit: 50,
				startingAfter: EVENT_ID,
				customer: CUSTOMER_ID,
				eventName: "api.call",
				from: SEPT,
				to: OCT,
			},
			{ limit: 10, endingBefore: OTHER_EVENT_ID },
		]) {
			expect(
				decodeUsageEventListQuery(params(encodeUsageEventListQuery(query)))
					.data,
			).toEqual(query);
		}
	});
});

describe("meter usage query", () => {
	it("round-trips one customer and one period", () => {
		const query = { customer: CUSTOMER_ID, start: SEPT, end: OCT };
		expect(
			decodeMeterUsageQuery(params(encodeMeterUsageQuery(query))).data,
		).toEqual(query);
	});
	it("needs a customer and a period that ends after it starts", () => {
		for (const query of [
			`start=${SEPT}&end=${OCT}`,
			`customer=${CUSTOMER_ID}&start=${SEPT}&end=${SEPT}`,
			`customer=${CUSTOMER_ID}&start=${OCT}&end=${SEPT}`,
			`customer=${CUSTOMER_ID}&start=2026-09-01&end=${OCT}`,
			`customer=${CUSTOMER_ID}&start=${SEPT}`,
		]) {
			expect(decodeMeterUsageQuery(params(query)).success, query).toBe(false);
		}
	});
});

describe("meter create body", () => {
	const sum = {
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "SUM",
		aggregationProperty: "quantity",
	};
	it("takes a property for every aggregation but COUNT, and none for COUNT", () => {
		for (const aggregation of [
			"SUM",
			"MAX",
			"LAST_DURING_PERIOD",
			"LAST_EVER",
		]) {
			expect(
				meterCreateInputSchema.safeParse({ ...sum, aggregation }).success,
				aggregation,
			).toBe(true);
		}
		const { aggregationProperty: _property, ...count } = sum;
		expect(
			meterCreateInputSchema.safeParse({ ...count, aggregation: "COUNT" })
				.success,
		).toBe(true);
	});
	it("refuses a slug the sdk refuses and a property on the wrong aggregation", () => {
		const { aggregationProperty: _property, ...propertyless } = sum;
		for (const [label, bad] of [
			["uppercase slug", { ...sum, slug: "API-calls" }],
			["leading dash", { ...sum, slug: "-calls" }],
			["double separator", { ...sum, slug: "api--calls" }],
			["space in slug", { ...sum, slug: "api calls" }],
			["COUNT with a property", { ...sum, aggregation: "COUNT" }],
			["SUM without a property", propertyless],
			["unknown aggregation", { ...sum, aggregation: "MEDIAN" }],
			["blank name", { ...sum, name: "  " }],
			["blank event name", { ...sum, eventName: "" }],
		] as const) {
			expect(meterCreateInputSchema.safeParse(bad).success, label).toBe(false);
		}
	});
});

describe("meter update body", () => {
	it("takes a name, the active flag or both", () => {
		for (const patch of [
			{ name: "API requests" },
			{ active: false },
			{ name: "API requests", active: true },
		]) {
			expect(
				meterUpdateInputSchema.safeParse(patch).success,
				JSON.stringify(patch),
			).toBe(true);
		}
	});
	it("refuses an empty patch and every billing term", () => {
		for (const patch of [
			{},
			{ eventName: "api.request" },
			{ aggregation: "SUM" },
			{ name: "API requests", aggregationProperty: "units" },
			{ name: "" },
			{ active: "false" },
		]) {
			expect(
				meterUpdateInputSchema.safeParse(patch).success,
				JSON.stringify(patch),
			).toBe(false);
		}
	});
});

describe("usage event create body", () => {
	const event = {
		customerId: CUSTOMER_ID,
		eventName: "api.call",
		properties: { quantity: 3, region: "ke" },
		idempotencyKey: "studio-9c1d",
	};
	it("takes flat string and number properties, with or without a timestamp", () => {
		for (const good of [
			event,
			{ ...event, timestamp: "2026-09-29T10:00:00.000Z" },
			{ ...event, properties: {} },
		]) {
			expect(usageEventCreateInputSchema.safeParse(good).success).toBe(true);
		}
	});
	it("refuses a body the lane cannot send or the sdk would refuse", () => {
		const { idempotencyKey: _key, ...keyless } = event;
		for (const [label, bad] of [
			["blank key", { ...event, idempotencyKey: "   " }],
			["no key", keyless],
			["another resource's id as customer", { ...event, customerId: METER_ID }],
			["nested property", { ...event, properties: { quantity: { n: 1 } } }],
			["boolean property", { ...event, properties: { billable: true } }],
			["date-only timestamp", { ...event, timestamp: "2026-09-29" }],
			["blank event name", { ...event, eventName: "" }],
		] as const) {
			expect(usageEventCreateInputSchema.safeParse(bad).success, label).toBe(
				false,
			);
		}
	});
});
