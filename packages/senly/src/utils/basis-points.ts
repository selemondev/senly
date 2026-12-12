import { exactInteger } from "@/core/utils/exact-integer";
export const BASIS_POINTS_PER_PERCENT = 100;
export const BASIS_POINTS_DENOMINATOR = 10_000;

export const percentToBasisPoints = (percent: number): number =>
	Math.round(percent * BASIS_POINTS_PER_PERCENT);

export const basisPointsToPercent = (basisPoints: number): number =>
	basisPoints / BASIS_POINTS_PER_PERCENT;

export const hasAtMostTwoDecimals = (percent: number): boolean =>
	Number.isFinite(percent) &&
	percentToBasisPoints(percent) / BASIS_POINTS_PER_PERCENT === percent;

export const floorShareOfAmount = (amount: number, percent: number): number => {
	const scaled =
		BigInt(exactInteger(amount)) *
		BigInt(exactInteger(percentToBasisPoints(percent)));
	const denominator = BigInt(BASIS_POINTS_DENOMINATOR);
	return exactInteger(
		scaled / denominator - (scaled % denominator < 0n ? 1n : 0n),
	);
};

export const productTaxPercent = (
	product:
		| {
				tax?: number | null | undefined;
				tax_basis_points?: number | null | undefined;
		  }
		| null
		| undefined,
): number =>
	product?.tax_basis_points != null
		? basisPointsToPercent(product.tax_basis_points)
		: (product?.tax ?? 0);

export interface ProductTaxColumns {
	tax: number;
	tax_basis_points: number;
}

export const productTaxColumns = (percent: number): ProductTaxColumns => ({
	tax: Math.round(percent),
	tax_basis_points: percentToBasisPoints(percent),
});

export const discountValue = (discount: {
	type?: string;
	value?: number;
	percent_off?: number | null | undefined;
	amount_off?: number | null | undefined;
	percent_basis_points?: number | null | undefined;
}): number => {
	if (discount.type === "PERCENTAGE") {
		if (discount.percent_basis_points != null) {
			return basisPointsToPercent(discount.percent_basis_points);
		}
		if (discount.percent_off != null) {
			return discount.percent_off;
		}
		return discount.value ?? 0;
	}
	if (discount.amount_off != null) {
		return discount.amount_off;
	}
	return discount.value ?? 0;
};

export const discountValueColumns = (
	type: string,
	value: number,
): {
	value: number;
	percent_off: number | null;
	amount_off: number | null;
	percent_basis_points: number | null;
} =>
	type === "PERCENTAGE"
		? {
				value: Math.max(1, Math.round(value)),
				percent_off: Math.max(1, Math.round(value)),
				amount_off: null,
				percent_basis_points: percentToBasisPoints(value),
			}
		: {
				value,
				percent_off: null,
				amount_off: value,
				percent_basis_points: null,
			};
