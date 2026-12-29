import type { LoadedPeerModule } from "../../configuration/catalog";
import { createChainAdapter } from "../adapter";
import type { PaymentProviderAdapter } from "../contract";
import type {
	SolanaRegistryNetwork,
	StablecoinRegistryAsset,
} from "../networks/registry";
import type { SourcePoolOptions } from "../networks/source-pool";
import {
	createSolanaFamily,
	type SolanaFamilyInput,
	type SolanaLibs,
	type SolanaTokenModule,
} from "./family";
import { SOLANA_PROVIDER_ID } from "./settings";

export {
	canonicalSolanaAddress,
	canonicalSolanaTransaction,
	decodeBase58,
	encodeBase58,
	isSolanaSignature,
	solanaDestinationProblem,
	solanaReference,
	solanaSimulatedAccount,
} from "./address";
export {
	createSolanaFamily,
	type SolanaFamilyAssetConfig,
	type SolanaFamilyInput,
	type SolanaFamilyNetworkConfig,
	type SolanaLibs,
	type SolanaTokenModule,
} from "./family";

export {
	SOLANA_LOCAL_MINT_AUTHORITY,
	SOLANA_LOCAL_MINT_AUTHORITY_SECRET,
	SOLANA_LOCAL_MINT_DECIMALS,
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_NETWORK_SLUG,
	SOLANA_LOCAL_SOURCE,
	SOLANA_LOCAL_USDC_MINT,
	SOLANA_TOKEN_PROGRAM_ADDRESS,
	type SolanaAccountFile,
	solanaMintAccountFile,
} from "./local";
export {
	parseActiveSolanaNetworks,
	parseWatchOnlySolanaNetworks,
	SOLANA_PROVIDER_ID,
	solanaNetworkVariables,
	validateSolanaNetwork,
} from "./settings";
export { createSolanaTwin, type SolanaTwinInput } from "./twin";

export const isSolanaTokenModule = (
	value: LoadedPeerModule | null,
): value is LoadedPeerModule & SolanaTokenModule =>
	value !== null &&
	"findAssociatedTokenPda" in value &&
	"TOKEN_PROGRAM_ADDRESS" in value;

export interface SolanaActiveNetworkConfig {
	readonly network: SolanaRegistryNetwork;
	readonly receivingAccount: string;
	readonly rpcUrls: readonly string[];
	readonly assets: readonly StablecoinRegistryAsset[];
}

export interface CreateSolanaAdapterInput {
	readonly libs: SolanaLibs;
	readonly now?: SolanaFamilyInput["now"];
	readonly networks: readonly SolanaActiveNetworkConfig[];
	readonly label?: string;
	readonly fetchFn?: SolanaFamilyInput["fetchFn"];
	readonly maxScanTransactions?: number;
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createSolanaAdapter = (
	input: CreateSolanaAdapterInput,
): PaymentProviderAdapter => {
	const family = createSolanaFamily({
		libs: input.libs,
		now: input.now,
		label: input.label,
		fetchFn: input.fetchFn,
		maxScanTransactions: input.maxScanTransactions,
		networks: input.networks.map((item) => ({
			id: item.network.id,
			genesisHash: item.network.genesisHash,
			rpcUrls: item.rpcUrls,
			receivingAccount: item.receivingAccount,
			stallAfterSeconds: item.network.stall_after_seconds,
			local: item.network.local === true,
			assets: item.assets.map((asset) => ({
				id: asset.id,
				mint: asset.canonicalAddress,
				decimals: asset.decimals,
			})),
		})),
	});
	return createChainAdapter({
		id: SOLANA_PROVIDER_ID,
		family,
		networks: input.networks.map((item) => ({
			network: item.network,
			receivingAccount: item.receivingAccount,
			assets: item.assets,
			sources: item.rpcUrls.length,
		})),
		sourcePoolOptions: input.sourcePoolOptions,
		watchOnly: input.watchOnly,
	});
};
