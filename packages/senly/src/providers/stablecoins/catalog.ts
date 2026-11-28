import type {
	CatalogNetwork,
	CatalogPeer,
	CatalogVariable,
} from "@/core/providers/types";

import { canonicalEvmAddress } from "./evm/address";
import { evmNetworkVariables, validateEvmNetwork } from "./evm/settings";
import { EVM_NETWORKS } from "./registry";

export const SOLANA_CATALOG_PEERS: readonly CatalogPeer[] = Object.freeze([
	{
		name: "@solana/kit",
		range: "^8.6.0",
		purpose: "Solana stablecoin payments",
		load: () => import("@solana/kit"),
	},
	{
		name: "@solana-program/token",
		range: "^0.18.0",
		purpose: "Solana stablecoin payments",
		load: () => import("@solana-program/token"),
	},
]);

export const EVM_CATALOG_VARIABLES: readonly CatalogVariable[] = Object.freeze(
	EVM_NETWORKS.flatMap((network) => {
		const vars = evmNetworkVariables(network.slug);
		return [
			{ name: vars.address, secret: false },
			{ name: vars.rpcUrls, secret: true },
			{ name: vars.assets, secret: false },
		];
	}),
);

export const EVM_CATALOG_NETWORKS: readonly CatalogNetwork[] = Object.freeze(
	EVM_NETWORKS.map((network): CatalogNetwork => {
		const vars = evmNetworkVariables(network.slug);
		const entry: CatalogNetwork = {
			id: network.id,
			slug: network.slug,
			name: network.name,
			flow: "PAYER_TRANSFER",
			assets: network.assets.map((asset) => ({
				symbol: asset.symbol,
				unit: asset.unit,
			})),
			assetSelection: true,
			unissuedAssetCode: "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK",
			receivingAccountVariable: vars.address,
			canonicalAccount: canonicalEvmAddress,
			explorerTxTemplate: network.explorer_tx_template || null,
			mode: () => (network.testnet ? "test" : "live"),
			required: {
				name: "collect",
				port: "collect",
				warnWhenUnset: false,
				requirements: [
					{ kind: "all", variables: [vars.address, vars.rpcUrls] },
				],
			},
			optional: [],
			validate: (env) => validateEvmNetwork(network, env),
		};
		if (network.local === true) entry.local = true;
		return entry;
	}),
);
