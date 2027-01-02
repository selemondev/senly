import type {
	CatalogEntry,
	CatalogPeer,
	CatalogVariable,
} from "../configuration/catalog";
import { fieldCondition, receivingAddressIssue } from "../configuration/issues";
import type { PaymentProviderAdapter } from "./contract";
import { isValidConfiguredAddress } from "./evm/address";
import { settings as evmSettings } from "./evm/settings";
import type { EvmTwinInput } from "./evm/twin";
import {
	BROWSER_TRANSPORTS,
	EVM_LOCAL_NETWORK_SLUG,
	EVM_NETWORKS,
	SOLANA_NETWORKS,
	TRON_NETWORKS,
} from "./networks/registry";
import { rpcNetworkVariables } from "./networks/rpc";
import { canonicalAddress as solanaAddress } from "./solana/address";
import { SOLANA_LOCAL_NETWORK_SLUG } from "./solana/local";
import { settings as solanaSettings } from "./solana/settings";
import type { SolanaTwinInput } from "./solana/twin";
import { canonicalAddress as tronAddress } from "./tron/address";
import {
	settings as tronSettings,
	networkVariables as tronNetworkVariables,
} from "./tron/settings";
import type { TronTwinInput } from "./tron/twin";
import {
	X402_FACILITATOR_TOKEN_VARIABLE,
	X402_FACILITATOR_URL_VARIABLE,
} from "./x402/settings";

export { BUILT_IN_ASSETS } from "./networks/registry";
const importPeer = (name: string): Promise<object> => import(name);
export const ANVIL_DEFAULT_HOST = "127.0.0.1";
export const ANVIL_DEFAULT_PORT = 8545;
export const ANVIL_DEFAULT_RPC_URL = `http://${ANVIL_DEFAULT_HOST}:${ANVIL_DEFAULT_PORT}`;

export const ANVIL_MERCHANT_ADDRESS =
	"0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as const;

export const SOLANA_DEFAULT_RPC_PORT = 8899;
export const SOLANA_DEFAULT_RPC_URL = `http://127.0.0.1:${SOLANA_DEFAULT_RPC_PORT}`;

export const SOLANA_LOCAL_MERCHANT_ADDRESS =
	"HXBndpArF5bEbw9Us9Ef6gTJgLubWLD32C6fo3i6Ruxy" as const;

const localEvmVariables = rpcNetworkVariables(EVM_LOCAL_NETWORK_SLUG);
const baseVariables = rpcNetworkVariables("base");
const localSolanaVariables = rpcNetworkVariables(SOLANA_LOCAL_NETWORK_SLUG);
const devnetVariables = rpcNetworkVariables("solana_devnet");
const solanaVariables = rpcNetworkVariables("solana");
const nileVariables = tronNetworkVariables("tron_nile");
const tronVariables = tronNetworkVariables("tron");

export const SOLANA_CATALOG_PEERS: readonly CatalogPeer[] = Object.freeze([
	{
		name: "@solana/kit",
		range: "^8.6.0",
		purpose: "Solana stablecoin payments",
		load: () => importPeer("@solana/kit"),
	},
	{
		name: "@solana-program/token",
		range: "^0.18.0 || ^0.19.0",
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
		const variables = rpcNetworkVariables(network.slug);
		return [
			{
				name: variables.address,
				condition: fieldCondition(
					variables.address,
					isValidConfiguredAddress,
					receivingAddressIssue(variables.address),
				),
				secret: false,
				publicPreview: true,
				summary: `Merchant receiving address on ${network.name}.`,
			},
			{
				name: variables.rpcUrls,
				secret: true,
				valueType: "string",
				summary: `Comma-separated RPC endpoint URLs for ${network.name}.`,
			},
			{ name: variables.assets, secret: false },
			{ name: variables.refundSources, secret: false },
		];
	}),
	...facilitatorEnvironment.variables,
]);

export const EVM_CATALOG_NETWORKS = evmSettings.catalog;

export const SOLANA_CATALOG_VARIABLES: readonly CatalogVariable[] =
	Object.freeze(
		SOLANA_NETWORKS.flatMap((network): CatalogVariable[] => {
			const variables = rpcNetworkVariables(network.slug);
			return [
				{
					name: variables.address,
					condition: fieldCondition(
						variables.address,
						(value) => solanaAddress(value) !== null,
						receivingAddressIssue(variables.address),
					),
					secret: false,
					publicPreview: true,
					summary: `Wallet address that receives ${network.name} payments; not a token account.`,
				},
				{
					name: variables.rpcUrls,
					secret: true,
					valueType: "string",
					summary: `Comma-separated ${network.name} RPC URLs; keys in the URL stay secret.`,
				},
				{
					name: variables.assets,
					secret: false,
					summary: `Comma-separated assets to accept on ${network.name}; when set it must not be empty.`,
				},
			];
		}),
	);

export const SOLANA_CATALOG_NETWORKS = solanaSettings.catalog;

export const TRON_CATALOG_VARIABLES: readonly CatalogVariable[] = Object.freeze(
	TRON_NETWORKS.flatMap((network): CatalogVariable[] => {
		const variables = tronNetworkVariables(network.slug);
		return [
			{
				name: variables.address,
				condition: fieldCondition(
					variables.address,
					(value) => tronAddress(value) !== null,
					receivingAddressIssue(variables.address),
				),
				secret: false,
				publicPreview: true,
				summary: `Base58 T-address that receives ${network.name} payments.`,
			},
			{
				name: variables.apiKey,
				secret: true,
				summary: `TronGrid API key sent as TRON-PRO-API-KEY for ${network.name}.`,
			},
			{
				name: variables.apiUrl,
				secret: true,
				valueType: "url",
				summary: `${network.name} HTTP API base URL; defaults to ${network.api_url}.`,
			},
			{
				name: variables.verifyUrl,
				secret: true,
				valueType: "url",
				summary: `Second ${network.name} HTTP API base URL that confirms each payment; must differ from the API URL.`,
			},
			{
				name: variables.assets,
				secret: false,
				summary: `Comma-separated assets to accept on ${network.name}; when set it must not be empty.`,
			},
		];
	}),
);

export const TRON_CATALOG_NETWORKS = tronSettings.catalog;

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
		{ key: localEvmVariables.address, value: ANVIL_MERCHANT_ADDRESS },
		{ key: localEvmVariables.rpcUrls, value: ANVIL_DEFAULT_RPC_URL },
		{ key: baseVariables.address, value: "" },
		{ key: baseVariables.rpcUrls, value: "" },
		{ key: X402_FACILITATOR_URL_VARIABLE, value: "" },
	],
	peers: [
		{
			name: "viem",
			range: "^2.58.19",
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
		{ key: localSolanaVariables.address, value: SOLANA_LOCAL_MERCHANT_ADDRESS },
		{ key: localSolanaVariables.rpcUrls, value: SOLANA_DEFAULT_RPC_URL },
		{ key: devnetVariables.address, value: "" },
		{ key: devnetVariables.rpcUrls, value: "" },
		{ key: solanaVariables.address, value: "" },
		{ key: solanaVariables.rpcUrls, value: "" },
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
		{ key: nileVariables.address, value: "" },
		{ key: nileVariables.apiKey, value: "" },
		{ key: tronVariables.address, value: "" },
		{ key: tronVariables.apiKey, value: "" },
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
