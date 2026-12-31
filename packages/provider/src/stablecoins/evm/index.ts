import type {
	EnvSnapshot,
	LoadedPeerModule,
	ProvidersReport,
} from "../../configuration/catalog";
import { defineChainAdapter } from "../adapter";
import type { SourcePoolOptions } from "../networks/source-pool";
import { createFamily } from "./family";
import { PROVIDER_ID, type ActiveNetworkConfig, settings } from "./settings";
import type { ViemModule } from "./viem-types";

export {
	canonicalAddress as canonicalEvmAddress,
	simulatedAccount as evmSimulatedAccount,
	isValidConfiguredAddress as isValidConfiguredEvmAddress,
	toEip55Address,
} from "./address";
export {
	createFamily as createEvmFamily,
	type FamilyAssetConfig as EvmFamilyAssetConfig,
	type FamilyInput as EvmFamilyInput,
	type FamilyNetworkConfig as EvmFamilyNetworkConfig,
} from "./family";
export { createEvmTwin, type EvmTwinInput } from "./twin";
export {
	PROVIDER_ID as EVM_PROVIDER_ID,
	type ActiveNetworkConfig as EvmActiveNetworkConfig,
} from "./settings";
export {
	rpcNetworkVariables as evmNetworkVariables,
	type RpcNetworkVariables as EvmNetworkVariables,
	parseRpcUrls,
	isPublicRpcHost,
} from "../networks/rpc";

export const validateEvmNetwork = settings.validate;
export const parseActiveEvmNetworks = settings.active;
export const parseWatchOnlyEvmNetworks = settings.watchOnly;

export type { ViemModule } from "./viem-types";

export const isViemModule = (
	value: LoadedPeerModule | null,
): value is ViemModule =>
	value !== null &&
	"createPublicClient" in value &&
	"http" in value &&
	"parseAbiItem" in value &&
	"decodeEventLog" in value;

export interface CreateEvmAdapterInput {
	readonly viem: ViemModule;
	readonly now?: () => Date;
	readonly networks: readonly ActiveNetworkConfig[];
	readonly fetchFn?: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>;
	readonly maxBlockRange?: bigint;
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createEvmAdapter = defineChainAdapter<CreateEvmAdapterInput>({
	id: PROVIDER_ID,
	sources: (config) => config.rpcUrls.length,
	refundSources: (config) => config.refundSources,
	createFamily: (input) =>
		createFamily({
			viem: input.viem,
			now: input.now,
			networks: input.networks.map((config) => ({
				id: config.network.id,
				chainId: config.network.chainId,
				rpcUrls: config.rpcUrls,
				receivingAccount: config.receivingAccount,
				stallAfterSeconds: config.network.stall_after_seconds,
				local: config.network.local === true,
				assets: config.assets.map((asset) => ({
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
		}),
});

type EnvironmentOptions = Omit<
	CreateEvmAdapterInput,
	"networks" | "watchOnly"
> & { env: EnvSnapshot; report: ProvidersReport };

export const createEvmAdapterFromEnv = ({
	env,
	report,
	...options
}: EnvironmentOptions) => {
	const networks = settings.active(env, report);
	return networks.length
		? createEvmAdapter({ ...options, networks, watchOnly: false })
		: null;
};

export const createWatchOnlyEvmAdapterFromEnv = ({
	env,
	report,
	pins,
	...options
}: EnvironmentOptions & {
	pins: Readonly<Record<string, string>> | undefined;
}) => {
	const networks = settings.watchOnly(env, report, pins);
	return networks.length
		? createEvmAdapter({ ...options, networks, watchOnly: true })
		: null;
};
