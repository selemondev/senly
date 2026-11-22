import { currencyExponent, type Money, money } from "@senly/shared";

import type { ProviderAsset } from "./contract/network";

type AssetScale = Pick<ProviderAsset, "decimals" | "step" | "unit">;

export interface FromBaseUnits {
	value: Money;
	remainder: bigint;
}

const ceilDiv = (dividend: bigint, divisor: bigint): bigint =>
	(dividend + divisor - 1n) / divisor;

const scaleDigits = (asset: AssetScale): number =>
	asset.decimals - currencyExponent(asset.unit);

export const toBaseUnits = (value: Money, asset: AssetScale): bigint => {
	if (asset.unit !== value.currency) {
		throw new TypeError(
			`Money in ${value.currency} cannot be paid with an asset counted in ${asset.unit}`,
		);
	}
	if (!Number.isSafeInteger(value.amount) || value.amount < 0) {
		throw new RangeError(
			`Money amount ${value.amount} ${value.currency} is not a non-negative safe integer`,
		);
	}
	if (asset.step <= 0n) {
		throw new RangeError(`Asset step ${asset.step} must be positive`);
	}
	const digits = scaleDigits(asset);
	const amount = BigInt(value.amount);
	const baseUnits =
		digits >= 0
			? amount * 10n ** BigInt(digits)
			: ceilDiv(amount, 10n ** BigInt(-digits));
	return ceilDiv(baseUnits, asset.step) * asset.step;
};

export const fromBaseUnits = (
	baseUnits: bigint,
	asset: AssetScale,
): FromBaseUnits => {
	if (baseUnits < 0n) {
		throw new RangeError(`Base units ${baseUnits} must not be negative`);
	}
	const digits = scaleDigits(asset);
	const scale = 10n ** BigInt(Math.abs(digits));
	const minorUnits = digits >= 0 ? baseUnits / scale : baseUnits * scale;
	const remainder = digits >= 0 ? baseUnits % scale : 0n;
	if (minorUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
		throw new RangeError(
			`Base units ${baseUnits} exceed the safe integer range of ${asset.unit} minor units`,
		);
	}
	return { value: money(Number(minorUnits), asset.unit), remainder };
};
