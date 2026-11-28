import { createHash } from "node:crypto";

import type { PaymentProviderAdapter } from "@/core/payments/contract";

import { TRON_NETWORKS, type TronRegistryNetwork } from "../registry";
import { createStablecoinTwin, type StablecoinTwinTransfer } from "../twin";
import {
	canonicalTronAddress,
	canonicalTronTransaction,
	tronDestinationProblem,
	tronSimulatedAccount,
} from "./address";
import { TRON_PROVIDER_ID } from "./settings";

export interface TronTwinInput {
	readonly networks?: readonly TronRegistryNetwork[];
	readonly seed?: string;
	readonly initialHeight?: bigint;
	readonly transfers?: readonly StablecoinTwinTransfer[];
}

export const createTronTwin = (
	input: TronTwinInput = {},
): PaymentProviderAdapter =>
	createStablecoinTwin({
		id: TRON_PROVIDER_ID,
		family: "tron",
		networks:
			input.networks ??
			TRON_NETWORKS.filter((network) => network.slug === "tron_nile"),
		simulatedAccount: tronSimulatedAccount,
		canonicalAddress: (_network, value) => canonicalTronAddress(value),
		addressBody: (_network, canonical) => canonical.slice(1),
		destinationProblem: (_network, value) => tronDestinationProblem(value),
		canonicalTransaction: (_network, value) => canonicalTronTransaction(value),
		simulatedTransaction: (entropy) =>
			createHash("sha256").update(entropy).digest("hex"),
		seed: input.seed,
		initialHeight: input.initialHeight,
		transfers: input.transfers,
	});
