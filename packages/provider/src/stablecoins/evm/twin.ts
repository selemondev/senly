import { createHash } from "node:crypto";

import {
	EVM_NETWORKS,
	type StablecoinRegistryNetwork,
} from "../networks/registry";
import { defineStablecoinTwin, type TwinOptions } from "../twin";
import { identity } from "./address";
import { PROVIDER_ID } from "./settings";

export type EvmTwinInput = TwinOptions<StablecoinRegistryNetwork>;

export const createEvmTwin = defineStablecoinTwin<StablecoinRegistryNetwork>({
	id: PROVIDER_ID,
	family: "evm",
	networks: EVM_NETWORKS,
	...identity,
	simulatedTransaction: (entropy) =>
		`0x${createHash("sha256").update(entropy).digest("hex")}`,
});
