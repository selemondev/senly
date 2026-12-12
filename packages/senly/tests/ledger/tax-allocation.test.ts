import { LedgerAccount } from "@senly/shared";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
	captureTaxPortion,
	largestRemainderSplit,
	refundTaxPortion,
	vatCollectionAccount,
} from "@/core/ledger/tax-allocation";

describe("largestRemainderSplit", () => {
	it("preserves the nearest proportional share at the safe integer limit", () => {
		const max = Number.MAX_SAFE_INTEGER;
		fc.assert(
			fc.property(
				fc.integer({ min: max - 1000, max }),
				fc.integer({ min: 1, max }),
				fc.integer({ min: 1, max }),
				(total, a, b) => {
					const parts = largestRemainderSplit(total, [a, b]);
					const denominator = BigInt(a) + BigInt(b);
					const first = Number(
						(BigInt(total) * BigInt(a) * 2n + denominator) / (2n * denominator),
					);
					expect(parts).toEqual([first, total - first]);
				},
			),
			{ numRuns: 500 },
		);
	});

	it("splits so parts are non-negative integers summing exactly to the total", () => {
		expect(largestRemainderSplit(11658, [10050, 1608])).toEqual([10050, 1608]);
		expect(largestRemainderSplit(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
	});

	it("gives leftover units to the largest remainders, ties to earlier index", () => {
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
		expect(
			captureTaxPortion({
				gross: 11700,
				invoiceTotal: 11658,
				invoiceTax: 1608,
			}),
		).toBe(1608);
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
		const capturedTax = 16;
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
			expect(tax).toBeLessThanOrEqual(refundAmount);
			prevGross += refundAmount;
			prevTax += tax;
		}
		expect(prevGross).toBe(capturedGross);
		expect(prevTax).toBe(capturedTax);
	});
});

describe("captureTaxPortion — malformed invoice", () => {
	it("throws when invoice tax exceeds total instead of mis-booking", () => {
		expect(() =>
			captureTaxPortion({ gross: 50, invoiceTotal: 100, invoiceTax: 120 }),
		).toThrow(/exceeds invoice total/);
	});
});

describe("vatCollectionAccount", () => {
	it("returns CUSTOMER_RECEIVABLE for an accrual invoice with no relief", () => {
		expect(vatCollectionAccount({ vatBasis: "accrual" })).toBe(
			LedgerAccount.CUSTOMER_RECEIVABLE,
		);
		expect(
			vatCollectionAccount({ vatBasis: "accrual", hasRelief: false }),
		).toBe(LedgerAccount.CUSTOMER_RECEIVABLE);
	});

	it("returns VAT_PAYABLE for an accrual invoice with relief, cash invoices, drafts, and non-invoice payments", () => {
		expect(vatCollectionAccount({ vatBasis: "accrual", hasRelief: true })).toBe(
			LedgerAccount.VAT_PAYABLE,
		);
		expect(vatCollectionAccount({ vatBasis: "cash" })).toBe(
			LedgerAccount.VAT_PAYABLE,
		);
		expect(vatCollectionAccount({ vatBasis: "cash", hasRelief: false })).toBe(
			LedgerAccount.VAT_PAYABLE,
		);
		expect(vatCollectionAccount({ vatBasis: null })).toBe(
			LedgerAccount.VAT_PAYABLE,
		);
		expect(vatCollectionAccount(null)).toBe(LedgerAccount.VAT_PAYABLE);
		expect(vatCollectionAccount()).toBe(LedgerAccount.VAT_PAYABLE);
	});
});
