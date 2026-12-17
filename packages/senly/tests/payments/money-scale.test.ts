import { describe, expect, it } from "vitest";

import {
	defaultAmountStep,
	floorToAmountStep,
	isOnAmountStep,
	providerAmountStep,
	quantizeToAmountStep,
	refuseAmountOffStep,
	refuseUnchargeableAmount,
} from "@/core/payments/money-scale";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillings,
	quantizeToShillingMinorUnits,
	refuseAmountNotWholeShillings,
	shillingsToMinorUnits,
} from "@/core/providers/daraja/money-scale";

it("refuses an amount step that would round beyond the safe range", () => {
	expect(() => quantizeToAmountStep(Number.MAX_SAFE_INTEGER, 100)).toThrow(
		"cannot be represented exactly",
	);
	expect(floorToAmountStep(Number.MAX_SAFE_INTEGER, 100)).toBe(
		9007199254740900,
	);
	expect(() => floorToAmountStep(Number.MIN_SAFE_INTEGER, 100)).toThrow(
		"cannot be represented exactly",
	);
});

describe("daraja money-scale (M-PESA minor-unit boundary)", () => {
	it("converts whole-shilling minor amounts down to shillings exactly", () => {
		expect(minorUnitsToShillings(150000)).toBe(1500);
		expect(minorUnitsToShillings(100)).toBe(1);
		expect(minorUnitsToShillings(0)).toBe(0);
	});

	it("rounds a sub-shilling remainder UP so we never request less than owed", () => {
		expect(minorUnitsToShillings(150050)).toBe(1501);
		expect(minorUnitsToShillings(1)).toBe(1);
	});

	it("converts reported shillings up to minor units", () => {
		expect(shillingsToMinorUnits(1500)).toBe(150000);
		expect(shillingsToMinorUnits(1)).toBe(100);
		expect(shillingsToMinorUnits(0)).toBe(0);
	});

	it("round-trips a whole-shilling minor amount unchanged", () => {
		for (const shillings of [1, 20, 1500, 999999]) {
			const minor = shillingsToMinorUnits(shillings);
			expect(minorUnitsToShillings(minor)).toBe(shillings);
		}
	});

	it("passes a non-numeric provider amount through as NaN for downstream rejection", () => {
		expect(Number.isNaN(shillingsToMinorUnits(Number.NaN))).toBe(true);
	});

	it("pins the KES minor-unit scale and Daraja limit", () => {
		expect(KES_MINOR_UNITS_PER_SHILLING).toBe(100);
		expect(DARAJA_MAX_TRANSACTION_MINOR_UNITS).toBe(25_000_000);
	});

	it("recognizes whole-shilling amounts", () => {
		expect(isWholeShillingAmount(150000)).toBe(true);
		expect(isWholeShillingAmount(100)).toBe(true);
		expect(isWholeShillingAmount(0)).toBe(true);
		expect(isWholeShillingAmount(11658)).toBe(false);
		expect(isWholeShillingAmount(1)).toBe(false);
	});

	describe("quantizeToShillingMinorUnits", () => {
		it("is the identity for whole-shilling amounts", () => {
			for (const minor of [0, 100, 1500, 150000]) {
				expect(quantizeToShillingMinorUnits(minor)).toBe(minor);
			}
		});

		it("rounds a sub-shilling amount up to the whole shilling M-PESA will collect", () => {
			expect(quantizeToShillingMinorUnits(11658)).toBe(11700);
			expect(quantizeToShillingMinorUnits(116)).toBe(200);
		});
	});

	it("refuses every amount that is not a multiple of 100 minor units with INVALID_AMOUNT", () => {
		for (const amount of [1, 99, 150, 3_477, 250_001]) {
			expect(() => refuseAmountNotWholeShillings(amount)).toThrow(
				expect.objectContaining({
					errorCode: "INVALID_AMOUNT",
					statusCode: 400,
					context: { param: "amount", amount },
				}),
			);
		}
	});

	it("accepts every multiple of 100 minor units", () => {
		for (const amount of [0, 100, 250_000, 25_000_000]) {
			expect(() => refuseAmountNotWholeShillings(amount)).not.toThrow();
		}
	});

	it("names the amount in KES in the refusal", () => {
		expect(() => refuseAmountNotWholeShillings(3_477)).toThrow(
			"Amount is 3477 minor units (KES 34.77), but M-PESA charges whole shillings; use a multiple of 100 minor units",
		);
	});
});

describe("core money-scale (step and chosen-asset bounds)", () => {
	const mpesaAsset = {
		id: "KES",
		symbol: "KES",
		decimals: 2,
		unit: "KES",
		step: 100n,
		min: 100n,
		max: 25_000_000n,
	};

	it("uses whole shillings for KES fallback and 1 minor unit for non-KES currencies", () => {
		expect(defaultAmountStep("KES")).toBe(100);
		expect(defaultAmountStep("USD")).toBe(1);
	});

	it("checks and quantizes amounts against an arbitrary step and rejects invalid steps", () => {
		expect(isOnAmountStep(150_000, 100)).toBe(true);
		expect(isOnAmountStep(150_050, 100)).toBe(false);
		expect(isOnAmountStep(150_050, 1)).toBe(true);
		expect(isOnAmountStep(150_000, 0)).toBe(false);
		expect(isOnAmountStep(150_000, -100)).toBe(false);
		expect(isOnAmountStep(150_000, 1.5)).toBe(false);
		expect(isOnAmountStep(150_000, Number.NaN)).toBe(false);
		expect(quantizeToAmountStep(11_658, 100)).toBe(11_700);
		expect(quantizeToAmountStep(11_658, 1)).toBe(11_658);
		expect(floorToAmountStep(50, 1)).toBe(50);
		expect(floorToAmountStep(50, 100)).toBe(0);
	});

	it("resolves provider-scoped step without falling back to pre-method GCD", () => {
		const router = {
			amountRulesForProvider: (provider: string, currency: string) => {
				if (provider === "DARAJA" && currency === "KES") {
					return { step: 100, min: 100, max: 25_000_000 };
				}
				if (provider === "BASE" && currency === "KES") {
					return { step: 1, min: 1, max: null };
				}
				return null;
			},
		};
		expect(providerAmountStep(router, "DARAJA", "KES")).toBe(100);
		expect(providerAmountStep(router, "BASE", "KES")).toBe(1);
		expect(providerAmountStep(router, "STRIPE", "USD")).toBe(1);
		expect(providerAmountStep(undefined, "STRIPE", "USD")).toBe(1);
	});

	it("formats the amount in refuseAmountOffStep", () => {
		expect(() => refuseAmountOffStep(3_477, "KES", { step: 100 })).toThrow(
			"Amount is 3477 minor units (KES 34.77), but payments in KES take a multiple of 100 minor units",
		);
	});

	it("accepts amounts on step above M-PESA's maximum before method choice and refuses on M-PESA", () => {
		const aboveMax = 30_000_000;
		expect(() =>
			refuseAmountOffStep(aboveMax, "KES", { step: 100 }),
		).not.toThrow();
		expect(() => refuseUnchargeableAmount(aboveMax, mpesaAsset)).toThrow(
			expect.objectContaining({
				errorCode: "PAYMENT_AMOUNT_EXCEEDS_LIMIT",
				statusCode: 400,
			}),
		);
	});
});
