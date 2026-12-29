import { createHash } from "node:crypto";

import { TRON_NETWORKS, type TronRegistryNetwork } from "../networks/registry";
import { defineStablecoinTwin, type TwinOptions } from "../twin";
import { identity } from "./address";
import { PROVIDER_ID } from "./settings";

export type TronTwinInput = TwinOptions<TronRegistryNetwork>;

export const createTronTwin = defineStablecoinTwin<TronRegistryNetwork>({
	id: PROVIDER_ID,
	family: "tron",
	networks: TRON_NETWORKS.filter((network) => network.slug === "tron_nile"),
	...identity,
	simulatedTransaction: (entropy) =>
		createHash("sha256").update(entropy).digest("hex"),
});
