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
import {
	createSolanaAdapter,
	createSolanaTwin,
	isSolanaTokenModule,
	parseActiveSolanaNetworks,
	parseWatchOnlySolanaNetworks,
	SOLANA_PROVIDER_ID,
	type SolanaFamilyInput,
} from "./solana";
import {
	createTronAdapter,
	createTronTwin,
	parseActiveTronNetworks,
	parseWatchOnlyTronNetworks,
	TRON_PROVIDER_ID,
} from "./tron";

const SOLANA_TOKEN_PEER = "@solana-program/token";

const hasChangedAccount = (
	report: ProvidersReport["providers"][number] | undefined,
): boolean =>
	report?.networks.some(
		(network) =>
			network.state === "account_pending" &&
			network.reasons.some(
				(reason) => reason.kind === "receiving_account_changed",
			),
	) ?? false;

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
	authorizationMatchKey,
	matchKeysForAttempt,
	matchKeysForTransfer,
	referenceMatchKey,
	type AmountMatchKeyInput,
	type AuthorizationMatchKeyInput,
	type ReferenceMatchKeyInput,
} from "./match-keys";
export {
	createX402Authorization,
	X402_MAX_TIMEOUT_SECONDS,
	x402NetworkOf,
} from "./x402-authorization";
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
	findSolanaNetworkById,
	findTronNetworkById,
	normalizeTronNetworkId,
	SOLANA_NETWORKS,
	SOLANA_TX_ID_PATTERN,
	STABLECOIN_SYMBOLS,
	checkSolanaRegistryRow,
	checkTronRegistryRow,
	TRON_NETWORKS,
	TRON_TX_ID_PATTERN,
	tronHexNetworkId,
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
	type TronRegistryNetwork,
} from "./registry";
export {
	CIRCLE_USDC_ADDRESSES_SOURCE,
	EVM_ASSET_EVIDENCE,
	EVM_NETWORK_EVIDENCE,
	SOLANA_ASSET_EVIDENCE,
	SOLANA_NETWORK_EVIDENCE,
	TRON_ASSET_EVIDENCE,
	TRON_NETWORK_EVIDENCE,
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
export * from "./tron";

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
	readonly loadPeer: (
		providerKey: string,
		peerName?: string,
	) => Promise<LoadedPeerModule | null>;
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

	const solanaReport = input.report.providers.find(
		(provider) => provider.adapterId === SOLANA_PROVIDER_ID,
	);
	const solanaTwin = createSolanaTwin();
	wording.push(solanaTwin);
	const solanaWatchOnly = hasChangedAccount(solanaReport);
	if (solanaReport && (solanaReport.status === "active" || solanaWatchOnly)) {
		const token = await input.loadPeer(solanaReport.key, SOLANA_TOKEN_PEER);
		if (isSolanaTokenModule(token)) {
			const networks =
				solanaReport.status === "active"
					? parseActiveSolanaNetworks(input.env, input.report)
					: [];
			if (networks.length > 0) {
				live.push(createSolanaAdapter({ libs: { token }, networks }));
			}
			const watched = solanaWatchOnly
				? parseWatchOnlySolanaNetworks(input.env, input.report, input.pins)
				: [];
			if (watched.length > 0) {
				watchOnly.push(
					createSolanaAdapter({
						libs: { token },
						networks: watched,
						watchOnly: true,
					}),
				);
			}
		}
	} else if (input.includeTwins) {
		twins.push(solanaTwin);
	}

	const tronReport = input.report.providers.find(
		(provider) => provider.adapterId === TRON_PROVIDER_ID,
	);
	const tronTwin = createTronTwin();
	wording.push(tronTwin);
	const tronWatchOnly = hasChangedAccount(tronReport);
	if (tronReport && (tronReport.status === "active" || tronWatchOnly)) {
		const networks = parseActiveTronNetworks(input.env, input.report);
		if (networks.length > 0) live.push(createTronAdapter({ networks }));
		const watched = parseWatchOnlyTronNetworks(
			input.env,
			input.report,
			input.pins,
		);
		if (watched.length > 0) {
			watchOnly.push(createTronAdapter({ networks: watched, watchOnly: true }));
		}
	} else if (input.includeTwins) {
		twins.push(tronTwin);
	}

	return { live, watchOnly, twins, wording };
};

export const createStablecoinAdapterForCheck = async (input: {
	readonly adapterId: string;
	readonly env: EnvSnapshot;
	readonly report: ProvidersReport;
	readonly loadPeer: (
		providerKey: string,
		peerName?: string,
	) => Promise<LoadedPeerModule | null>;
	readonly fetchFn?: SolanaFamilyInput["fetchFn"];
}): Promise<PaymentProviderAdapter | null> => {
	if (input.adapterId === TRON_PROVIDER_ID) {
		const networks = parseActiveTronNetworks(input.env, input.report);
		return networks.length === 0
			? null
			: createTronAdapter({ networks, fetchFn: input.fetchFn });
	}
	if (input.adapterId === SOLANA_PROVIDER_ID) {
		const solanaReport = input.report.providers.find(
			(provider) => provider.adapterId === SOLANA_PROVIDER_ID,
		);
		if (solanaReport?.status !== "active") return null;
		const token = await input.loadPeer(solanaReport.key, SOLANA_TOKEN_PEER);
		const networks = parseActiveSolanaNetworks(input.env, input.report);
		if (!isSolanaTokenModule(token) || networks.length === 0) return null;
		return createSolanaAdapter({
			libs: { token },
			networks,
			fetchFn: input.fetchFn,
		});
	}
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
