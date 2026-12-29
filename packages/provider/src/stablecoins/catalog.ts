import type { CatalogEntry } from "../configuration/catalog";
import type { PaymentProviderAdapter } from "./contract";
import type { EvmTwinInput } from "./evm/twin";
import type { SolanaTwinInput } from "./solana/twin";
import type { TronTwinInput } from "./tron/twin";

export { BUILT_IN_ASSETS } from "./networks/registry";

const importPeer = (name: string): Promise<object> => import(name);

import type {
	CatalogNetwork,
	CatalogPeer,
	CatalogVariable,
} from "../configuration/catalog";
import { canonicalEvmAddress } from "./evm/address";
import { evmNetworkVariables, validateEvmNetwork } from "./evm/settings";
import {
	BROWSER_TRANSPORTS,
	EVM_LOCAL_NETWORK_SLUG,
	EVM_NETWORKS,
	SOLANA_NETWORKS,
	STABLECOIN_SYMBOLS,
	TRON_NETWORKS,
} from "./networks/registry";
import { canonicalSolanaAddress } from "./solana/address";
import { SOLANA_LOCAL_NETWORK_SLUG } from "./solana/local";
import {
	solanaNetworkVariables,
	validateSolanaNetwork,
} from "./solana/settings";
import { canonicalTronAddress } from "./tron/address";
import { tronNetworkVariables, validateTronNetwork } from "./tron/settings";
import {
	X402_FACILITATOR_TOKEN_VARIABLE,
	X402_FACILITATOR_URL_VARIABLE,
} from "./x402/settings";

export const ANVIL_DEFAULT_HOST = "127.0.0.1";
export const ANVIL_DEFAULT_PORT = 8545;
export const ANVIL_DEFAULT_RPC_URL = `http://${ANVIL_DEFAULT_HOST}:${ANVIL_DEFAULT_PORT}`;

export const ANVIL_MERCHANT_ADDRESS =
	"0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

export const SOLANA_DEFAULT_RPC_PORT = 8899;
export const SOLANA_DEFAULT_RPC_URL = `http://127.0.0.1:${SOLANA_DEFAULT_RPC_PORT}`;

export const SOLANA_LOCAL_MERCHANT_ADDRESS =
	"HXBndpArF5bEbw9Us9Ef6gTJgLubWLD32C6fo3i6Ruxy" as const;

const localEvm = evmNetworkVariables(EVM_LOCAL_NETWORK_SLUG);
const base = evmNetworkVariables("base");
const localSolana = solanaNetworkVariables(SOLANA_LOCAL_NETWORK_SLUG);
const devnet = solanaNetworkVariables("solana_devnet");
const solana = solanaNetworkVariables("solana");
const nile = tronNetworkVariables("tron_nile");
const tron = tronNetworkVariables("tron");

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

export const facilitatorEnvironment = {
	key: "x402",
	name: "x402",
	template: [],
	variables: [
		{
			name: X402_FACILITATOR_URL_VARIABLE,
			secret: true,
			valueType: "url",
			summary:
				"Base URL of the x402 facilitator that verifies and settles paid HTTP requests; https on a live instance. Unset turns x402 off.",
		},
		{
			name: X402_FACILITATOR_TOKEN_VARIABLE,
			secret: true,
			summary: "Optional bearer token sent to the x402 facilitator.",
		},
	],
} as const;

export const EVM_CATALOG_VARIABLES: readonly CatalogVariable[] = Object.freeze([
	...EVM_NETWORKS.flatMap((network): CatalogVariable[] => {
		const vars = evmNetworkVariables(network.slug);
		return [
			{
				name: vars.address,
				secret: false,
				publicPreview: true,
				summary: `Merchant receiving address on ${network.name}.`,
			},
			{
				name: vars.rpcUrls,
				secret: true,
				valueType: "string",
				summary: `Comma-separated RPC endpoint URLs for ${network.name}.`,
			},
			{ name: vars.assets, secret: false },
			{ name: vars.refundSources, secret: false },
		];
	}),
	...facilitatorEnvironment.variables,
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
					{ type: "all", variables: [vars.address, vars.rpcUrls] },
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
		SOLANA_NETWORKS.flatMap((network): CatalogVariable[] => {
			const vars = solanaNetworkVariables(network.slug);
			return [
				{
					name: vars.address,
					secret: false,
					publicPreview: true,
					summary: `Wallet address that receives ${network.name} payments; not a token account.`,
				},
				{
					name: vars.rpcUrls,
					secret: true,
					valueType: "string",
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
					{ type: "all", variables: [vars.address, vars.rpcUrls] },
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
	TRON_NETWORKS.flatMap((network): CatalogVariable[] => {
		const vars = tronNetworkVariables(network.slug);
		return [
			{
				name: vars.address,
				secret: false,
				publicPreview: true,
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
				valueType: "url",
				summary: `${network.name} HTTP API base URL; defaults to ${network.api_url}.`,
			},
			{
				name: vars.verifyUrl,
				secret: true,
				valueType: "url",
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
				requirements: [{ type: "all", variables: [vars.address, vars.apiKey] }],
			},
			optional: [],
			validate: (env) => validateTronNetwork(network, env),
		};
	}),
);

export const evmCatalogEntry: CatalogEntry<
	EvmTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly key: "evm";
	readonly twin: (input?: EvmTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "evm",
	name: "EVM",
	adapterId: "EVM",
	browserTransports: BROWSER_TRANSPORTS.evm,
	variables: EVM_CATALOG_VARIABLES,
	template: [
		{ key: localEvm.address, value: ANVIL_MERCHANT_ADDRESS },
		{ key: localEvm.rpcUrls, value: ANVIL_DEFAULT_RPC_URL },
		{ key: base.address, value: "" },
		{ key: base.rpcUrls, value: "" },
		{ key: X402_FACILITATOR_URL_VARIABLE, value: "" },
	],
	peers: [
		{
			name: "viem",
			range: "^2.58.0",
			purpose: "EVM stablecoin payments",
			load: () => importPeer("viem"),
		},
	],
	networks: EVM_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createEvmTwin } = await import("./evm/twin");
		return createEvmTwin(input);
	},
};

export const solanaCatalogEntry: CatalogEntry<
	SolanaTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly key: "solana";
	readonly twin: (input?: SolanaTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "solana",
	name: "Solana",
	adapterId: "SOLANA",
	browserTransports: BROWSER_TRANSPORTS.solana,
	variables: SOLANA_CATALOG_VARIABLES,
	template: [
		{ key: localSolana.address, value: SOLANA_LOCAL_MERCHANT_ADDRESS },
		{ key: localSolana.rpcUrls, value: SOLANA_DEFAULT_RPC_URL },
		{ key: devnet.address, value: "" },
		{ key: devnet.rpcUrls, value: "" },
		{ key: solana.address, value: "" },
		{ key: solana.rpcUrls, value: "" },
	],
	peers: SOLANA_CATALOG_PEERS,
	networks: SOLANA_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createSolanaTwin } = await import("./solana/twin");
		return createSolanaTwin(input);
	},
};

export const tronCatalogEntry: CatalogEntry<
	TronTwinInput | undefined,
	PaymentProviderAdapter
> & {
	readonly key: "tron";
	readonly twin: (input?: TronTwinInput) => Promise<PaymentProviderAdapter>;
} = {
	key: "tron",
	name: "Tron",
	adapterId: "TRON",
	browserTransports: BROWSER_TRANSPORTS.tron,
	variables: TRON_CATALOG_VARIABLES,
	template: [
		{ key: nile.address, value: "" },
		{ key: nile.apiKey, value: "" },
		{ key: tron.address, value: "" },
		{ key: tron.apiKey, value: "" },
	],
	peers: [],
	networks: TRON_CATALOG_NETWORKS,
	twin: async (input) => {
		const { createTronTwin } = await import("./tron/twin");
		return createTronTwin(input);
	},
};

export const STABLECOIN_CATALOG = Object.freeze([
	evmCatalogEntry,
	solanaCatalogEntry,
	tronCatalogEntry,
]);
