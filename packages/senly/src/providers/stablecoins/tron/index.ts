import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import type { PaymentProviderAdapter } from "@/core/payments/contract";

import { createChainAdapter } from "../adapter";
import type { StablecoinRegistryAsset, TronRegistryNetwork } from "../registry";
import type { SourcePoolOptions } from "../sources";
import {
	createTronFamily,
	TRON_SCAN_FIXED_REQUESTS,
	TRON_SCAN_REQUESTS_PER_TRANSACTION,
	tronCheckRequestCount,
	type TronFamilyInput,
	type TronFamilySource,
} from "./family";
import { TRON_PROVIDER_ID } from "./settings";

const CHECK_HEADROOM_MS = 5_000;
const SCAN_HEADROOM_MS = 7_000;

export const tronMaxScanTransactions = (
	networks: readonly Pick<
		TronActiveNetworkConfig,
		"network" | "sources" | "assets"
	>[],
): number =>
	Math.min(
		...networks.map(({ network, sources, assets }) => {
			const { requestsPerSecond, burst } = network.request_budget;
			const scanSeconds =
				(PROVIDER_CALL_SETTINGS.timeoutMs["observe.scan"] - SCAN_HEADROOM_MS) /
				1000;
			const perScan =
				(scanSeconds * requestsPerSecond) /
					(Math.max(1, sources.length) * Math.max(1, assets.length)) +
				burst;
			return Math.max(
				1,
				Math.floor(
					(perScan - TRON_SCAN_FIXED_REQUESTS) /
						TRON_SCAN_REQUESTS_PER_TRANSACTION,
				),
			);
		}),
	);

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
	parseActiveTronNetworks,
	parseWatchOnlyTronNetworks,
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
			maxScanTransactions:
				input.maxScanTransactions ?? tronMaxScanTransactions(input.networks),
			now: input.now,
			sourcePoolOptions: input.sourcePoolOptions,
			networks: input.networks.map((item) => ({
				id: item.network.id,
				chainReference: item.network.id.slice(item.network.id.indexOf(":") + 1),
				sources: item.sources,
				receivingAccount: item.receivingAccount,
				stallAfterSeconds: item.network.stall_after_seconds,
				requestBudget: item.network.request_budget,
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
		checkTimeoutMs: Math.max(
			0,
			...input.networks.map(({ network, assets }) => {
				const { requestsPerSecond, burst } = network.request_budget;
				const queued = Math.max(
					0,
					tronCheckRequestCount(assets.length) - burst,
				);
				return (
					Math.ceil((queued / requestsPerSecond) * 1000) + CHECK_HEADROOM_MS
				);
			}),
		),
	});
