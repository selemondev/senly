import { describe, expect, it } from "vitest";

import type {
	MeterSummary,
	UsageEventSummary,
} from "../../src/lanes/domain/contract";
import {
	dailyUsage,
	figureLabel,
	uniqueValue,
	usageFigure,
} from "../src/routes/meters/usage-series";
import {
	aggregationLabel,
	AGGREGATION_LABELS,
} from "../src/routes/meters/write-form";
import {
	emptyPriceForm,
	priceAggregation,
	RECORD_AGGREGATIONS,
	USAGE_AGGREGATIONS,
	validatePriceCreate,
} from "../src/routes/prices/price-form";
import {
	emptyUsageEventForm,
	validateUsageEventCreate,
} from "../src/routes/usage-events/write-form";

let serial = 0;
const event = (
	customer: string,
	timestamp: string,
	properties: UsageEventSummary["properties"],
): UsageEventSummary => {
	serial += 1;
	return {
		id: `uev_00000000-0000-4000-8000-${serial.toString().padStart(12, "0")}`,
		customerId: null,
		customerName: null,
		externalCustomerId: customer,
		eventName: "storage.usage",
		properties,
		timestamp,
		createdAt: timestamp,
	};
};

const meter = (
	aggregation: MeterSummary["aggregation"],
	aggregationProperty: string | null = "gb",
): Pick<MeterSummary, "aggregation" | "aggregationProperty"> => ({
	aggregation,
	aggregationProperty,
});

const readings = (
	customer: string,
	values: UsageEventSummary["properties"][],
) =>
	values.map((properties, index) =>
		event(customer, `2026-01-01T0${index}:00:00Z`, properties),
	);

describe("usageFigure for the aggregations that count values", () => {
	it("counts the string 42 and the integer 42 as one unique value", () => {
		const events = readings("crm_1", [
			{ user: "42" },
			{ user: 42 },
			{ user: "a" },
			{ user: "a" },
		]);

		expect(usageFigure(events, meter("UNIQUE_COUNT", "user"))).toBe(2);
	});

	it("skips values that are not strings or safe integers", () => {
		const events = readings("crm_1", [
			{ user: 1.5 },
			{ user: 2 ** 60 },
			{ other: "x" },
			{ user: "b" },
		]);

		expect(usageFigure(events, meter("UNIQUE_COUNT", "user"))).toBe(1);
		expect(uniqueValue({ user: 1.5 }, "user")).toBeNull();
		expect(uniqueValue({ user: 7 }, "user")).toBe("7");
	});

	it("counts distinct values per customer and adds the customers up", () => {
		const events = [
			...readings("crm_1", [{ user: "a" }, { user: "b" }]),
			...readings("crm_2", [{ user: "a" }]),
		];

		expect(usageFigure(events, meter("UNIQUE_COUNT", "user"))).toBe(3);
	});
});

describe("usageFigure for MIN and AVG", () => {
	it("takes the lowest reading of each customer", () => {
		const events = [
			...readings("crm_1", [{ gb: 7 }, { gb: 3 }, { gb: 9 }]),
			...readings("crm_2", [{ gb: 5 }]),
		];

		expect(usageFigure(events, meter("MIN"))).toBe(8);
	});

	it.each([
		{ values: [3, 4, 10], expected: 6 },
		{ values: [1, 2], expected: 2 },
		{ values: [2, 2, 3], expected: 2 },
		{ values: [], expected: 0 },
	])("averages $values to $expected", ({ values, expected }) => {
		const events = readings(
			"crm_1",
			values.map((gb) => ({ gb })),
		);

		expect(usageFigure(events, meter("AVG"))).toBe(expected);
	});

	it("reports 0 for MIN with no readings", () => {
		expect(usageFigure([], meter("MIN"))).toBe(0);
	});

	it("skips events whose property is missing or blank", () => {
		const events = readings("crm_1", [{ gb: "" }, { other: 1 }, { gb: 4 }]);

		expect(usageFigure(events, meter("MIN"))).toBe(4);
		expect(usageFigure(events, meter("AVG"))).toBe(4);
	});
});

describe("dailyUsage and figure labels", () => {
	it("charts the unique count, lowest reading and average of each day", () => {
		const events = [
			event("crm_1", "2026-01-01T08:00:00Z", { v: 4 }),
			event("crm_1", "2026-01-01T09:00:00Z", { v: 8 }),
			event("crm_1", "2026-01-02T09:00:00Z", { v: 6 }),
		];
		const chart = (aggregation: MeterSummary["aggregation"]) =>
			dailyUsage(
				events,
				meter(aggregation, "v"),
				"2026-01-01",
				"2026-01-03",
				"UTC",
			);

		expect(chart("UNIQUE_COUNT").map((day) => day.value)).toEqual([2, 1, 0]);
		expect(chart("MIN").map((day) => day.value)).toEqual([4, 6, 0]);
		expect(chart("AVG").map((day) => day.value)).toEqual([6, 6, 0]);
	});

	it("names each figure for what it measures", () => {
		expect(figureLabel(meter("UNIQUE_COUNT", "user"))).toBe("Unique user");
		expect(figureLabel(meter("MIN", "gb"))).toBe("Lowest gb");
		expect(figureLabel(meter("AVG", "gb"))).toBe("Average gb");
	});

	it("labels the new aggregations in the meter form", () => {
		expect(aggregationLabel("UNIQUE_COUNT")).toBe("Unique count");
		expect(aggregationLabel("MIN")).toBe("Min");
		expect(aggregationLabel("AVG")).toBe("Average");
		expect(Object.keys(AGGREGATION_LABELS)).toEqual(
			expect.arrayContaining(["UNIQUE_COUNT", "MIN", "AVG"]),
		);
	});
});

describe("price form aggregations", () => {
	it("offers MIN and AVG for every price and UNIQUE_COUNT only where a meter feeds it", () => {
		const everywhere = USAGE_AGGREGATIONS.map((option) => option.aggregation);
		const forRecords = RECORD_AGGREGATIONS.map((option) => option.aggregation);

		expect(everywhere).toEqual(
			expect.arrayContaining(["UNIQUE_COUNT", "MIN", "AVG"]),
		);
		expect(forRecords).toEqual(expect.arrayContaining(["MIN", "AVG"]));
		expect(forRecords).not.toContain("UNIQUE_COUNT");
	});

	it("refuses UNIQUE_COUNT on a price that is not metered", () => {
		const verdict = validatePriceCreate(
			{
				...emptyPriceForm(),
				billing: "RECURRING",
				model: "PER_UNIT",
				amount: "10",
				aggregation: "UNIQUE_COUNT",
			},
			"prod_40010000-000d-4000-8000-00000000b001",
		);

		expect(verdict.state).toBe("invalid");
		if (verdict.state !== "invalid") return;
		expect(verdict.errors.aggregation).toBe(
			"Choose another aggregation; unique values need a metered price",
		);
	});

	it("takes the aggregation of a metered price from its meter", () => {
		expect(
			priceAggregation({
				billing: "METERED",
				aggregation: "SUM",
				meterAggregation: "UNIQUE_COUNT",
			}),
		).toBe("UNIQUE_COUNT");
		expect(
			priceAggregation({
				billing: "RECURRING",
				aggregation: "AVG",
				meterAggregation: "UNIQUE_COUNT",
			}),
		).toBe("AVG");
	});

	it("sends a metered price with a UNIQUE_COUNT meter as UNIQUE_COUNT", () => {
		const verdict = validatePriceCreate(
			{
				...emptyPriceForm(),
				billing: "METERED",
				model: "PER_UNIT",
				amount: "10",
				meterId: "mtr_40010000-000d-4000-8000-00000000c001",
				meterAggregation: "UNIQUE_COUNT",
			},
			"prod_40010000-000d-4000-8000-00000000b001",
		);

		expect(verdict).toMatchObject({
			state: "ready",
			input: { type: "METERED", usage_aggregation: "UNIQUE_COUNT" },
		});
	});
});

describe("usage event form on a UNIQUE_COUNT meter", () => {
	const unique: MeterSummary = {
		id: "mtr_400d0000-0000-4000-8000-000000c65d40",
		name: "Active users",
		slug: "active-users",
		eventName: "user.seen",
		aggregation: "UNIQUE_COUNT",
		aggregationProperty: "user",
		active: true,
		createdAt: "2026-01-01T00:00:00.000Z",
	};
	const form = (value: string) => ({
		...emptyUsageEventForm(),
		customerId: "cus_40010000-0000-4000-8000-000000000004",
		eventName: "user.seen",
		properties: [{ id: "0", key: "user", value }],
	});

	it("sends a numeric-looking value as text and accepts a non-numeric one", () => {
		expect(validateUsageEventCreate(form("42"), "k1", [unique])).toMatchObject({
			state: "ready",
			input: { properties: { user: "42" } },
		});
		expect(
			validateUsageEventCreate(form("visitor-17"), "k2", [unique]),
		).toMatchObject({
			state: "ready",
			input: { properties: { user: "visitor-17" } },
		});
	});

	it("asks for the counted property", () => {
		const verdict = validateUsageEventCreate(
			{ ...form(""), properties: [] },
			"k3",
			[unique],
		);

		expect(verdict.state).toBe("invalid");
		if (verdict.state !== "invalid") return;
		expect(verdict.errors.countedProperty).toBe(
			"Add a user value — this meter counts it",
		);
	});

	it("still demands a whole number for a MIN or AVG meter's property", () => {
		const average: MeterSummary = {
			...unique,
			aggregation: "AVG",
			aggregationProperty: "gb",
		};
		const verdict = validateUsageEventCreate(
			{
				...form("1.5"),
				properties: [{ id: "0", key: "gb", value: "1.5" }],
			},
			"k4",
			[average],
		);

		expect(verdict.state).toBe("invalid");
	});
});
