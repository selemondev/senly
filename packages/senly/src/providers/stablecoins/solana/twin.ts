import { createHash } from "node:crypto";

import type { PaymentProviderAdapter } from "@/core/payments/contract";

import { SOLANA_NETWORKS, type StablecoinRegistryNetwork } from "../registry";
import { createStablecoinTwin, type StablecoinTwinTransfer } from "../twin";
import {
	canonicalSolanaAddress,
	canonicalSolanaTransaction,
	encodeBase58,
	solanaDestinationProblem,
	solanaSimulatedAccount,
} from "./address";
import { SOLANA_PROVIDER_ID } from "./settings";

export interface SolanaTwinInput {
	readonly networks?: readonly StablecoinRegistryNetwork[];
	readonly seed?: string;
	readonly initialHeight?: bigint;
	readonly transfers?: readonly StablecoinTwinTransfer[];
}

export const createSolanaTwin = (
	input: SolanaTwinInput = {},
): PaymentProviderAdapter =>
	createStablecoinTwin({
		id: SOLANA_PROVIDER_ID,
		family: "solana",
		networks: input.networks ?? SOLANA_NETWORKS,
		simulatedAccount: solanaSimulatedAccount,
		canonicalAddress: (_network, value) => canonicalSolanaAddress(value),
		addressBody: (_network, canonical) => canonical,
		destinationProblem: (_network, value) => solanaDestinationProblem(value),
		canonicalTransaction: (_network, value) =>
			canonicalSolanaTransaction(value),
		simulatedTransaction: (entropy) =>
			encodeBase58(createHash("sha512").update(entropy).digest()),
		seed: input.seed,
		initialHeight: input.initialHeight,
		transfers: input.transfers,
	});
