import type { PaymentProviderAdapter } from "@/core/payments/contract";
import type { LoadedPeerModule } from "@/core/providers/catalog";
import type { EnvSnapshot, ProvidersReport } from "@/core/providers/types";

import {
	createEvmAdapterFromEnv,
	createEvmTwin,
	createWatchOnlyEvmAdapterFromEnv,
	EVM_PROVIDER_ID,
	type ViemModule,
} from "./evm";

export {
	createChainAdapter,
	type ChainAdapterInput,
	type ConfiguredStablecoinNetwork,
} from "./adapter";
export {
	formatStablecoinAmount,
	isHighValueStablecoinTransfer,
	isOnStablecoinStep,
	validateStablecoinPrepareAmount,
} from "./amount";
export type {
	AssetId,
	ChainFamily,
	ConfiguredNetwork,
	FamilyPosition,
	NetworkId,
	ObservedTransfer,
	PaymentInstructions,
} from "./chain-family";
export {
	classifyTransportError,
	parseRetryAfterMs,
	STABLECOIN_ERROR_DEFINITIONS,
	STABLECOIN_PROVIDER_ERRORS,
	type ClassifiedTransportError,
	type StablecoinErrorCode,
} from "./errors";
export * from "./evm";
export { SOLANA_CATALOG_PEERS } from "./catalog";
export {
	amountMatchKey,
	matchKeysForAttempt,
	matchKeysForTransfer,
	referenceMatchKey,
	type AmountMatchKeyInput,
	type ReferenceMatchKeyInput,
} from "./match-keys";
export {
	EVM_LOCAL_CHAIN_ID,
	EVM_LOCAL_NETWORK_ID,
	EVM_LOCAL_NETWORK_SLUG,
	EVM_LOCAL_NETWORKS,
	EVM_LOCAL_USDC_ADDRESS,
	EVM_MAINNET_NETWORKS,
	EVM_NETWORKS,
	EVM_TESTNET_NETWORKS,
	FAMILIES,
	findEvmNetworkById,
	findEvmNetworkBySlug,
	STABLECOIN_ASSET_MAX,
	STABLECOIN_ASSET_MIN,
	STABLECOIN_ASSET_STEP,
	STABLECOIN_HIGH_VALUE_FROM,
	STABLECOIN_REQUEST_BUDGET,
	type EvmRegistryNetwork,
	type RequestBudget,
	type SolanaRegistryNetwork,
	type StablecoinFamily,
	type StablecoinRegistryAsset,
	type StablecoinRegistryNetwork,
} from "./registry";
export {
	CIRCLE_USDC_ADDRESSES_SOURCE,
	EVM_ASSET_EVIDENCE,
	EVM_NETWORK_EVIDENCE,
	REGISTRY_CHECKED_DATE,
	TETHER_USDT_ADDRESSES_SOURCE,
	type RegistryPin,
} from "./registry-evidence";
export { SourcePool, type SourcePoolOptions } from "./sources";
export * from "./solana";
export {
	createStablecoinTwin,
	type StablecoinTwinInput,
	type StablecoinTwinTransfer,
} from "./twin";

const isViemModule = (value: LoadedPeerModule | null): value is ViemModule =>
	value !== null &&
	"createPublicClient" in value &&
	"http" in value &&
	"parseAbiItem" in value &&
	"decodeEventLog" in value;

export interface ConfiguredStablecoinAdapters {
	readonly live: readonly PaymentProviderAdapter[];
	readonly watchOnly: readonly PaymentProviderAdapter[];
	readonly twins: readonly PaymentProviderAdapter[];
	readonly wording: readonly PaymentProviderAdapter[];
}

export const createConfiguredStablecoinAdapters = async (input: {
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly pins?: Readonly<Record<string, string>>;
	readonly loadPeer: (providerKey: string) => Promise<LoadedPeerModule | null>;
	readonly includeTwins: boolean;
}): Promise<ConfiguredStablecoinAdapters> => {
	const live: PaymentProviderAdapter[] = [];
	const watchOnly: PaymentProviderAdapter[] = [];
	const twins: PaymentProviderAdapter[] = [];
	const wording: PaymentProviderAdapter[] = [];

	const evmReport = input.report.providers.find(
		(provider) => provider.adapterId === EVM_PROVIDER_ID,
	);
	const evmTwin = createEvmTwin();
	wording.push(evmTwin);

	const hasWatchOnlyNetwork =
		evmReport?.networks.some(
			(network) =>
				network.state === "account_pending" &&
				network.reasons.some(
					(reason) => reason.kind === "receiving_account_changed",
				),
		) ?? false;

	if (evmReport && (evmReport.status === "active" || hasWatchOnlyNetwork)) {
		const loaded = await input.loadPeer(evmReport.key);
		if (isViemModule(loaded)) {
			if (evmReport.status === "active") {
				const adapter = createEvmAdapterFromEnv({
					env: input.env,
					report: input.report,
					viem: loaded,
				});
				if (adapter !== null) live.push(adapter);
			}
			if (hasWatchOnlyNetwork) {
				const watcher = createWatchOnlyEvmAdapterFromEnv({
					env: input.env,
					report: input.report,
					pins: input.pins,
					viem: loaded,
				});
				if (watcher !== null) watchOnly.push(watcher);
			}
		}
	} else if (input.includeTwins) {
		twins.push(evmTwin);
	}

	return { live, watchOnly, twins, wording };
};

export const createStablecoinAdapterForCheck = async (input: {
	readonly adapterId: string;
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly loadPeer: (providerKey: string) => Promise<LoadedPeerModule | null>;
}): Promise<PaymentProviderAdapter | null> => {
	if (input.adapterId !== EVM_PROVIDER_ID) return null;
	const evmReport = input.report.providers.find(
		(provider) => provider.adapterId === EVM_PROVIDER_ID,
	);
	if (evmReport?.status !== "active") return null;
	const loaded = await input.loadPeer(evmReport.key);
	if (!isViemModule(loaded)) return null;
	return createEvmAdapterFromEnv({
		env: input.env,
		report: input.report,
		viem: loaded,
	});
};
