import type { SenlyOptions } from "@/core/types/init";

export type VatBasis = "cash" | "accrual";

export const getVatBasis = (options: SenlyOptions): VatBasis =>
	options.tax?.vatBasis ?? "cash";

export const productTaxAmount = (amount: number, taxRate: number): number =>
	Math.floor((amount * taxRate) / 100);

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

const cumulativeTaxPortion = (
	paid: number,
	invoiceTotal: number,
	invoiceTax: number,
): number => {
	if (paid >= invoiceTotal) {
		return invoiceTax;
	}
	return largestRemainderSplit(Math.max(paid, 0), [
		invoiceTotal - invoiceTax,
		invoiceTax,
	])[1]!;
};

export const captureTaxPortion = ({
	gross,
	invoiceTotal,
	invoiceTax,
	paidBefore = 0,
}: {
	gross: number;
	invoiceTotal: number;
	invoiceTax: number;
	paidBefore?: number;
}): number => {
	if (invoiceTax <= 0 || invoiceTotal <= 0) {
		return 0;
	}
	if (invoiceTax > invoiceTotal) {
		throw new Error(
			`Invoice tax (${invoiceTax}) exceeds invoice total (${invoiceTotal}).`,
		);
	}
	return (
		cumulativeTaxPortion(paidBefore + gross, invoiceTotal, invoiceTax) -
		cumulativeTaxPortion(paidBefore, invoiceTotal, invoiceTax)
	);
};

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
	if (refundAmount >= remainingGross) {
		return remainingTax;
	}
	const proportional = largestRemainderSplit(refundAmount, [
		capturedGross - capturedTax,
		capturedTax,
	])[1]!;
	const minToPreserveInvariant = remainingTax - (remainingGross - refundAmount);
	const lowerBound = Math.max(0, minToPreserveInvariant);
	const upperBound = Math.min(refundAmount, remainingTax);
	return Math.min(Math.max(proportional, lowerBound), upperBound);
};
