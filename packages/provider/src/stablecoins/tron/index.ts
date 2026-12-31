import { defineChainAdapter } from "../adapter";
import type { SourcePoolOptions } from "../networks/source-pool";
import { OBSERVE_SCAN_TIMEOUT_MS } from "../networks/thresholds";
import {
	createFamily,
	SCAN_FIXED_REQUESTS,
	SCAN_REQUESTS_PER_TRANSACTION,
	type FamilyInput,
	checkRequestCount,
} from "./family";
import { PROVIDER_ID, type ActiveNetworkConfig, settings } from "./settings";

const CHECK_HEADROOM_MS = 5_000;
const SCAN_HEADROOM_MS = 7_000;

export const tronMaxScanTransactions = (
	networks: readonly Pick<
		ActiveNetworkConfig,
		"network" | "sources" | "assets"
	>[],
): number =>
	Math.min(
		...networks.map(({ network, sources, assets }) => {
			const { requestsPerSecond, burst } = network.request_budget;
			const scanSeconds = (OBSERVE_SCAN_TIMEOUT_MS - SCAN_HEADROOM_MS) / 1000;
			const perScan =
				(scanSeconds * requestsPerSecond) /
					(Math.max(1, sources.length) * Math.max(1, assets.length)) +
				burst;
			return Math.max(
				1,
				Math.floor(
					(perScan - SCAN_FIXED_REQUESTS) / SCAN_REQUESTS_PER_TRANSACTION,
				),
			);
		}),
	);

export {
	canonicalAddress as canonicalTronAddress,
	canonicalTransaction as canonicalTronTransaction,
	ZERO_ADDRESS as TRON_ZERO_ADDRESS,
	addressBody as tronAddressBody,
	addressFromBody as tronAddressFromBody,
	chainReference as tronChainReference,
	destinationProblem as tronDestinationProblem,
	simulatedAccount as tronSimulatedAccount,
} from "./address";
export {
	createFamily as createTronFamily,
	type FamilyAssetConfig as TronFamilyAssetConfig,
	type FamilyInput as TronFamilyInput,
	type FamilyNetworkConfig as TronFamilyNetworkConfig,
	type FamilySource as TronFamilySource,
} from "./family";
export { createTronTwin, type TronTwinInput } from "./twin";
export {
	PROVIDER_ID as TRON_PROVIDER_ID,
	type ActiveNetworkConfig as TronActiveNetworkConfig,
} from "./settings";
export {
	validateNetwork as validateTronNetwork,
	networkVariables as tronNetworkVariables,
	type NetworkVariables as TronNetworkVariables,
	getSources as tronSources,
} from "./settings";

export const parseActiveTronNetworks = settings.active;
export const parseWatchOnlyTronNetworks = settings.watchOnly;

export interface CreateTronAdapterInput {
	readonly networks: readonly ActiveNetworkConfig[];
	readonly fetchFn?: FamilyInput["fetchFn"];
	readonly maxScanTransactions?: number;
	readonly now?: FamilyInput["now"];
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createTronAdapter = defineChainAdapter<CreateTronAdapterInput>({
	id: PROVIDER_ID,
	sources: (config) => config.sources.length,
	createFamily: (input) =>
		createFamily({
			fetchFn: input.fetchFn,
			maxScanTransactions:
				input.maxScanTransactions ?? tronMaxScanTransactions(input.networks),
			now: input.now,
			sourcePoolOptions: input.sourcePoolOptions,
			networks: input.networks.map((config) => ({
				id: config.network.id,
				chainReference: config.network.id.slice(
					config.network.id.indexOf(":") + 1,
				),
				sources: config.sources,
				receivingAccount: config.receivingAccount,
				stallAfterSeconds: config.network.stall_after_seconds,
				requestBudget: config.network.request_budget,
				assets: config.assets.map((asset) => ({
					id: asset.id,
					contract: asset.canonicalAddress,
					decimals: asset.decimals,
				})),
			})),
		}),
	checkTimeoutMs: (input) =>
		Math.max(
			0,
			...input.networks.map(({ network, assets }) => {
				const { requestsPerSecond, burst } = network.request_budget;
				const queued = Math.max(0, checkRequestCount(assets.length) - burst);
				return (
					Math.ceil((queued / requestsPerSecond) * 1000) + CHECK_HEADROOM_MS
				);
			}),
		),
});
