import { ApiError } from "@senly/errors";
import {
	currencyExponent,
	formatMoney,
	money,
	parseCurrency,
} from "@senly/shared";

import { PUBLISHED_CURRENCY } from "@/core/schemas/versions/2026-11-26/api/published-currency";

import { fromBaseUnits } from "./asset-amount";
import type { ProviderAsset } from "./contract";
import type { AmountRules, PaymentMethodRouter } from "./payment-method-router";

export const defaultAmountStep = (currency: string): number =>
	currency === PUBLISHED_CURRENCY ? 10 ** currencyExponent(currency) : 1;

export const providerAmountStep = (
	router:
		| Pick<PaymentMethodRouter, "amountRulesForProvider">
		| null
		| undefined,
	provider: string | undefined,
	currency: string | undefined,
): number => {
	if (!currency) return 100;
	if (provider && router) {
		const rules = router.amountRulesForProvider(provider, currency);
		if (rules) return rules.step;
	}
	return defaultAmountStep(currency);
};

export const isOnAmountStep = (minorUnits: number, step: number): boolean =>
	Number.isSafeInteger(minorUnits) &&
	Number.isSafeInteger(step) &&
	step > 0 &&
	minorUnits % step === 0;

export const minorUnitsToStepUnits = (
	minorUnits: number,
	step: number,
): number => Math.ceil(minorUnits / step);

export const stepUnitsToMinorUnits = (units: number, step: number): number =>
	Math.round(units * step);

export const quantizeToAmountStep = (
	minorUnits: number,
	step: number,
): number =>
	stepUnitsToMinorUnits(minorUnitsToStepUnits(minorUnits, step), step);

export const floorToAmountStep = (minorUnits: number, step: number): number =>
	Math.floor(minorUnits / step) * step;

export const refuseAmountOffStep = (
	minorUnits: number,
	currency: string,
	rules: AmountRules,
	subject = "Amount",
): void => {
	if (!isOnAmountStep(minorUnits, rules.step)) {
		const formatted = Number.isSafeInteger(minorUnits)
			? ` (${formatMoney(money(minorUnits, parseCurrency(currency)))})`
			: "";
		throw new ApiError(
			`${subject} is ${minorUnits} minor units${formatted}, but payments in ${currency} take a multiple of ${rules.step} minor units`,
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
