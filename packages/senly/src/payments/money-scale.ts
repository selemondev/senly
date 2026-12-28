import { ApiError } from "@senly/errors";
import {
	currencyExponent,
	formatMoney,
	money,
	parseCurrency,
} from "@senly/shared";

import { publishedAmountStep } from "@/core/providers/published-provider";
import { exactInteger } from "@/core/utils/exact-integer";

import { fromBaseUnits } from "./asset-amount";
import type { ProviderAsset } from "./contract";
import type { AmountRules, PaymentMethodRouter } from "./payment-method-router";

export const defaultAmountStep = publishedAmountStep;

const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? a : gcd(b, a % b));

export const assetMinorStep = (asset: ProviderAsset): number => {
	if (asset.step <= 0n) throw new RangeError("Asset step must be positive");
	const digits = asset.decimals - currencyExponent(asset.unit);
	const scale = 10n ** BigInt(Math.abs(digits));
	return exactInteger(
		digits < 0 ? asset.step * scale : asset.step / gcd(asset.step, scale),
	);
};

export const assetMinorMinimum = (asset: ProviderAsset): number => {
	const digits = asset.decimals - currencyExponent(asset.unit);
	const min =
		digits >= 0
			? (asset.min + 10n ** BigInt(digits) - 1n) / 10n ** BigInt(digits)
			: asset.min * 10n ** BigInt(-digits);
	return Math.max(0, exactInteger(min));
};

export const providerAmountStep = (
	router:
		| Pick<PaymentMethodRouter, "amountRulesForProvider">
		| null
		| undefined,
	provider: string | undefined,
	currency: string | undefined,
): number => {
	if (!currency) return publishedAmountStep();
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

const amountStep = (step: number): bigint => {
	if (!Number.isSafeInteger(step) || step <= 0)
		throw new RangeError("Amount step must be a positive safe integer");
	return BigInt(step);
};

export const minorUnitsToStepUnits = (
	minorUnits: number,
	step: number,
): number => {
	const amount = BigInt(exactInteger(minorUnits));
	const size = amountStep(step);
	return Number(amount / size + (amount % size > 0n ? 1n : 0n));
};

export const stepUnitsToMinorUnits = (units: number, step: number): number =>
	exactInteger(BigInt(exactInteger(units)) * amountStep(step));

export const quantizeToAmountStep = (
	minorUnits: number,
	step: number,
): number =>
	stepUnitsToMinorUnits(minorUnitsToStepUnits(minorUnits, step), step);

export const floorToAmountStep = (minorUnits: number, step: number): number =>
	stepUnitsToMinorUnits(-minorUnitsToStepUnits(-minorUnits, step), step);

export const refuseAmountOffStep = (
	minorUnits: number,
	currency: string,
	rules: AmountRules,
	subject = "Amount",
	param = "amount",
): void => {
	if (!isOnAmountStep(minorUnits, rules.step)) {
		const formatted = Number.isSafeInteger(minorUnits)
			? ` (${formatMoney(money(minorUnits, parseCurrency(currency)))})`
			: "";
		throw new ApiError(
			`${subject} is ${minorUnits} minor units${formatted}, but payments in ${currency} take a multiple of ${rules.step} minor units`,
			"INVALID_AMOUNT",
			400,
			{ param, amount: minorUnits, step: rules.step },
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
		const step = assetMinorStep(asset);
		const minimum = assetMinorMinimum(asset);
		throw new ApiError(
			`Amount is ${minorUnits} minor units, but ${asset.symbol} takes a multiple of ${step} minor units of at least ${minimum}`,
			"INVALID_AMOUNT",
			400,
			{
				param: "amount",
				amount: minorUnits,
				step,
				minimum,
			},
		);
	}
};
