import { describe, expect, it } from "vitest";

import {
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillings,
	quantizeToShillingMinorUnits,
	refuseAmountNotWholeShillings,
	shillingsToMinorUnits,
} from "@/core/payments/money-scale";

describe("money-scale (M-PESA minor-unit boundary)", () => {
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

	it("pins the KES minor-unit scale", () => {
		expect(KES_MINOR_UNITS_PER_SHILLING).toBe(100);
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
