import { describe, expect, it } from "vitest";

import {
	addMoney,
	applyRatio,
	compareMoney,
	type Money,
	money,
	subtractMoney,
	sumMoney,
	totalsByCurrency,
} from "../src/index.js";
import * as moneyModule from "../src/money.js";

const kes: Money<"KES"> = money(150_000, "KES");
const usd: Money<"USD"> = money(1_000, "USD");

// @ts-expect-error KES and USD amounts cannot be added.
const mixedSum = () => addMoney(kes, usd);
// @ts-expect-error KES and USD amounts cannot be subtracted.
const mixedDifference = () => subtractMoney(kes, usd);
// @ts-expect-error KES and USD amounts cannot be compared.
const mixedComparison = () => compareMoney(kes, usd);
// @ts-expect-error A USD amount cannot join a KES sum.
const mixedTotal = () => sumMoney("KES", [kes, usd]);

describe("money module", () => {
	it("exports exactly the closed list of money functions", () => {
		expect(Object.keys(moneyModule).sort()).toEqual([
			"addMoney",
			"applyRatio",
			"compareMoney",
			"money",
			"subtractMoney",
			"sumMoney",
			"totalsByCurrency",
		]);
	});

	it("throws when currencies widened to string differ", () => {
		const left: Money = kes;
		const right: Money = usd;
		expect(() => addMoney(left, right)).toThrow(TypeError);
		expect(() => subtractMoney(left, right)).toThrow(TypeError);
		expect(() => compareMoney(left, right)).toThrow(TypeError);
		expect(() => sumMoney(left.currency, [left, right])).toThrow(TypeError);
		expect(mixedSum).toThrow(TypeError);
		expect(mixedDifference).toThrow(TypeError);
		expect(mixedComparison).toThrow(TypeError);
		expect(mixedTotal).toThrow(TypeError);
	});

	it("refuses amounts that are not safe integers and codes that are not three capitals", () => {
		expect(() => money(1.5, "KES")).toThrow(RangeError);
		expect(() => money(2 ** 53, "KES")).toThrow(RangeError);
		expect(() => money(100, "kes")).toThrow(RangeError);
		expect(() => money(100, "ZZZ")).toThrow(RangeError);
		expect(() =>
			compareMoney(
				{ amount: 10, currency: "ZZZ" },
				{ amount: 20, currency: "ZZZ" },
			),
		).toThrow(RangeError);
		expect(() =>
			addMoney(money(Number.MAX_SAFE_INTEGER, "KES"), money(1, "KES")),
		).toThrow(RangeError);
	});

	it("adds, subtracts and compares amounts of one currency", () => {
		expect(addMoney(kes, money(50_000, "KES"))).toEqual({
			amount: 200_000,
			currency: "KES",
		});
		expect(subtractMoney(kes, money(200_000, "KES"))).toEqual({
			amount: -50_000,
			currency: "KES",
		});
		expect(compareMoney(kes, money(150_000, "KES"))).toBe(0);
		expect(compareMoney(kes, money(1, "KES"))).toBe(1);
		expect(compareMoney(money(1, "KES"), kes)).toBe(-1);
	});

	it("sums one currency and gives zero for an empty list", () => {
		expect(sumMoney("KES", [kes, kes])).toEqual({
			amount: 300_000,
			currency: "KES",
		});
		expect(sumMoney("USD", [])).toEqual({ amount: 0, currency: "USD" });
	});

	it("totals each currency separately in first-seen order", () => {
		const totals = totalsByCurrency<string>([kes, usd, money(50_000, "KES")]);
		expect([...totals.values()]).toEqual([
			{ amount: 200_000, currency: "KES" },
			{ amount: 1_000, currency: "USD" },
		]);
	});

	it("applies a ratio with the chosen rounding", () => {
		const amount = money(1_000, "KES");
		expect(applyRatio(amount, 1, 3, "floor").amount).toBe(333);
		expect(applyRatio(amount, 1, 3, "ceil").amount).toBe(334);
		expect(applyRatio(amount, 1, 3, "half_up").amount).toBe(333);
		expect(applyRatio(money(5, "KES"), 1, 2, "half_up").amount).toBe(3);
		expect(applyRatio(money(-5, "KES"), 1, 2, "floor").amount).toBe(-3);
		expect(applyRatio(money(-5, "KES"), 1, 2, "ceil").amount).toBe(-2);
		expect(applyRatio(money(-5, "KES"), 1, 2, "half_up").amount).toBe(-2);
		expect(
			applyRatio(money(-5, "KES"), 1, 2, "half_away_from_zero").amount,
		).toBe(-3);
		expect(
			applyRatio(money(5, "KES"), 1, 2, "half_away_from_zero").amount,
		).toBe(3);
		expect(applyRatio(amount, 2, 1, "floor")).toEqual({
			amount: 2_000,
			currency: "KES",
		});
		expect(() => applyRatio(amount, 1, 0, "floor")).toThrow(RangeError);
		expect(() =>
			applyRatio(money(Number.MAX_SAFE_INTEGER, "KES"), 2, 1, "floor"),
		).toThrow(RangeError);
	});
});
