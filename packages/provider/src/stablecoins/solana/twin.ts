import { createHash } from "node:crypto";

import {
	SOLANA_NETWORKS,
	type StablecoinRegistryNetwork,
} from "../networks/registry";
import { encodeBase58 } from "../primitives/base58";
import { defineStablecoinTwin, type TwinOptions } from "../twin";
import { identity } from "./address";
import { PROVIDER_ID } from "./settings";

export type SolanaTwinInput = TwinOptions<StablecoinRegistryNetwork>;

export const createSolanaTwin = defineStablecoinTwin<StablecoinRegistryNetwork>(
	{
		id: PROVIDER_ID,
		family: "solana",
		networks: SOLANA_NETWORKS,
		...identity,
		simulatedTransaction: (entropy) =>
			encodeBase58(createHash("sha512").update(entropy).digest()),
	},
);
