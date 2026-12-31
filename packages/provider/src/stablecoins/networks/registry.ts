import type { PayerTransferWindow } from "../contract";
import {
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_NETWORK_SLUG,
	SOLANA_LOCAL_USDC_MINT,
} from "../solana/local";
import {
	canonicalAddress as canonicalTronAddress,
	chainReference as tronChainReference,
} from "../tron/address";
import {
	evmAssetEvidence,
	evmNetworkEvidence,
	evmX402Evidence,
	type RegistryPin,
	solanaAssetEvidence,
	solanaNetworkEvidence,
	tronAssetEvidence,
	tronNetworkEvidence,
} from "./evidence";
import {
	DEFAULT_STALL_AFTER_SECONDS,
	L2_STALL_AFTER_SECONDS,
} from "./thresholds";

export const FAMILIES = ["evm", "solana", "tron"] as const;

export type StablecoinFamily = (typeof FAMILIES)[number];

export const BROWSER_TRANSPORTS = {
	evm: ["walletconnect"],
	solana: ["walletconnect"],
	tron: [],
} as const satisfies Record<StablecoinFamily, readonly "walletconnect"[]>;

export const STABLECOIN_SYMBOLS = ["USDC", "USDT"] as const;

export interface RequestBudget {
	readonly requestsPerSecond: number;
	readonly burst: number;
}

export interface StablecoinX402Data {
	readonly transferMethod: "eip3009";
	readonly domain: { readonly name: string; readonly version: string };
	readonly min: bigint;
	readonly max: bigint;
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
	readonly x402?: StablecoinX402Data;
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
	readonly explorer_name: string | null;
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
	readonly explorer_name: string;
}

export interface SolanaRegistryNetwork extends StablecoinRegistryNetworkBase {
	readonly family: "solana";
	readonly genesisHash: string | null;
	readonly tx_id_pattern: RegExp;
	readonly faucets: readonly string[];
}

export interface TronRegistryNetwork extends StablecoinRegistryNetworkBase {
	readonly family: "tron";
	readonly api_url: string;
	readonly tx_id_pattern: RegExp;
	readonly faucets: readonly string[];
}

export type StablecoinRegistryNetwork =
	| EvmRegistryNetwork
	| SolanaRegistryNetwork
	| TronRegistryNetwork;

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

export const X402_ASSET_MIN = 10_000n;
export const X402_ASSET_MAX = 10_000_000n;

export const checkEvmX402Row = (
	network: Pick<EvmRegistryNetwork, "id" | "assets">,
): readonly string[] => {
	const problems: string[] = [];
	for (const asset of network.assets) {
		if (asset.x402 === undefined) continue;
		const pin = evmX402Evidence(network.id, asset.symbol);
		if (pin === undefined) {
			problems.push(`${asset.id}: x402 data has no evidence entry`);
			continue;
		}
		const pinned = [
			["transfer method", asset.x402.transferMethod, pin.transferMethod],
			["domain name", asset.x402.domain.name, pin.domainName],
			["domain version", asset.x402.domain.version, pin.domainVersion],
			["min", asset.x402.min, { ...pin.amount, value: pin.amount.value.min }],
			["max", asset.x402.max, { ...pin.amount, value: pin.amount.value.max }],
		] as const;
		for (const [label, value, evidence] of pinned) {
			if (evidence.source === "" || evidence.checked === "") {
				problems.push(`${asset.id}: x402 ${label} has no source or date`);
			} else if (evidence.value !== value) {
				problems.push(`${asset.id}: x402 ${label} differs from evidence`);
			}
		}
	}
	return problems;
};

interface EvmRegistryContract {
	readonly symbol: "USDC" | "USDT";
	readonly address: string;
	readonly x402?: StablecoinX402Data["domain"];
}

const evmAsset = (
	networkId: string,
	chainId: number,
	{ symbol, address, x402 }: EvmRegistryContract,
): StablecoinRegistryAsset => {
	const pin = evmAssetEvidence(networkId, symbol);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for ${networkId}/${symbol}`);
	}
	const canonicalAddress = address.toLowerCase();
	const asset: StablecoinRegistryAsset = {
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
	};
	if (x402 === undefined) return Object.freeze(asset);
	return Object.freeze({
		...asset,
		x402: Object.freeze({
			transferMethod: "eip3009",
			domain: Object.freeze({ ...x402 }),
			min: X402_ASSET_MIN,
			max: X402_ASSET_MAX,
		}),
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
		| "source"
		| "checked"
		| "assets"
	> & {
		readonly stall_after_seconds?: number;
		readonly contracts: readonly EvmRegistryContract[];
	},
): EvmRegistryNetwork => {
	const pin = evmNetworkEvidence(spec.id);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for network ${spec.id}`);
	}
	const { contracts, stall_after_seconds, ...rest } = spec;
	const network: EvmRegistryNetwork = Object.freeze({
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
		window: Object.freeze({ ...spec.window }),
		source: pin.source,
		checked: pin.checked,
		assets: Object.freeze(
			contracts.map((contract) => evmAsset(spec.id, spec.chainId, contract)),
		),
	});
	const problems = checkEvmX402Row(network);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return network;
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
				x402: { name: "USD Coin", version: "2" },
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 300_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
				x402: { name: "USDC", version: "2" },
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 960_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 300_000,
		},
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
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 5_000,
		},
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

export const SOLANA_TX_ID_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
export const SOLANA_FINALITY_SECONDS = 13;

export const checkSolanaRegistryRow = (
	network: SolanaRegistryNetwork,
): readonly string[] => {
	const problems: string[] = [];
	const pin = solanaNetworkEvidence(network.id);
	if (pin === undefined) problems.push(`${network.id}: no evidence entry`);
	else if (pin.genesisHash !== network.genesisHash) {
		problems.push(`${network.id}: genesis hash differs from evidence`);
	}
	for (const asset of network.assets) {
		if (solanaAssetEvidence(network.id, asset.symbol) === undefined) {
			problems.push(`${asset.id}: no evidence entry`);
		}
		if (!(asset.high_value_from > 0n)) {
			problems.push(`${asset.id}: no high_value_from`);
		}
	}
	return problems;
};

const solanaNetwork = (spec: {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly testnet: boolean;
	readonly local?: true;
	readonly explorer_name: string | null;
	readonly explorer_tx_template: string;
	readonly public_rpc_hosts: readonly string[];
	readonly faucets: readonly string[];
	readonly window: PayerTransferWindow;
	readonly mints: readonly {
		readonly symbol: "USDC" | "USDT";
		readonly mint: string;
	}[];
}): SolanaRegistryNetwork => {
	const pin = solanaNetworkEvidence(spec.id);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for network ${spec.id}`);
	}
	const { mints, ...rest } = spec;
	const network: SolanaRegistryNetwork = Object.freeze({
		...rest,
		family: "solana",
		genesisHash: pin.genesisHash,
		fee_asset: "SOL",
		expected_wait_seconds: { min: SOLANA_FINALITY_SECONDS, max: 60 },
		tx_id_pattern: SOLANA_TX_ID_PATTERN,
		request_budget: Object.freeze({ ...pin.request_budget }),
		payment_uri_verified: false,
		high_value_from: STABLECOIN_HIGH_VALUE_FROM,
		stall_after_seconds: L2_STALL_AFTER_SECONDS,
		window: Object.freeze({ ...spec.window }),
		source: pin.source,
		checked: pin.checked,
		assets: Object.freeze(
			mints.map(({ symbol, mint }): StablecoinRegistryAsset => {
				const assetPin = solanaAssetEvidence(spec.id, symbol);
				if (assetPin === undefined) {
					throw new Error(`Missing registry evidence for ${spec.id}/${symbol}`);
				}
				return Object.freeze({
					id: `${spec.id}/token:${mint}`,
					symbol,
					address: mint,
					canonicalAddress: mint,
					decimals: 6,
					unit: "USD",
					step: STABLECOIN_ASSET_STEP,
					min: STABLECOIN_ASSET_MIN,
					max_amount: STABLECOIN_ASSET_MAX,
					high_value_from: STABLECOIN_HIGH_VALUE_FROM,
					reserveOffset: true,
					source: assetPin.source,
					checked: assetPin.checked,
				});
			}),
		),
	});
	const problems = checkSolanaRegistryRow(network);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return network;
};

export const SOLANA_NETWORKS: readonly SolanaRegistryNetwork[] = Object.freeze([
	solanaNetwork({
		id: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
		slug: "solana",
		name: "Solana",
		testnet: false,
		explorer_name: "Solana Explorer",
		explorer_tx_template: "https://explorer.solana.com/tx/{tx}",
		public_rpc_hosts: [
			"api.mainnet.solana.com",
			"api.mainnet-beta.solana.com",
			"solana-rpc.publicnode.com",
			"rpc.ankr.com",
			"solana.drpc.org",
		],
		faucets: [],
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 60_000,
		},
		mints: [
			{ symbol: "USDC", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
			{ symbol: "USDT", mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
		],
	}),
	solanaNetwork({
		id: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
		slug: "solana_devnet",
		name: "Solana Devnet",
		testnet: true,
		explorer_name: "Solana Explorer",
		explorer_tx_template: "https://explorer.solana.com/tx/{tx}?cluster=devnet",
		public_rpc_hosts: ["api.devnet.solana.com", "rpc.ankr.com"],
		faucets: ["https://faucet.solana.com", "https://faucet.circle.com"],
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 60_000,
		},
		mints: [
			{ symbol: "USDC", mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" },
		],
	}),
	solanaNetwork({
		id: SOLANA_LOCAL_NETWORK_ID,
		slug: SOLANA_LOCAL_NETWORK_SLUG,
		name: "Local Solana",
		testnet: true,
		local: true,
		explorer_name: null,
		explorer_tx_template: "",
		public_rpc_hosts: [],
		faucets: [],
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 60_000,
		},
		mints: [{ symbol: "USDC", mint: SOLANA_LOCAL_USDC_MINT }],
	}),
]);

export const findSolanaNetworkById = (
	id: string,
): SolanaRegistryNetwork | undefined =>
	SOLANA_NETWORKS.find((network) => network.id === id);

export const TRON_TX_ID_PATTERN = /^[0-9a-f]{64}$/;
export const TRON_SOLIDIFIED_SECONDS = 57;

const TRON_NAMESPACE = "tron:";

export const tronHexNetworkId = (id: string): string | null => {
	if (!id.startsWith(TRON_NAMESPACE)) return null;
	const reference = id.slice(TRON_NAMESPACE.length);
	if (!/^[1-9][0-9]*$/.test(reference)) return null;
	return `${TRON_NAMESPACE}0x${BigInt(reference).toString(16)}`;
};

export const normalizeTronNetworkId = (id: string): string | null => {
	if (!id.startsWith(TRON_NAMESPACE)) return null;
	const reference = id.slice(TRON_NAMESPACE.length).toLowerCase();
	if (/^0x[0-9a-f]{1,8}$/.test(reference)) {
		return `${TRON_NAMESPACE}${BigInt(reference).toString()}`;
	}
	return /^[1-9][0-9]*$/.test(reference) ? id : null;
};

export const checkTronRegistryRow = (
	network: TronRegistryNetwork,
): readonly string[] => {
	const problems: string[] = [];
	const pin = tronNetworkEvidence(network.id);
	if (pin === undefined) problems.push(`${network.id}: no evidence entry`);
	else if (
		`${TRON_NAMESPACE}${tronChainReference(pin.genesisBlockId)}` !== network.id
	) {
		problems.push(`${network.id}: genesis block id differs from evidence`);
	}
	for (const asset of network.assets) {
		if (tronAssetEvidence(network.id, asset.symbol) === undefined) {
			problems.push(`${asset.id}: no evidence entry`);
		}
		if (canonicalTronAddress(asset.address) !== asset.address) {
			problems.push(`${asset.id}: contract is not a canonical Tron address`);
		}
		if (!(asset.high_value_from > 0n)) {
			problems.push(`${asset.id}: no high_value_from`);
		}
	}
	return problems;
};

const tronNetwork = (spec: {
	readonly id: string;
	readonly slug: string;
	readonly name: string;
	readonly testnet: boolean;
	readonly api_url: string;
	readonly explorer_tx_template: string;
	readonly faucets: readonly string[];
	readonly window: PayerTransferWindow;
	readonly contracts: readonly {
		readonly symbol: "USDT";
		readonly contract: string;
	}[];
}): TronRegistryNetwork => {
	const pin = tronNetworkEvidence(spec.id);
	if (pin === undefined) {
		throw new Error(`Missing registry evidence for network ${spec.id}`);
	}
	const { contracts, ...rest } = spec;
	const network: TronRegistryNetwork = Object.freeze({
		...rest,
		family: "tron",
		fee_asset: "TRX",
		expected_wait_seconds: { min: TRON_SOLIDIFIED_SECONDS, max: 90 },
		explorer_name: "Tronscan",
		public_rpc_hosts: [],
		tx_id_pattern: TRON_TX_ID_PATTERN,
		request_budget: Object.freeze({ ...pin.request_budget }),
		payment_uri_verified: false,
		high_value_from: STABLECOIN_HIGH_VALUE_FROM,
		stall_after_seconds: L2_STALL_AFTER_SECONDS,
		window: Object.freeze({ ...spec.window }),
		source: pin.source,
		checked: pin.checked,
		assets: Object.freeze(
			contracts.map(({ symbol, contract }): StablecoinRegistryAsset => {
				const assetPin = tronAssetEvidence(spec.id, symbol);
				if (assetPin === undefined) {
					throw new Error(`Missing registry evidence for ${spec.id}/${symbol}`);
				}
				return Object.freeze({
					id: `${spec.id}/trc20:${contract}`,
					symbol,
					address: contract,
					canonicalAddress: contract,
					decimals: 6,
					unit: "USD",
					step: STABLECOIN_ASSET_STEP,
					min: STABLECOIN_ASSET_MIN,
					max_amount: STABLECOIN_ASSET_MAX,
					high_value_from: STABLECOIN_HIGH_VALUE_FROM,
					reserveOffset: true,
					source: assetPin.source,
					checked: assetPin.checked,
				});
			}),
		),
	});
	const problems = checkTronRegistryRow(network);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return network;
};

export const TRON_NETWORKS: readonly TronRegistryNetwork[] = Object.freeze([
	tronNetwork({
		id: "tron:728126428",
		slug: "tron",
		name: "Tron",
		testnet: false,
		api_url: "https://api.trongrid.io",
		explorer_tx_template: "https://tronscan.org/#/transaction/{tx}",
		faucets: [],
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 90_000,
		},
		contracts: [
			{ symbol: "USDT", contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
		],
	}),
	tronNetwork({
		id: "tron:3448148188",
		slug: "tron_nile",
		name: "Tron Nile",
		testnet: true,
		api_url: "https://nile.trongrid.io",
		explorer_tx_template: "https://nile.tronscan.org/#/transaction/{tx}",
		faucets: ["https://nileex.io/join/getJoinPage"],
		window: {
			expiresAfterMs: 15 * 60_000,
			minExpiresAfterMs: 5 * 60_000,
			watchGraceMs: 60 * 60_000,
			minWatchGraceMs: 10 * 60_000,
			finalityBoundMs: 90_000,
		},
		contracts: [
			{ symbol: "USDT", contract: "TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf" },
		],
	}),
]);

export const findTronNetworkById = (
	id: string,
): TronRegistryNetwork | undefined => {
	const normalized = normalizeTronNetworkId(id);
	return normalized === null
		? undefined
		: TRON_NETWORKS.find((network) => network.id === normalized);
};

export const BUILT_IN_ASSETS = Object.freeze(
	[...EVM_NETWORKS, ...SOLANA_NETWORKS, ...TRON_NETWORKS].flatMap((network) =>
		network.assets.map((asset) => ({
			network: network.id,
			id: asset.id,
			symbol: asset.symbol,
			decimals: asset.decimals,
			unit: asset.unit,
		})),
	),
);
