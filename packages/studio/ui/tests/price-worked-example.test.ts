import { describe, expect, it } from "vitest";

import {
	defaultExampleQuantity,
	workedExample,
} from "../src/routes/prices/worked-example";

const TIERS = [
	{ upTo: 10, unitAmount: 100, flatAmount: 0 },
	{ upTo: 100, unitAmount: 80, flatAmount: 500 },
	{ upTo: null, unitAmount: 50, flatAmount: 0 },
];
const NO_PACKAGE = { divideBy: null, round: null };

describe("workedExample", () => {
	it("charges each graduated tier for the units inside it", () => {
		const result = workedExample(
			{ model: "TIERED", unitAmount: null, transformQuantity: NO_PACKAGE },
			TIERS,
			15,
		);
		expect(result).toMatchObject({
			kind: "priced",
			total: 1000 + 5 * 80 + 500,
		});
	});

	it("prices every unit at the tier the whole quantity reaches for volume", () => {
		const result = workedExample(
			{ model: "VOLUME", unitAmount: null, transformQuantity: NO_PACKAGE },
			TIERS,
			15,
		);
		expect(result).toMatchObject({ kind: "priced", total: 15 * 80 + 500 });
	});

	it("rounds package quantities up or down", () => {
		const up = workedExample(
			{
				model: "PACKAGE",
				unitAmount: 300,
				transformQuantity: { divideBy: 10, round: "UP" },
			},
			[],
			25,
		);
		const down = workedExample(
			{
				model: "PACKAGE",
				unitAmount: 300,
				transformQuantity: { divideBy: 10, round: "DOWN" },
			},
			[],
			25,
		);
		expect(up).toMatchObject({ total: 900 });
		expect(down).toMatchObject({ total: 600 });
	});

	it("shows nearest package counts on both sides of the midpoint", () => {
		const price = {
			model: "PACKAGE",
			unitAmount: 10000,
			transformQuantity: { divideBy: 100, round: "NEAREST" },
		} as const;
		expect(workedExample(price, [], 120)).toMatchObject({
			total: 10000,
			steps: [{ units: 1 }],
		});
		expect(workedExample(price, [], 150)).toMatchObject({
			total: 20000,
			steps: [{ units: 2 }],
		});
	});

	it("reports uncovered quantities and rejects bad input", () => {
		const closed = [{ upTo: 10, unitAmount: 100, flatAmount: 0 }];
		const price = {
			model: "TIERED",
			unitAmount: null,
			transformQuantity: NO_PACKAGE,
		} as const;
		expect(workedExample(price, closed, 11)).toEqual({
			kind: "uncovered",
			quantity: 11,
		});
		expect(workedExample(price, closed, 0)).toBeNull();
		expect(workedExample(price, closed, Number.NaN)).toBeNull();
	});

	it("starts one unit past the first tier", () => {
		expect(
			defaultExampleQuantity(
				{ model: "TIERED", transformQuantity: NO_PACKAGE },
				TIERS,
			),
		).toBe(11);
	});
});
