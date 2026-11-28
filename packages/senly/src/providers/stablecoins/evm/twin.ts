import { createHash } from "node:crypto";

import type { PaymentProviderAdapter } from "@/core/payments/contract";

import { EVM_NETWORKS, type StablecoinRegistryNetwork } from "../registry";
import { createStablecoinTwin, type StablecoinTwinTransfer } from "../twin";
import {
	canonicalEvmAddress,
	canonicalEvmTransaction,
	evmAddressBody,
	evmDestinationProblem,
	evmSimulatedAccount,
} from "./address";
import { EVM_PROVIDER_ID } from "./settings";

export interface EvmTwinInput {
	readonly networks?: readonly StablecoinRegistryNetwork[];
	readonly seed?: string;
	readonly initialHeight?: bigint;
	readonly transfers?: readonly StablecoinTwinTransfer[];
}

export const createEvmTwin = (
	input: EvmTwinInput = {},
): PaymentProviderAdapter =>
	createStablecoinTwin({
		id: EVM_PROVIDER_ID,
		family: "evm",
		networks: input.networks ?? EVM_NETWORKS,
		simulatedAccount: evmSimulatedAccount,
		canonicalAddress: (_network, value) => canonicalEvmAddress(value),
		addressBody: (_network, canonical) => evmAddressBody(canonical),
		destinationProblem: (_network, value) => evmDestinationProblem(value),
		canonicalTransaction: (_network, value) => canonicalEvmTransaction(value),
		simulatedTransaction: (entropy) =>
			`0x${createHash("sha256").update(entropy).digest("hex")}`,
		seed: input.seed,
		initialHeight: input.initialHeight,
		transfers: input.transfers,
	});
