import { describe, expect, it } from "vitest";

import type { MeterSummary } from "../../src/lanes/domain/contract";
import {
	emptyUsageEventForm,
	propertyPrefill,
	usageEventDirty,
	validateUsageEventCreate,
	withEventName,
} from "../src/routes/usage-events/write-form";
import type { UsageEventFormValues } from "../src/routes/usage-events/write-form";

const CUSTOMER = "cus_40010000-0000-4000-8000-000000000004";

const meter = (patch: Partial<MeterSummary>): MeterSummary => ({
	id: "mtr_400d0000-0000-4000-8000-000000c65d40",
	name: "API calls",
	slug: "api-calls",
	eventName: "api.call",
	aggregation: "SUM",
	aggregationProperty: "quantity",
	active: true,
	createdAt: "2026-01-01T00:00:00.000Z",
	...patch,
});

const METERS = [
	meter({}),
	meter({
		id: "mtr_400d0000-0001-4000-8000-000000c65d41",
		name: "Seat syncs",
		slug: "seat-syncs",
		eventName: "seat.sync",
		aggregation: "COUNT",
		aggregationProperty: null,
	}),
];

const ready: UsageEventFormValues = {
	...emptyUsageEventForm(),
	customerId: CUSTOMER,
	eventName: "api.call",
	properties: [
		{ id: "0", key: " quantity ", value: " 3 " },
		{ id: "1", key: "region", value: "eu-west" },
		{ id: "2", key: "", value: "" },
	],
};

describe("validateUsageEventCreate", () => {
	it("sends numbers as numbers, text as text, and no timestamp when the box is empty", () => {
		expect(validateUsageEventCreate(ready, METERS)).toEqual({
			state: "ready",
			input: {
				customerId: CUSTOMER,
				eventName: "api.call",
				properties: { quantity: 3, region: "eu-west" },
			},
		});
	});

	it("sends a typed timestamp as the instant the reader meant", () => {
		expect(
			validateUsageEventCreate(
				{ ...ready, timestamp: "2026-09-15T10:30" },
				METERS,
			),
		).toMatchObject({
			state: "ready",
			input: { timestamp: new Date("2026-09-15T10:30").toISOString() },
		});
	});

	it("names every box it cannot send", () => {
		expect(
			validateUsageEventCreate(
				{
					customerId: null,
					eventName: null,
					timestamp: "2026-02-30T10:00",
					properties: [
						{ id: "0", key: "", value: "3" },
						{ id: "1", key: "quantity", value: "" },
						{ id: "2", key: "region", value: "eu" },
						{ id: "3", key: " region ", value: "us" },
					],
				},
				METERS,
			),
		).toEqual({
			state: "invalid",
			errors: {
				customer: "Choose a customer with an external ID",
				eventName: "Choose an event name",
				properties: {
					"0": "Give this value a key, or clear it.",
					"3": 'The key "region" is already set above. Rename it, or remove this row.',
				},
				propertyValues: { "1": "Give this key a value, or remove it." },
				timestamp: "Enter a date and time, or leave it empty to record it now",
			},
		});
	});

	it("takes only a whole number, 0 or more, for the property the meter counts", () => {
		const counted = (value: string) =>
			validateUsageEventCreate(
				{ ...ready, properties: [{ id: "0", key: "quantity", value }] },
				METERS,
			);
		for (const value of ["1.5", "-1", "ten"]) {
			expect(counted(value)).toEqual({
				state: "invalid",
				errors: { propertyValues: { "0": "Enter a whole number, 0 or more" } },
			});
		}
		expect(counted(" 0 ")).toMatchObject({
			state: "ready",
			input: { properties: { quantity: 0 } },
		});
	});

	it("keeps long identifiers intact and refuses quantities that lose digits", () => {
		const value = "9007199254740993";
		const draft = (key: string) =>
			validateUsageEventCreate(
				{
					...ready,
					properties: [
						{
							id: "0",
							key: "quantity",
							value: key === "quantity" ? value : "1",
						},
						{ id: "1", key: "external_id", value },
					],
				},
				METERS,
			);
		expect(draft("quantity")).toMatchObject({
			state: "invalid",
			errors: { propertyValues: { "0": expect.any(String) } },
		});
		expect(draft("external_id")).toMatchObject({
			state: "ready",
			input: { properties: { external_id: value } },
		});
	});

	it("asks for the counted property when its row is gone", () => {
		expect(
			validateUsageEventCreate(
				{ ...ready, properties: [{ id: "1", key: "region", value: "eu" }] },
				METERS,
			),
		).toEqual({
			state: "invalid",
			errors: {
				countedProperty: "Add a quantity value — this meter counts it",
			},
		});
	});

	it("leaves a count meter's properties free", () => {
		expect(
			validateUsageEventCreate(
				{
					...ready,
					eventName: "seat.sync",
					properties: [{ id: "0", key: "quantity", value: "1.5" }],
				},
				METERS,
			),
		).toMatchObject({
			state: "ready",
			input: { properties: { quantity: 1.5 } },
		});
	});
});

describe("withEventName", () => {
	it("starts a metered event with its property counted once", () => {
		expect(
			withEventName(emptyUsageEventForm(), "api.call", METERS).properties,
		).toEqual([{ id: "0", key: "quantity", value: "1" }]);
		expect(propertyPrefill(METERS, "seat.sync")).toEqual([]);
	});

	it("lists each counted property once and leaves unique identifiers blank", () => {
		const meters = [
			meter({}),
			meter({ aggregation: "MAX" }),
			meter({ aggregation: "UNIQUE_COUNT", aggregationProperty: "user_id" }),
		];
		expect(propertyPrefill(meters, "api.call")).toEqual([
			{ id: "0", key: "quantity", value: "1" },
			{ id: "1", key: "user_id", value: "" },
		]);
	});

	it("replaces rows the reader left alone and keeps rows they edited", () => {
		const picked = withEventName(emptyUsageEventForm(), "api.call", METERS);
		expect(withEventName(picked, "seat.sync", METERS).properties).toEqual([]);
		const edited: UsageEventFormValues = {
			...picked,
			properties: [{ id: "0", key: "quantity", value: "40" }],
		};
		expect(withEventName(edited, "seat.sync", METERS).properties).toBe(
			edited.properties,
		);
	});
});

describe("usageEventDirty", () => {
	it("is clean until something is chosen or typed", () => {
		expect(usageEventDirty(emptyUsageEventForm())).toBe(false);
		expect(
			usageEventDirty({
				...emptyUsageEventForm(),
				properties: [{ id: "0", key: " ", value: "" }],
			}),
		).toBe(false);
		expect(
			usageEventDirty({ ...emptyUsageEventForm(), customerId: CUSTOMER }),
		).toBe(true);
	});
});
