import type { SenlyOptions } from "@/core/types/init";

/**
 * Integer tax allocation for the merchant ledger (merchant-ledger.md §3e).
 *
 * VAT is a fixed legal amount stamped on the invoice; when a whole-shilling
 * rail payment is split into revenue + tax legs, or a refund un-books tax in
 * proportion, the parts must be exact non-negative integers that sum to the
 * whole — no float, no rounding drift. Largest-remainder allocation guarantees
 * that. Pure functions, no I/O — trivially testable.
 */

export type VatBasis = "cash" | "accrual";

/** The configured VAT recognition basis; cash-basis is the default (§8). */
export const getVatBasis = (options: SenlyOptions): VatBasis =>
	options.tax?.vatBasis ?? "cash";

/**
 * Split `total` across the given integer `weights` so the parts are
 * non-negative integers summing EXACTLY to `total`. Each part gets its floored
 * proportional quota; the leftover units go to the largest fractional
 * remainders, ties broken by earlier index (deterministic).
 */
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

/**
 * The VAT portion of a captured gross amount, for the capture posting's
 * VAT_PAYABLE leg. The VAT leg is credited the invoice's exact legal `tax`
 * when the payment covers the invoice in full (the common case — the rail
 * amount is the whole-shilling-quantized full amount due, so `gross` is always
 * >= the invoice total and the <=99-senti rail residual stays in REVENUE, a
 * known separate concern per §3d). Only a genuine partial payment allocates a
 * proportional slice of the VAT.
 */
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
		// A malformed invoice (tax exceeds total) would feed a negative weight into
		// the allocator and silently mis-book. Fail loud and clear at the source.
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

/**
 * The VAT portion to un-book for one refund of `refundAmount`, given the
 * original capture's posted split and what prior refunds already un-booked.
 * Proportional per refund, capped at the remaining un-booked VAT, and forced
 * to drain the remainder exactly on the final refund so cumulative refunds
 * never leave phantom VAT_PAYABLE from per-refund rounding.
 */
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
	// Final (or over-) refund settles the last of the captured gross: drain the
	// exact remaining VAT so the sum of refund VAT legs equals capturedTax. This
	// is provably <= refundAmount because the lower bound below keeps
	// remainingTax <= remainingGross after every prior refund.
	if (refundAmount >= remainingGross) {
		return remainingTax;
	}
	const proportional = largestRemainderSplit(refundAmount, [
		capturedGross - capturedTax,
		capturedTax,
	])[1]!;
	// Never leave more un-booked VAT than the gross that will remain after this
	// refund — otherwise a later, smaller refund would owe more tax than its own
	// gross and fail assertTaxWithinGross. Draining at least this much preserves
	// the remainingTax <= remainingGross invariant (base case: capturedTax <=
	// capturedGross, enforced at capture), so the final refund never over-drains.
	const minToPreserveInvariant = remainingTax - (remainingGross - refundAmount);
	const lowerBound = Math.max(0, minToPreserveInvariant);
	const upperBound = Math.min(refundAmount, remainingTax);
	return Math.min(Math.max(proportional, lowerBound), upperBound);
};
