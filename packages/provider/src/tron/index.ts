import { tronCatalogEntry } from "../stablecoins/catalog";
import { defineTransferProvider } from "../stablecoins/transfer";
import {
	createTronAdapter,
	parseActiveTronNetworks,
	parseWatchOnlyTronNetworks,
} from "../stablecoins/tron";

export * from "../stablecoins/tron";
export const tron = () =>
	defineTransferProvider(
		tronCatalogEntry,
		({ env, report, now, watchOnly, pins }) => {
			const networks = watchOnly
				? parseWatchOnlyTronNetworks(env, report, pins)
				: parseActiveTronNetworks(env, report);
			return networks.length
				? createTronAdapter({ networks, now, watchOnly })
				: null;
		},
	);
