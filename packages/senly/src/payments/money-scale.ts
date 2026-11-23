import { ApiError } from "@senly/errors";
import { currencyExponent } from "@senly/shared";

import { fromBaseUnits } from "./asset-amount";
import type { ProviderAsset } from "./contract";
import type { AmountRules } from "./payment-method-router";

export const KES_MINOR_UNITS_PER_SHILLING = 100;

/** Rounds up so a sub-shilling remainder never requests less than is owed. */
export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings * KES_MINOR_UNITS_PER_SHILLING);

export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

export const minorUnitsToShillingText = (minorUnits: number): string =>
	isWholeShillingAmount(minorUnits)
		? String(minorUnits / KES_MINOR_UNITS_PER_SHILLING)
		: (minorUnits / KES_MINOR_UNITS_PER_SHILLING).toFixed(2);

export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));

export const DARAJA_MAX_TRANSACTION_MINOR_UNITS =
	250_000 * KES_MINOR_UNITS_PER_SHILLING;

export const refuseAmountAboveDarajaLimit = (minorUnits: number): void => {
	if (minorUnits > DARAJA_MAX_TRANSACTION_MINOR_UNITS) {
		throw new ApiError(
			`Amount ${minorUnits} is above the M-PESA limit of ${DARAJA_MAX_TRANSACTION_MINOR_UNITS} (KES 250,000) per payment`,
			"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			400,
			{ amount: minorUnits, limit: DARAJA_MAX_TRANSACTION_MINOR_UNITS },
		);
	}
};

export const refuseAmountNotWholeShillings = (
	minorUnits: number,
	subject = "Amount",
): void => {
	if (!isWholeShillingAmount(minorUnits)) {
		throw new ApiError(
			`${subject} is ${minorUnits} minor units (KES ${minorUnitsToShillingText(minorUnits)}), but M-PESA charges whole shillings; use a multiple of ${KES_MINOR_UNITS_PER_SHILLING} minor units`,
			"INVALID_AMOUNT",
			400,
			{ param: "amount", amount: minorUnits },
		);
	}
};

export const refuseAmountOffStep = (
	minorUnits: number,
	currency: string,
	rules: AmountRules,
): void => {
	if (!Number.isSafeInteger(minorUnits) || minorUnits % rules.step !== 0) {
		throw new ApiError(
			`Amount is ${minorUnits} minor units, but payments in ${currency} take a multiple of ${rules.step} minor units`,
			"INVALID_AMOUNT",
			400,
			{ param: "amount", amount: minorUnits, step: rules.step },
		);
	}
};

const exactBaseUnits = (
	minorUnits: number,
	asset: ProviderAsset,
): bigint | null => {
	if (!Number.isSafeInteger(minorUnits) || minorUnits < 0) return null;
	const digits = asset.decimals - currencyExponent(asset.unit);
	const amount = BigInt(minorUnits);
	if (digits >= 0) return amount * 10n ** BigInt(digits);
	const scale = 10n ** BigInt(-digits);
	return amount % scale === 0n ? amount / scale : null;
};

export const refuseUnchargeableAmount = (
	minorUnits: number,
	asset: ProviderAsset,
): void => {
	const baseUnits = exactBaseUnits(minorUnits, asset);
	const minorOf = (value: bigint) => fromBaseUnits(value, asset).value.amount;
	if (asset.max !== null && baseUnits !== null && baseUnits > asset.max) {
		const limit = minorOf(asset.max);
		throw new ApiError(
			`Amount ${minorUnits} is above the ${asset.symbol} limit of ${limit} minor units per payment`,
			"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			400,
			{ amount: minorUnits, limit },
		);
	}
	if (
		baseUnits === null ||
		baseUnits % asset.step !== 0n ||
		baseUnits < asset.min
	) {
		throw new ApiError(
			`Amount is ${minorUnits} minor units, but ${asset.symbol} takes a multiple of ${minorOf(asset.step)} minor units of at least ${minorOf(asset.min)}`,
			"INVALID_AMOUNT",
			400,
			{
				param: "amount",
				amount: minorUnits,
				step: minorOf(asset.step),
				minimum: minorOf(asset.min),
			},
		);
	}
};

export const minorUnitsToWholeShillings = (minorUnits: number): number => {
	refuseAmountNotWholeShillings(minorUnits);
	return minorUnits / KES_MINOR_UNITS_PER_SHILLING;
};
