import type { LoadedPeerModule } from "../../configuration/catalog";
import { defineChainAdapter } from "../adapter";
import type { SourcePoolOptions } from "../networks/source-pool";
import {
	createFamily,
	type FamilyInput,
	type TokenLibraries,
	type TokenModule,
} from "./family";
import { PROVIDER_ID, type ActiveNetworkConfig, settings } from "./settings";

export { decodeBase58, encodeBase58 } from "../primitives/base58";
export {
	canonicalAddress as canonicalSolanaAddress,
	canonicalTransaction as canonicalSolanaTransaction,
	isSignature as isSolanaSignature,
	destinationProblem as solanaDestinationProblem,
	createReference as solanaReference,
	simulatedAccount as solanaSimulatedAccount,
} from "./address";
export {
	createFamily as createSolanaFamily,
	type FamilyAssetConfig as SolanaFamilyAssetConfig,
	type FamilyInput as SolanaFamilyInput,
	type FamilyNetworkConfig as SolanaFamilyNetworkConfig,
	type TokenLibraries as SolanaLibs,
	type TokenModule as SolanaTokenModule,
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
export { createSolanaTwin, type SolanaTwinInput } from "./twin";
export {
	PROVIDER_ID as SOLANA_PROVIDER_ID,
	type ActiveNetworkConfig as SolanaActiveNetworkConfig,
} from "./settings";
export { rpcNetworkVariables as solanaNetworkVariables } from "../networks/rpc";

export const validateSolanaNetwork = settings.validate;
export const parseActiveSolanaNetworks = settings.active;
export const parseWatchOnlySolanaNetworks = settings.watchOnly;

export const isSolanaTokenModule = (
	value: LoadedPeerModule | null,
): value is LoadedPeerModule & TokenModule =>
	value !== null &&
	"findAssociatedTokenPda" in value &&
	"TOKEN_PROGRAM_ADDRESS" in value;

export interface CreateSolanaAdapterInput {
	readonly libs: TokenLibraries;
	readonly now?: FamilyInput["now"];
	readonly networks: readonly ActiveNetworkConfig[];
	readonly label?: string;
	readonly fetchFn?: FamilyInput["fetchFn"];
	readonly maxScanTransactions?: number;
	readonly sourcePoolOptions?: SourcePoolOptions;
	readonly watchOnly?: boolean;
}

export const createSolanaAdapter = defineChainAdapter<CreateSolanaAdapterInput>(
	{
		id: PROVIDER_ID,
		sources: (config) => config.rpcUrls.length,
		createFamily: (input) =>
			createFamily({
				libs: input.libs,
				now: input.now,
				label: input.label,
				fetchFn: input.fetchFn,
				maxScanTransactions: input.maxScanTransactions,
				networks: input.networks.map((config) => ({
					id: config.network.id,
					genesisHash: config.network.genesisHash,
					rpcUrls: config.rpcUrls,
					receivingAccount: config.receivingAccount,
					stallAfterSeconds: config.network.stall_after_seconds,
					local: config.network.local === true,
					assets: config.assets.map((asset) => ({
						id: asset.id,
						mint: asset.canonicalAddress,
						decimals: asset.decimals,
					})),
				})),
			}),
	},
);
