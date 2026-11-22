import { money } from "@senly/shared";
import { describe, expect, it } from "vitest";

import { fromBaseUnits, toBaseUnits } from "@/core/payments/asset-amount";

const kesAsset = { unit: "KES", decimals: 2, step: 100n };
const usdcAsset = { unit: "USD", decimals: 6, step: 1n };
const wholeDollarAsset = { unit: "USD", decimals: 0, step: 1n };

describe("toBaseUnits", () => {
	it("throws for a KES amount and a USD asset", () => {
		expect(() => toBaseUnits(money(150_000, "KES"), usdcAsset)).toThrow(
			TypeError,
		);
	});

	it("scales to the asset's decimals and rounds up to its step", () => {
		expect(toBaseUnits(money(150_000, "KES"), kesAsset)).toBe(150_000n);
		expect(toBaseUnits(money(150_050, "KES"), kesAsset)).toBe(150_100n);
		expect(toBaseUnits(money(1_234, "USD"), usdcAsset)).toBe(12_340_000n);
		expect(toBaseUnits(money(1_201, "USD"), wholeDollarAsset)).toBe(13n);
	});

	it("refuses a negative amount", () => {
		expect(() => toBaseUnits(money(-100, "KES"), kesAsset)).toThrow(RangeError);
	});
});

describe("fromBaseUnits", () => {
	it("returns the minor units and the base units below one minor unit", () => {
		expect(fromBaseUnits(12_345_678n, usdcAsset)).toEqual({
			value: { amount: 1_234, currency: "USD" },
			remainder: 5_678n,
		});
		expect(fromBaseUnits(150_000n, kesAsset)).toEqual({
			value: { amount: 150_000, currency: "KES" },
			remainder: 0n,
		});
		expect(fromBaseUnits(13n, wholeDollarAsset)).toEqual({
			value: { amount: 1_300, currency: "USD" },
			remainder: 0n,
		});
	});

	it("throws when the minor units are not a safe integer", () => {
		expect(() =>
			fromBaseUnits(
				BigInt(Number.MAX_SAFE_INTEGER) * 10_000n + 10_000n,
				usdcAsset,
			),
		).toThrow(RangeError);
		expect(() => fromBaseUnits(-1n, kesAsset)).toThrow(RangeError);
	});
});
