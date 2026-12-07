import { ApiError } from "@senly/errors";
import { LedgerAccount, TaxBehavior } from "@senly/shared";

import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import {
	BASIS_POINTS_DENOMINATOR,
	floorShareOfAmount,
	percentToBasisPoints,
} from "@/core/utils/basis-points";

export const VAT_BASES = ["cash", "accrual"] as const;

export type VatBasis = (typeof VAT_BASES)[number];

export const isVatBasis = (
	value: string | null | undefined,
): value is VatBasis => value === "cash" || value === "accrual";

export const parseVatBasis = (
	value: string | null | undefined,
): VatBasis | null => (isVatBasis(value) ? value : null);

export interface VatCollectionInvoice {
	vatBasis?: VatBasis | null;
	hasRelief?: boolean;
}

export type VatCollectionAccount =
	| LedgerAccount.VAT_PAYABLE
	| LedgerAccount.CUSTOMER_RECEIVABLE;

export const vatCollectionAccount = (
	invoice?: VatCollectionInvoice | null,
): VatCollectionAccount =>
	invoice?.vatBasis === "accrual" && !invoice.hasRelief
		? LedgerAccount.CUSTOMER_RECEIVABLE
		: LedgerAccount.VAT_PAYABLE;

export const getVatBasis = (options: SenlyOptions): VatBasis =>
	options.tax?.vatBasis ?? "cash";

export const resolveVatBasis = async (
	adapter: Pick<DBAdapter, "findOne">,
	options: Pick<SenlyOptions, "tax">,
): Promise<VatBasis> => {
	if (options.tax?.vatBasis !== undefined) {
		return options.tax.vatBasis;
	}
	try {
		const cashInvoice = await adapter.findOne({
			model: "invoices",
			where: [{ field: "vat_basis", value: "cash" }],
			select: ["id"],
		});
		return cashInvoice ? "cash" : "accrual";
	} catch {
		return "cash";
	}
};

export const productTaxAmount = (amount: number, taxRate: number): number =>
	floorShareOfAmount(amount, taxRate);

export type LineTaxInput = {
	amount: number;
	taxRate: number;
	taxBehavior: `${TaxBehavior}`;
	productId: string;
	priceId?: string | undefined;
	customerId?: string | undefined;
	currency: string;
};

export type LineTax = { amount: number; taxAmount: number };

export const inclusiveLineTax = (gross: number, taxRate: number): LineTax => {
	const divisor =
		2n * BigInt(BASIS_POINTS_DENOMINATOR + percentToBasisPoints(taxRate));
	const magnitude = BigInt(Math.abs(gross));
	const net =
		(2n * magnitude * BigInt(BASIS_POINTS_DENOMINATOR) + divisor / 2n) /
		divisor;
	const amount = Number(net * BigInt(Math.sign(gross)));
	return { amount, taxAmount: gross - amount };
};

export type LineTaxCalculator = (input: LineTaxInput) => LineTax;

export const lineTaxCalculator = (
	options: Pick<SenlyOptions, "plugins">,
): LineTaxCalculator | undefined =>
	options.plugins?.find((plugin) => plugin.calculateLineTax)?.calculateLineTax;

export const calculateLineTax = (
	input: LineTaxInput,
	calculator: LineTaxCalculator | undefined,
): LineTax => {
	if (!calculator) {
		return input.taxBehavior === TaxBehavior.INCLUSIVE
			? inclusiveLineTax(input.amount, input.taxRate)
			: {
					amount: input.amount,
					taxAmount: productTaxAmount(input.amount, input.taxRate),
				};
	}
	const result = calculator(input);
	const sign = Math.sign(input.amount);
	if (
		!Number.isSafeInteger(result?.amount) ||
		!Number.isSafeInteger(result.taxAmount) ||
		Math.sign(result.taxAmount) * sign < 0 ||
		Math.abs(result.taxAmount) > Math.abs(input.amount) ||
		(result.amount !== input.amount &&
			result.amount + result.taxAmount !== input.amount)
	) {
		throw new ApiError(
			`calculateLineTax returned an invalid result for product ${input.productId}: amount and taxAmount must be integers with the sign of the line amount, taxAmount at most the line amount, and either amount must equal the line amount (tax on top) or amount plus taxAmount must equal it (tax included)`,
			"INVALID_LINE_TAX",
			500,
		);
	}
	return { amount: result.amount, taxAmount: result.taxAmount };
};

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
