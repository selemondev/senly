import {
	SOLANA_NETWORKS,
	type SolanaRegistryNetwork,
} from "../networks/registry";
import { defineRpcNetworks, type RpcNetworkConfig } from "../networks/rpc";
import { canonicalAddress } from "./address";

export const PROVIDER_ID = "SOLANA";

export type ActiveNetworkConfig = RpcNetworkConfig<SolanaRegistryNetwork>;

export const settings = defineRpcNetworks({
	providerId: PROVIDER_ID,
	networks: SOLANA_NETWORKS,
	canonicalAccount: canonicalAddress,
	validAddress: (address) => canonicalAddress(address) !== null,
});
