import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
	captureTaxPortion,
	largestRemainderSplit,
	refundTaxPortion,
} from "@/core/ledger/tax-allocation";

describe("largestRemainderSplit", () => {
	it("splits so parts are non-negative integers summing exactly to the total", () => {
		expect(largestRemainderSplit(11658, [10050, 1608])).toEqual([10050, 1608]);
		// 10000 across [1,1,1] -> 3334/3333/3333, sums to 10000
		expect(largestRemainderSplit(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
	});

	it("gives leftover units to the largest remainders, ties to earlier index", () => {
		// 10 across equal weights [1,1,1]: 4/3/3 (first index wins the tie)
		expect(largestRemainderSplit(10, [1, 1, 1])).toEqual([4, 3, 3]);
	});

	it("returns zeros when all weights are zero", () => {
		expect(largestRemainderSplit(500, [0, 0])).toEqual([0, 0]);
	});

	it("property: parts are non-negative integers that sum exactly to total", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 25_000_000 }),
				fc.array(fc.integer({ min: 0, max: 25_000_000 }), {
					minLength: 1,
					maxLength: 5,
				}),
				(total, weights) => {
					const parts = largestRemainderSplit(total, weights);
					const sumWeights = weights.reduce((s, w) => s + w, 0);
					const allNonNegInt = parts.every(
						(p) => Number.isInteger(p) && p >= 0,
					);
					const summed = parts.reduce((s, p) => s + p, 0);
					// when every weight is 0 the function yields zeros by definition
					const expectedSum = sumWeights === 0 ? 0 : total;
					return allNonNegInt && summed === expectedSum;
				},
			),
			{ numRuns: 1000 },
		);
	});
});

describe("captureTaxPortion", () => {
	it("credits the exact invoice tax on full (or over-) coverage", () => {
		// Over-collection by the whole-shilling rail: gross 11700 >= total 11658.
		expect(
			captureTaxPortion({
				gross: 11700,
				invoiceTotal: 11658,
				invoiceTax: 1608,
			}),
		).toBe(1608);
		// Exact coverage.
		expect(
			captureTaxPortion({
				gross: 11658,
				invoiceTotal: 11658,
				invoiceTax: 1608,
			}),
		).toBe(1608);
	});

	it("is zero for a zero-tax or absent invoice", () => {
		expect(
			captureTaxPortion({ gross: 5000, invoiceTotal: 5000, invoiceTax: 0 }),
		).toBe(0);
		expect(
			captureTaxPortion({ gross: 5000, invoiceTotal: 0, invoiceTax: 0 }),
		).toBe(0);
	});

	it("allocates a proportional slice on a genuine partial payment", () => {
		// Half of a 20000-total (17241 net + 2759 tax) invoice.
		const tax = captureTaxPortion({
			gross: 10000,
			invoiceTotal: 20000,
			invoiceTax: 2759,
		});
		expect(Number.isInteger(tax)).toBe(true);
		expect(tax).toBeGreaterThan(0);
		expect(tax).toBeLessThan(2759);
	});
});

describe("refundTaxPortion", () => {
	const captured = { capturedGross: 11700, capturedTax: 1608 };

	it("un-books the full tax on a single full refund", () => {
		expect(
			refundTaxPortion({
				refundAmount: 11700,
				...captured,
				previouslyRefundedGross: 0,
				previouslyRefundedTax: 0,
			}),
		).toBe(1608);
	});

	it("is zero when the original capture posted no tax", () => {
		expect(
			refundTaxPortion({
				refundAmount: 5000,
				capturedGross: 5000,
				capturedTax: 0,
				previouslyRefundedGross: 0,
				previouslyRefundedTax: 0,
			}),
		).toBe(0);
	});

	it("drains VAT to exactly the captured tax across a sequence of partial refunds", () => {
		// Three partial refunds summing to the captured gross must un-book exactly capturedTax.
		const chunks = [4000, 4000, 3700];
		let refundedGross = 0;
		let refundedTax = 0;
		for (const chunk of chunks) {
			const tax = refundTaxPortion({
				refundAmount: chunk,
				...captured,
				previouslyRefundedGross: refundedGross,
				previouslyRefundedTax: refundedTax,
			});
			expect(Number.isInteger(tax)).toBe(true);
			expect(refundedTax + tax).toBeLessThanOrEqual(captured.capturedTax);
			refundedGross += chunk;
			refundedTax += tax;
		}
		expect(refundedGross).toBe(captured.capturedGross);
		expect(refundedTax).toBe(captured.capturedTax);
	});

	it("never un-books more tax than remains", () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 25_000 }), (refundAmount) => {
				const tax = refundTaxPortion({
					refundAmount: Math.min(refundAmount, captured.capturedGross),
					...captured,
					previouslyRefundedGross: 0,
					previouslyRefundedTax: 0,
				});
				return tax >= 0 && tax <= captured.capturedTax;
			}),
			{ numRuns: 500 },
		);
	});
});

describe("refundTaxPortion — sequential drain invariant (regression)", () => {
	it("never returns more tax than the refund's own gross, and drains VAT exactly", () => {
		const capturedGross = 100;
		const capturedTax = 16; // realistic 16% VAT-inclusive
		// Many small partials then a tiny final refund — the pattern that used to
		// make the final drain (7) exceed its gross (1) and throw.
		const refunds = [11, 11, 11, 11, 11, 11, 11, 11, 11, 1];
		let prevGross = 0;
		let prevTax = 0;
		for (const refundAmount of refunds) {
			const tax = refundTaxPortion({
				refundAmount,
				capturedGross,
				capturedTax,
				previouslyRefundedGross: prevGross,
				previouslyRefundedTax: prevTax,
			});
			expect(Number.isInteger(tax)).toBe(true);
			expect(tax).toBeGreaterThanOrEqual(0);
			expect(tax).toBeLessThanOrEqual(refundAmount); // never exceeds this gross
			prevGross += refundAmount;
			prevTax += tax;
		}
		expect(prevGross).toBe(capturedGross);
		expect(prevTax).toBe(capturedTax); // fully drained, none stranded
	});
});

describe("captureTaxPortion — malformed invoice", () => {
	it("throws when invoice tax exceeds total instead of mis-booking", () => {
		expect(() =>
			captureTaxPortion({ gross: 50, invoiceTotal: 100, invoiceTax: 120 }),
		).toThrow(/exceeds invoice total/);
	});
});
