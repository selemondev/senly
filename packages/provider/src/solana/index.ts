import { solanaCatalogEntry } from "../stablecoins/catalog";
import {
	createSolanaAdapter,
	isSolanaTokenModule,
	parseActiveSolanaNetworks,
	parseWatchOnlySolanaNetworks,
} from "../stablecoins/solana";
import { defineTransferProvider } from "../stablecoins/transfer";

export * from "../stablecoins/solana";
export const solana = () =>
	defineTransferProvider(
		solanaCatalogEntry,
		({ env, report, peer, now, watchOnly, pins }) => {
			const token = peer("@solana-program/token");
			if (!isSolanaTokenModule(token))
				throw new TypeError("Invalid @solana-program/token package.");
			const networks = watchOnly
				? parseWatchOnlySolanaNetworks(env, report, pins)
				: parseActiveSolanaNetworks(env, report);
			return networks.length
				? createSolanaAdapter({ libs: { token }, networks, now, watchOnly })
				: null;
		},
	);
