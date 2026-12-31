import { EVM_NETWORKS, type EvmRegistryNetwork } from "../networks/registry";
import { defineRpcNetworks, type RpcNetworkConfig } from "../networks/rpc";
import { canonicalAddress, isValidConfiguredAddress } from "./address";

export const PROVIDER_ID = "EVM";

export interface ActiveNetworkConfig extends RpcNetworkConfig<EvmRegistryNetwork> {
	readonly refundSources?: readonly string[];
}

const parseRefundSources = (
	configuredSources: string,
): readonly string[] | null => {
	const trimmed = configuredSources.trim();
	if (trimmed === "") return [];
	const sources: string[] = [];
	for (const part of trimmed.split(",").map((entry) => entry.trim())) {
		const canonical = isValidConfiguredAddress(part)
			? canonicalAddress(part)
			: null;
		if (canonical === null) return null;
		sources.push(canonical);
	}
	return sources;
};

export const settings = defineRpcNetworks({
	providerId: PROVIDER_ID,
	networks: EVM_NETWORKS,
	canonicalAccount: canonicalAddress,
	validAddress: isValidConfiguredAddress,
	refundSources: parseRefundSources,
});
