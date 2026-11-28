import type { PayerTransferWindow } from "@/core/payments/contract";
import {
	DEFAULT_STALL_AFTER_SECONDS,
	L2_STALL_AFTER_SECONDS,
} from "@/core/payments/observe/thresholds";

import {
	evmAssetEvidence,
	evmNetworkEvidence,
	type RegistryPin,
} from "./registry-evidence";

export const FAMILIES = ["evm", "solana"] as const;

export type StablecoinFamily = (typeof FAMILIES)[number];

export interface RequestBudget {
	readonly requestsPerSecond: number;
	readonly burst: number;
}

export interface StablecoinRegistryAsset extends RegistryPin {
	readonly id: string;
	readonly symbol: "USDC" | "USDT";
	readonly address: string;
	readonly canonicalAddress: string;
	readonly decimals: 6;
	readonly unit: "USD";
	readonly step: bigint;
	readonly min: bigint;
	readonly max_amount: bigint;
	readonly high_value_from: bigint;
	readonly reserveOffset: boolean;
}

interface StablecoinRegistryNetworkBase extends RegistryPin {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly testnet: boolean;
	readonly local?: boolean;
	readonly fee_asset: string;
	readonly expected_wait_seconds: {
		readonly min: number;
		readonly max: number;
	};
	readonly explorer_name: string;
	readonly explorer_tx_template: string;
	readonly public_rpc_hosts: readonly string[];
	readonly request_budget: RequestBudget;
	readonly payment_uri_verified: false;
	readonly high_value_from: bigint;
	readonly stall_after_seconds: number;
	readonly window: PayerTransferWindow;
	readonly assets: readonly StablecoinRegistryAsset[];
}

export interface EvmRegistryNetwork extends StablecoinRegistryNetworkBase {
	readonly family: "evm";
	readonly chainId: number;
}

export interface SolanaRegistryNetwork extends StablecoinRegistryNetworkBase {
	readonly family: "solana";
	readonly genesisHash: string;
}

export type StablecoinRegistryNetwork =
	| EvmRegistryNetwork
	| SolanaRegistryNetwork;

export const STABLECOIN_REQUEST_BUDGET: RequestBudget = Object.freeze({
	requestsPerSecond: 5,
	burst: 10,
});

export const STABLECOIN_ASSET_STEP = 10_000n;
export const STABLECOIN_ASSET_MIN = 1_000_000n;
export const STABLECOIN_ASSET_MAX = 10_000_000_000n;
export const STABLECOIN_HIGH_VALUE_FROM = 1_000_000_000n;

export const EVM_LOCAL_NETWORK_ID = "eip155:31337" as const;
export const EVM_LOCAL_NETWORK_SLUG = "evm_local" as const;
export const EVM_LOCAL_CHAIN_ID = 31337 as const;
export const EVM_LOCAL_USDC_ADDRESS =
	"0x5FbDB2315678afecb367f032d93F642f64180aa3" as const;

const DEFAULT_TRANSFER_WINDOW: PayerTransferWindow = Object.freeze({
	expiresAfterMs: 15 * 60_000,
	minExpiresAfterMs: 5 * 60_000,
	watchGraceMs: 60 * 60_000,
	minWatchGraceMs: 10 * 60_000,
});

const evmAsset = (
	networkId: string,
	chainId: number,
	symbol: "USDC" | "USDT",
	address: string,
): StablecoinRegistryAsset => {
	const pin = evmAssetEvidence(networkId, symbol);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for ${networkId}/${symbol}`);
	}
	const canonicalAddress = address.toLowerCase();
	return Object.freeze({
		id: `eip155:${chainId}/erc20:${canonicalAddress}`,
		symbol,
		address,
		canonicalAddress,
		decimals: 6,
		unit: "USD",
		step: STABLECOIN_ASSET_STEP,
		min: STABLECOIN_ASSET_MIN,
		max_amount: STABLECOIN_ASSET_MAX,
		high_value_from: STABLECOIN_HIGH_VALUE_FROM,
		reserveOffset: true,
		source: pin.source,
		checked: pin.checked,
	});
};

const evmNetwork = (
	spec: Omit<
		EvmRegistryNetwork,
		| "family"
		| "request_budget"
		| "payment_uri_verified"
		| "high_value_from"
		| "stall_after_seconds"
		| "window"
		| "source"
		| "checked"
		| "assets"
	> & {
		readonly stall_after_seconds?: number;
		readonly contracts: readonly {
			readonly symbol: "USDC" | "USDT";
			readonly address: string;
		}[];
	},
): EvmRegistryNetwork => {
	const pin = evmNetworkEvidence(spec.id);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for network ${spec.id}`);
	}
	const { contracts, stall_after_seconds, ...rest } = spec;
	return Object.freeze({
		...rest,
		family: "evm",
		request_budget: STABLECOIN_REQUEST_BUDGET,
		payment_uri_verified: false,
		high_value_from: STABLECOIN_HIGH_VALUE_FROM,
		stall_after_seconds:
			stall_after_seconds ??
			(spec.id === "ethereum" || spec.id === "ethereum-sepolia"
				? DEFAULT_STALL_AFTER_SECONDS
				: L2_STALL_AFTER_SECONDS),
		window: Object.freeze({
			...DEFAULT_TRANSFER_WINDOW,
			finalityBoundMs: spec.expected_wait_seconds.max * 1000,
		}),
		source: pin.source,
		checked: pin.checked,
		assets: Object.freeze(
			contracts.map(({ symbol, address }) =>
				evmAsset(spec.id, spec.chainId, symbol, address),
			),
		),
	});
};

export const EVM_NETWORKS: readonly EvmRegistryNetwork[] = Object.freeze([
	evmNetwork({
		id: "ethereum",
		slug: "ethereum",
		name: "Ethereum",
		chainId: 1,
		testnet: false,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 780, max: 960 },
		explorer_name: "Etherscan",
		explorer_tx_template: "https://etherscan.io/tx/{tx}",
		public_rpc_hosts: [
			"eth.llamarpc.com",
			"ethereum-rpc.publicnode.com",
			"rpc.ankr.com",
			"cloudflare-eth.com",
			"rpc.flashbots.net",
			"1rpc.io",
			"eth.drpc.org",
			"eth.merkle.io",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
			},
			{
				symbol: "USDT",
				address: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
			},
		],
	}),
	evmNetwork({
		id: "base",
		slug: "base",
		name: "Base",
		chainId: 8453,
		testnet: false,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "Basescan",
		explorer_tx_template: "https://basescan.org/tx/{tx}",
		public_rpc_hosts: [
			"mainnet.base.org",
			"base-rpc.publicnode.com",
			"base.llamarpc.com",
			"rpc.ankr.com",
			"1rpc.io",
			"base.drpc.org",
			"base.meowrpc.com",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
			},
		],
	}),
	evmNetwork({
		id: "arbitrum",
		slug: "arbitrum",
		name: "Arbitrum",
		chainId: 42161,
		testnet: false,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "Arbiscan",
		explorer_tx_template: "https://arbiscan.io/tx/{tx}",
		public_rpc_hosts: [
			"arb1.arbitrum.io",
			"arbitrum-one-rpc.publicnode.com",
			"arbitrum.llamarpc.com",
			"rpc.ankr.com",
			"1rpc.io",
			"arbitrum.drpc.org",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
			},
		],
	}),
	evmNetwork({
		id: "optimism",
		slug: "optimism",
		name: "Optimism",
		chainId: 10,
		testnet: false,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "OP Mainnet Etherscan",
		explorer_tx_template: "https://optimistic.etherscan.io/tx/{tx}",
		public_rpc_hosts: [
			"mainnet.optimism.io",
			"optimism-rpc.publicnode.com",
			"optimism.llamarpc.com",
			"rpc.ankr.com",
			"1rpc.io",
			"optimism.drpc.org",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
			},
		],
	}),
	evmNetwork({
		id: "polygon",
		slug: "polygon",
		name: "Polygon",
		chainId: 137,
		testnet: false,
		fee_asset: "POL",
		expected_wait_seconds: { min: 60, max: 300 },
		explorer_name: "Polygonscan",
		explorer_tx_template: "https://polygonscan.com/tx/{tx}",
		public_rpc_hosts: [
			"polygon-rpc.com",
			"polygon-bor-rpc.publicnode.com",
			"polygon.llamarpc.com",
			"rpc.ankr.com",
			"1rpc.io",
			"polygon.drpc.org",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
			},
		],
	}),
	evmNetwork({
		id: "ethereum-sepolia",
		slug: "sepolia",
		name: "Ethereum Sepolia",
		chainId: 11155111,
		testnet: true,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 780, max: 960 },
		explorer_name: "Sepolia Etherscan",
		explorer_tx_template: "https://sepolia.etherscan.io/tx/{tx}",
		public_rpc_hosts: [
			"rpc.sepolia.org",
			"ethereum-sepolia-rpc.publicnode.com",
			"rpc.ankr.com",
			"1rpc.io",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
			},
		],
	}),
	evmNetwork({
		id: "base-sepolia",
		slug: "base_sepolia",
		name: "Base Sepolia",
		chainId: 84532,
		testnet: true,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "Base Sepolia Basescan",
		explorer_tx_template: "https://sepolia.basescan.org/tx/{tx}",
		public_rpc_hosts: [
			"sepolia.base.org",
			"base-sepolia-rpc.publicnode.com",
			"rpc.ankr.com",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
			},
		],
	}),
	evmNetwork({
		id: "arbitrum-sepolia",
		slug: "arbitrum_sepolia",
		name: "Arbitrum Sepolia",
		chainId: 421614,
		testnet: true,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "Arbitrum Sepolia Arbiscan",
		explorer_tx_template: "https://sepolia.arbiscan.io/tx/{tx}",
		public_rpc_hosts: [
			"sepolia-rollup.arbitrum.io",
			"arbitrum-sepolia-rpc.publicnode.com",
			"rpc.ankr.com",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d",
			},
		],
	}),
	evmNetwork({
		id: "optimism-sepolia",
		slug: "optimism_sepolia",
		name: "Optimism Sepolia",
		chainId: 11155420,
		testnet: true,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 60, max: 960 },
		explorer_name: "OP Sepolia Etherscan",
		explorer_tx_template: "https://sepolia-optimism.etherscan.io/tx/{tx}",
		public_rpc_hosts: [
			"sepolia.optimism.io",
			"optimism-sepolia-rpc.publicnode.com",
			"rpc.ankr.com",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x5fd84259d66Cd46123540766Be93DFE6D43130D7",
			},
		],
	}),
	evmNetwork({
		id: "polygon-amoy",
		slug: "polygon_amoy",
		name: "Polygon Amoy",
		chainId: 80002,
		testnet: true,
		fee_asset: "POL",
		expected_wait_seconds: { min: 60, max: 300 },
		explorer_name: "Amoy Polygonscan",
		explorer_tx_template: "https://amoy.polygonscan.com/tx/{tx}",
		public_rpc_hosts: [
			"rpc-amoy.polygon.technology",
			"polygon-amoy-bor-rpc.publicnode.com",
			"rpc.ankr.com",
		],
		contracts: [
			{
				symbol: "USDC",
				address: "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582",
			},
		],
	}),
	// Local Anvil nodes mine on demand, so local rows skip the latest-block stall check.
	evmNetwork({
		id: EVM_LOCAL_NETWORK_ID,
		slug: EVM_LOCAL_NETWORK_SLUG,
		name: "Local EVM",
		chainId: EVM_LOCAL_CHAIN_ID,
		testnet: true,
		local: true,
		fee_asset: "ETH",
		expected_wait_seconds: { min: 1, max: 5 },
		explorer_name: "Local EVM",
		explorer_tx_template: "",
		public_rpc_hosts: [],
		contracts: [
			{
				symbol: "USDC",
				address: EVM_LOCAL_USDC_ADDRESS,
			},
		],
	}),
]);

export const EVM_MAINNET_NETWORKS = Object.freeze(
	EVM_NETWORKS.filter((network) => !network.testnet),
);

export const EVM_TESTNET_NETWORKS = Object.freeze(
	EVM_NETWORKS.filter((network) => network.testnet),
);

export const EVM_LOCAL_NETWORKS = Object.freeze(
	EVM_NETWORKS.filter((network) => network.local === true),
);

export const findEvmNetworkById = (
	id: string,
): EvmRegistryNetwork | undefined =>
	EVM_NETWORKS.find((network) => network.id === id);

export const findEvmNetworkBySlug = (
	slug: string,
): EvmRegistryNetwork | undefined =>
	EVM_NETWORKS.find((network) => network.slug === slug);
