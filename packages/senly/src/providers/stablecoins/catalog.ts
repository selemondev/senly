import {
	X402_FACILITATOR_TOKEN_VARIABLE,
	X402_FACILITATOR_URL_VARIABLE,
} from "@/core/payments/x402/facilitator-settings";
import type {
	CatalogNetwork,
	CatalogPeer,
	CatalogVariable,
} from "@/core/providers/types";
import { importPeer } from "@/core/utils/optional-package";

import { canonicalEvmAddress } from "./evm/address";
import { evmNetworkVariables, validateEvmNetwork } from "./evm/settings";
import {
	EVM_NETWORKS,
	SOLANA_NETWORKS,
	STABLECOIN_SYMBOLS,
	TRON_NETWORKS,
} from "./registry";
import { canonicalSolanaAddress } from "./solana/address";
import {
	solanaNetworkVariables,
	validateSolanaNetwork,
} from "./solana/settings";
import { canonicalTronAddress } from "./tron/address";
import { tronNetworkVariables, validateTronNetwork } from "./tron/settings";

export const SOLANA_CATALOG_PEERS: readonly CatalogPeer[] = Object.freeze([
	{
		name: "@solana/kit",
		range: "^8.6.0",
		purpose: "Solana stablecoin payments",
		load: () => importPeer("@solana/kit"),
	},
	{
		name: "@solana-program/token",
		range: "^0.18.0",
		purpose: "Solana stablecoin payments",
		load: () => importPeer("@solana-program/token"),
	},
]);

export const EVM_CATALOG_VARIABLES: readonly CatalogVariable[] = Object.freeze([
	...EVM_NETWORKS.flatMap((network) => {
		const vars = evmNetworkVariables(network.slug);
		return [
			{ name: vars.address, secret: false },
			{ name: vars.rpcUrls, secret: true },
			{ name: vars.assets, secret: false },
			{ name: vars.refundSources, secret: false },
		];
	}),
	{
		name: X402_FACILITATOR_URL_VARIABLE,
		secret: true,
		summary:
			"Base URL of the x402 facilitator that verifies and settles paid HTTP requests; https on a live instance. Unset turns x402 off.",
	},
	{
		name: X402_FACILITATOR_TOKEN_VARIABLE,
		secret: true,
		summary: "Optional bearer token sent to the x402 facilitator.",
	},
]);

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

export const SOLANA_CATALOG_VARIABLES: readonly CatalogVariable[] =
	Object.freeze(
		SOLANA_NETWORKS.flatMap((network) => {
			const vars = solanaNetworkVariables(network.slug);
			return [
				{
					name: vars.address,
					secret: false,
					summary: `Wallet address that receives ${network.name} payments; not a token account.`,
				},
				{
					name: vars.rpcUrls,
					secret: true,
					summary: `Comma-separated ${network.name} RPC URLs; keys in the URL stay secret.`,
				},
				{
					name: vars.assets,
					secret: false,
					summary: `Comma-separated assets to accept on ${network.name}; when set it must not be empty.`,
				},
			];
		}),
	);

export const SOLANA_CATALOG_NETWORKS: readonly CatalogNetwork[] = Object.freeze(
	SOLANA_NETWORKS.map((network): CatalogNetwork => {
		const vars = solanaNetworkVariables(network.slug);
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
			canonicalAccount: canonicalSolanaAddress,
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
			validate: (env) => validateSolanaNetwork(network, env),
		};
		if (network.local === true) entry.local = true;
		return entry;
	}),
);

export const TRON_CATALOG_VARIABLES: readonly CatalogVariable[] = Object.freeze(
	TRON_NETWORKS.flatMap((network) => {
		const vars = tronNetworkVariables(network.slug);
		return [
			{
				name: vars.address,
				secret: false,
				summary: `Base58 T-address that receives ${network.name} payments.`,
			},
			{
				name: vars.apiKey,
				secret: true,
				summary: `TronGrid API key sent as TRON-PRO-API-KEY for ${network.name}.`,
			},
			{
				name: vars.apiUrl,
				secret: true,
				summary: `${network.name} HTTP API base URL; defaults to ${network.api_url}.`,
			},
			{
				name: vars.verifyUrl,
				secret: true,
				summary: `Second ${network.name} HTTP API base URL that confirms each payment; must differ from the API URL.`,
			},
			{
				name: vars.assets,
				secret: false,
				summary: `Comma-separated assets to accept on ${network.name}; when set it must not be empty.`,
			},
		];
	}),
);

export const TRON_CATALOG_NETWORKS: readonly CatalogNetwork[] = Object.freeze(
	TRON_NETWORKS.map((network): CatalogNetwork => {
		const vars = tronNetworkVariables(network.slug);
		return {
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
			unissuedAssetSymbols: STABLECOIN_SYMBOLS,
			receivingAccountVariable: vars.address,
			canonicalAccount: canonicalTronAddress,
			explorerTxTemplate: network.explorer_tx_template,
			mode: () => (network.testnet ? "test" : "live"),
			required: {
				name: "collect",
				port: "collect",
				warnWhenUnset: false,
				requirements: [{ kind: "all", variables: [vars.address, vars.apiKey] }],
			},
			optional: [],
			validate: (env) => validateTronNetwork(network, env),
		};
	}),
);
