import type { PaymentProviderAdapter } from "@/core/payments/contract";

import { createChainAdapter } from "../adapter";
import type { StablecoinRegistryAsset, TronRegistryNetwork } from "../registry";
import type { SourcePoolOptions } from "../sources";
import {
	createTronFamily,
	type TronFamilyInput,
	type TronFamilySource,
} from "./family";
import { TRON_PROVIDER_ID } from "./settings";

export {
	canonicalTronAddress,
	canonicalTronTransaction,
	TRON_ZERO_ADDRESS,
	tronAddressBody,
	tronAddressFromBody,
	tronChainReference,
	tronDestinationProblem,
	tronSimulatedAccount,
} from "./address";
export {
	createTronFamily,
	type TronFamilyAssetConfig,
	type TronFamilyInput,
	type TronFamilyNetworkConfig,
	type TronFamilySource,
} from "./family";
export {
	TRON_PROVIDER_ID,
	tronNetworkVariables,
	tronSources,
	validateTronNetwork,
	type TronNetworkVariables,
} from "./settings";
export { createTronTwin, type TronTwinInput } from "./twin";

export interface TronActiveNetworkConfig {
	readonly network: TronRegistryNetwork;
	readonly receivingAccount: string;
	readonly sources: readonly TronFamilySource[];
	readonly assets: readonly StablecoinRegistryAsset[];
}

export interface CreateTronAdapterInput {
	readonly networks: readonly TronActiveNetworkConfig[];
	readonly fetchFn?: TronFamilyInput["fetchFn"];
	readonly maxScanTransactions?: number;
	readonly now?: TronFamilyInput["now"];
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createTronAdapter = (
	input: CreateTronAdapterInput,
): PaymentProviderAdapter =>
	createChainAdapter({
		id: TRON_PROVIDER_ID,
		family: createTronFamily({
			fetchFn: input.fetchFn,
			maxScanTransactions: input.maxScanTransactions,
			now: input.now,
			networks: input.networks.map((item) => ({
				id: item.network.id,
				chainReference: item.network.id.slice(item.network.id.indexOf(":") + 1),
				sources: item.sources,
				receivingAccount: item.receivingAccount,
				stallAfterSeconds: item.network.stall_after_seconds,
				assets: item.assets.map((asset) => ({
					id: asset.id,
					contract: asset.canonicalAddress,
					decimals: asset.decimals,
				})),
			})),
		}),
		networks: input.networks.map((item) => ({
			network: item.network,
			receivingAccount: item.receivingAccount,
			assets: item.assets,
			sources: item.sources.length,
		})),
		sourcePoolOptions: input.sourcePoolOptions,
		watchOnly: input.watchOnly,
	});
