import type { SenlyOptions } from "@/core/types/init";

// Splits must be exact non-negative integers summing to the whole, which largest-remainder allocation guarantees.

export type VatBasis = "cash" | "accrual";

export const getVatBasis = (options: SenlyOptions): VatBasis =>
	options.tax?.vatBasis ?? "cash";

/** Parts sum exactly to `total`; leftover units go to the largest remainders, ties to the earlier index. */
export const largestRemainderSplit = (
	total: number,
	weights: readonly number[],
): number[] => {
	const sumWeights = weights.reduce((sum, weight) => sum + weight, 0);
	if (sumWeights <= 0) {
		return weights.map(() => 0);
	}
	const quotas = weights.map((weight) => {
		const numerator = total * weight;
		return {
			base: Math.floor(numerator / sumWeights),
			remainder: numerator % sumWeights,
		};
	});
	const allocated = quotas.reduce((sum, quota) => sum + quota.base, 0);
	const leftover = total - allocated;
	const byRemainder = quotas
		.map((quota, index) => ({ index, remainder: quota.remainder }))
		.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
	const result = quotas.map((quota) => quota.base);
	for (let unit = 0; unit < leftover; unit += 1) {
		const index = byRemainder[unit]!.index;
		result[index] = result[index]! + 1;
	}
	return result;
};

/** On full payment this is the invoice's exact `tax`, so the sub-shilling residual stays in REVENUE. */
export const captureTaxPortion = ({
	gross,
	invoiceTotal,
	invoiceTax,
}: {
	gross: number;
	invoiceTotal: number;
	invoiceTax: number;
}): number => {
	if (invoiceTax <= 0 || invoiceTotal <= 0) {
		return 0;
	}
	if (invoiceTax > invoiceTotal) {
		// Tax above total would feed the allocator a negative weight and mis-book silently.
		throw new Error(
			`Invoice tax (${invoiceTax}) exceeds invoice total (${invoiceTotal}).`,
		);
	}
	if (gross >= invoiceTotal) {
		return invoiceTax;
	}
	return largestRemainderSplit(gross, [
		invoiceTotal - invoiceTax,
		invoiceTax,
	])[1]!;
};

/** The final refund drains the remaining VAT exactly, so rounding never leaves phantom VAT_PAYABLE. */
export const refundTaxPortion = ({
	refundAmount,
	capturedGross,
	capturedTax,
	previouslyRefundedGross,
	previouslyRefundedTax,
}: {
	refundAmount: number;
	capturedGross: number;
	capturedTax: number;
	previouslyRefundedGross: number;
	previouslyRefundedTax: number;
}): number => {
	const remainingTax = capturedTax - previouslyRefundedTax;
	const remainingGross = capturedGross - previouslyRefundedGross;
	if (remainingTax <= 0 || capturedTax <= 0 || refundAmount <= 0) {
		return 0;
	}
	// The lower bound below keeps remainingTax <= remainingGross, so this never exceeds refundAmount.
	if (refundAmount >= remainingGross) {
		return remainingTax;
	}
	const proportional = largestRemainderSplit(refundAmount, [
		capturedGross - capturedTax,
		capturedTax,
	])[1]!;
	// Keeps remainingTax <= remainingGross, or a later smaller refund would owe more tax than its gross.
	const minToPreserveInvariant = remainingTax - (remainingGross - refundAmount);
	const lowerBound = Math.max(0, minToPreserveInvariant);
	const upperBound = Math.min(refundAmount, remainingTax);
	return Math.min(Math.max(proportional, lowerBound), upperBound);
};
