import {
	type ProviderAsset,
	toMajorUnitString,
} from "@/core/payments/contract";

import type { StablecoinRegistryNetwork } from "./registry";

export const isOnStablecoinStep = (
	amount: bigint,
	asset: Pick<ProviderAsset, "step">,
): boolean => amount >= 0n && asset.step > 0n && amount % asset.step === 0n;

export const validateStablecoinPrepareAmount = (
	expectedAmount: bigint,
	offset: bigint,
	asset: Pick<ProviderAsset, "step" | "min" | "max">,
): "INVALID_AMOUNT" | "PAYMENT_AMOUNT_EXCEEDS_LIMIT" | null => {
	if (expectedAmount < 0n || offset < 0n) return "INVALID_AMOUNT";
	if (offset > 0n && offset >= asset.step) return "INVALID_AMOUNT";
	if (asset.max !== null && expectedAmount > asset.max) {
		return "PAYMENT_AMOUNT_EXCEEDS_LIMIT";
	}
	if (
		!isOnStablecoinStep(expectedAmount, asset) ||
		expectedAmount < asset.min
	) {
		return "INVALID_AMOUNT";
	}
	return null;
};

export const formatStablecoinAmount = (
	amount: bigint,
	asset: ProviderAsset,
): string => toMajorUnitString(amount, asset);

export const isHighValueStablecoinTransfer = (
	amount: bigint,
	network: Pick<StablecoinRegistryNetwork, "high_value_from">,
): boolean => amount >= network.high_value_from;
