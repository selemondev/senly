import type {
	EnvSnapshot,
	LoadedPeerModule,
	ProvidersReport,
} from "../../configuration/catalog";
import {
	type ConfiguredStablecoinNetwork,
	createChainAdapter,
} from "../adapter";
import type { PaymentProviderAdapter } from "../contract";
import type { SourcePoolOptions } from "../networks/source-pool";
import { createEvmFamily } from "./family";
import {
	EVM_PROVIDER_ID,
	type EvmActiveNetworkConfig,
	parseActiveEvmNetworks,
	parseWatchOnlyEvmNetworks,
} from "./settings";
import type { ViemModule } from "./viem-types";

export {
	canonicalEvmAddress,
	evmSimulatedAccount,
	isValidConfiguredEvmAddress,
	toEip55Address,
} from "./address";
export {
	createEvmFamily,
	type EvmFamilyAssetConfig,
	type EvmFamilyInput,
	type EvmFamilyNetworkConfig,
} from "./family";
export {
	EVM_PROVIDER_ID,
	type EvmActiveNetworkConfig,
	type EvmNetworkVariables,
	evmNetworkVariables,
	isPublicRpcHost,
	parseActiveEvmNetworks,
	parseRpcUrls,
	parseWatchOnlyEvmNetworks,
	validateEvmNetwork,
} from "./settings";
export { createEvmTwin, type EvmTwinInput } from "./twin";
export type { ViemModule } from "./viem-types";

export interface CreateEvmAdapterInput {
	readonly viem: ViemModule;
	readonly now?: () => Date;
	readonly networks: readonly EvmActiveNetworkConfig[];
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxBlockRange?: bigint;
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createEvmAdapter = (
	input: CreateEvmAdapterInput,
): PaymentProviderAdapter => {
	const family = createEvmFamily({
		viem: input.viem,
		now: input.now,
		networks: input.networks.map((item) => ({
			id: item.network.id,
			chainId: item.network.chainId,
			rpcUrls: item.rpcUrls,
			receivingAccount: item.receivingAccount,
			stallAfterSeconds: item.network.stall_after_seconds,
			local: item.network.local === true,
			assets: item.assets.map((asset) => ({
				id: asset.id,
				canonicalAddress: asset.canonicalAddress,
				symbol: asset.symbol,
				decimals: asset.decimals,
				x402:
					asset.x402 === undefined
						? undefined
						: {
								...asset.x402.domain,
								min: asset.x402.min,
								max: asset.x402.max,
							},
			})),
		})),
		fetchFn: input.fetchFn,
		maxBlockRange: input.maxBlockRange,
	});
	const configured: ConfiguredStablecoinNetwork[] = input.networks.map(
		(item) => ({
			network: item.network,
			receivingAccount: item.receivingAccount,
			assets: item.assets,
			sources: item.rpcUrls.length,
			refundSources: item.refundSources,
		}),
	);
	return createChainAdapter({
		id: EVM_PROVIDER_ID,
		family,
		networks: configured,
		sourcePoolOptions: input.sourcePoolOptions,
		watchOnly: input.watchOnly,
	});
};

export const createWatchOnlyEvmAdapterFromEnv = (input: {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly pins: Readonly<Record<string, string>> | undefined;
	readonly viem: ViemModule;
	readonly now?: () => Date;
	readonly fetchFn?: CreateEvmAdapterInput["fetchFn"];
	readonly maxBlockRange?: bigint;
	readonly sourcePoolOptions?: SourcePoolOptions;
}): PaymentProviderAdapter | null => {
	const networks = parseWatchOnlyEvmNetworks(
		input.env,
		input.report,
		input.pins,
	);
	if (networks.length === 0) return null;
	return createEvmAdapter({
		viem: input.viem,
		now: input.now,
		networks,
		fetchFn: input.fetchFn,
		maxBlockRange: input.maxBlockRange,
		sourcePoolOptions: input.sourcePoolOptions,
		watchOnly: true,
	});
};

export const createEvmAdapterFromEnv = (input: {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly viem: ViemModule;
	readonly now?: () => Date;
	readonly fetchFn?: CreateEvmAdapterInput["fetchFn"];
	readonly maxBlockRange?: bigint;
	readonly sourcePoolOptions?: SourcePoolOptions;
}): PaymentProviderAdapter | null => {
	const networks = parseActiveEvmNetworks(input.env, input.report);
	if (networks.length === 0) return null;
	return createEvmAdapter({
		viem: input.viem,
		now: input.now,
		networks,
		fetchFn: input.fetchFn,
		maxBlockRange: input.maxBlockRange,
		sourcePoolOptions: input.sourcePoolOptions,
	});
};

export const isViemModule = (
	value: LoadedPeerModule | null,
): value is ViemModule =>
	value !== null &&
	"createPublicClient" in value &&
	"http" in value &&
	"parseAbiItem" in value &&
	"decodeEventLog" in value;
