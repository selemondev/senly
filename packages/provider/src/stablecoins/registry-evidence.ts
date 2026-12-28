export interface RegistryPin {
	readonly source: string;
	readonly checked: string;
}

export const REGISTRY_CHECKED_DATE = "2026-11-27" as const;

export const CIRCLE_USDC_ADDRESSES_SOURCE =
	"https://developers.circle.com/stablecoins/usdc-contract-addresses";

export const TETHER_USDT_ADDRESSES_SOURCE =
	"https://tether.to/en/supported-protocols";

export const SOLANA_CLUSTERS_SOURCE =
	"https://solana.com/docs/references/clusters";

export const TRON_NETWORKS_SOURCE =
	"https://developers.tron.network/docs/networks";

export const TRON_CREDITS_SOURCE =
	"https://www.trongrid.io/changeLog/v1-12-0 (announced 2026-11-23; Free plan 500 Credits/s and 3M Credits/day per account)";

export const TRON_CHECKED_DATE = "2026-11-28" as const;

export interface TronNetworkPin extends RegistryPin {
	readonly genesisBlockId: string;
	readonly genesisBlockIdSource: string;
	readonly request_budget: {
		readonly requestsPerSecond: number;
		readonly burst: number;
	};
	readonly requestBudgetSource: string;
}

export const TRON_NETWORK_EVIDENCE = {
	"tron:728126428": {
		source: TRON_NETWORKS_SOURCE,
		checked: TRON_CHECKED_DATE,
		genesisBlockId:
			"00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc",
		genesisBlockIdSource:
			"wallet/getblockbynum num 0 result from https://api.trongrid.io",
		request_budget: { requestsPerSecond: 1, burst: 1 },
		requestBudgetSource: TRON_CREDITS_SOURCE,
	},
	"tron:3448148188": {
		source: TRON_NETWORKS_SOURCE,
		checked: TRON_CHECKED_DATE,
		genesisBlockId:
			"0000000000000000d698d4192c56cb6be724a558448e2684802de4d6cd8690dc",
		genesisBlockIdSource:
			"wallet/getblockbynum num 0 result from https://nile.trongrid.io",
		request_budget: { requestsPerSecond: 1, burst: 1 },
		requestBudgetSource: TRON_CREDITS_SOURCE,
	},
} as const satisfies Readonly<Record<string, TronNetworkPin>>;

export const TRON_ASSET_EVIDENCE = {
	"tron:728126428": {
		USDT: {
			source: `${TETHER_USDT_ADDRESSES_SOURCE}; decimals() = 6 via wallet/triggerconstantcontract on https://api.trongrid.io`,
			checked: TRON_CHECKED_DATE,
		},
	},
	"tron:3448148188": {
		USDT: {
			source:
				"Nile test token, not issued by Tether; decimals() = 6 via wallet/triggerconstantcontract on https://nile.trongrid.io",
			checked: TRON_CHECKED_DATE,
		},
	},
} as const satisfies Readonly<
	Record<string, Readonly<Record<string, RegistryPin>>>
>;

export interface SolanaNetworkPin extends RegistryPin {
	readonly genesisHash: string | null;
	readonly genesisHashSource: string;
	readonly request_budget: {
		readonly requestsPerSecond: number;
		readonly burst: number;
	};
}

export const SOLANA_NETWORK_EVIDENCE = {
	"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
		source: SOLANA_CLUSTERS_SOURCE,
		checked: REGISTRY_CHECKED_DATE,
		genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
		genesisHashSource:
			"getGenesisHash JSON-RPC result from https://api.mainnet-beta.solana.com",
		request_budget: { requestsPerSecond: 4, burst: 40 },
	},
	"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": {
		source: SOLANA_CLUSTERS_SOURCE,
		checked: REGISTRY_CHECKED_DATE,
		genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
		genesisHashSource:
			"getGenesisHash JSON-RPC result from https://api.devnet.solana.com",
		request_budget: { requestsPerSecond: 4, burst: 40 },
	},
	"solana:localnet": {
		source: "senly dev",
		checked: REGISTRY_CHECKED_DATE,
		genesisHash: null,
		genesisHashSource: "solana-test-validator creates a new genesis on reset",
		request_budget: { requestsPerSecond: 50, burst: 100 },
	},
} as const satisfies Readonly<Record<string, SolanaNetworkPin>>;

export const SOLANA_ASSET_EVIDENCE = {
	"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
		USDT: {
			source: TETHER_USDT_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"solana:localnet": {
		USDC: {
			source: "senly dev",
			checked: REGISTRY_CHECKED_DATE,
		},
	},
} as const satisfies Readonly<
	Record<string, Readonly<Record<string, RegistryPin>>>
>;

export const EVM_NETWORK_EVIDENCE = {
	ethereum: {
		source: "https://ethereum.org/en/developers/docs/networks/",
		checked: REGISTRY_CHECKED_DATE,
	},
	base: {
		source: "https://docs.base.org/chain/network-information",
		checked: REGISTRY_CHECKED_DATE,
	},
	arbitrum: {
		source:
			"https://docs.arbitrum.io/build-decentralized-apps/reference/node-providers",
		checked: REGISTRY_CHECKED_DATE,
	},
	optimism: {
		source: "https://docs.optimism.io/chain/networks",
		checked: REGISTRY_CHECKED_DATE,
	},
	polygon: {
		source: "https://docs.polygon.technology/pos/reference/rpc-endpoints/",
		checked: REGISTRY_CHECKED_DATE,
	},
	"ethereum-sepolia": {
		source: "https://ethereum.org/en/developers/docs/networks/#sepolia",
		checked: REGISTRY_CHECKED_DATE,
	},
	"base-sepolia": {
		source:
			"https://docs.base.org/chain/network-information#base-testnet-sepolia",
		checked: REGISTRY_CHECKED_DATE,
	},
	"arbitrum-sepolia": {
		source:
			"https://docs.arbitrum.io/build-decentralized-apps/reference/node-providers",
		checked: REGISTRY_CHECKED_DATE,
	},
	"optimism-sepolia": {
		source: "https://docs.optimism.io/chain/networks#op-sepolia",
		checked: REGISTRY_CHECKED_DATE,
	},
	"polygon-amoy": {
		source: "https://docs.polygon.technology/pos/reference/rpc-endpoints/#amoy",
		checked: REGISTRY_CHECKED_DATE,
	},
	"eip155:31337": {
		source: "https://book.getfoundry.sh/anvil/",
		checked: REGISTRY_CHECKED_DATE,
	},
} as const satisfies Readonly<Record<string, RegistryPin>>;

export const EVM_ASSET_EVIDENCE = {
	ethereum: {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
		USDT: {
			source: TETHER_USDT_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	base: {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	arbitrum: {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	optimism: {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	polygon: {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"ethereum-sepolia": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"base-sepolia": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"arbitrum-sepolia": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"optimism-sepolia": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"polygon-amoy": {
		USDC: {
			source: CIRCLE_USDC_ADDRESSES_SOURCE,
			checked: REGISTRY_CHECKED_DATE,
		},
	},
	"eip155:31337": {
		USDC: {
			source: "https://book.getfoundry.sh/anvil/",
			checked: REGISTRY_CHECKED_DATE,
		},
	},
} as const satisfies Readonly<
	Record<string, Readonly<Record<string, RegistryPin>>>
>;

export const X402_CHECKED_DATE = "2026-11-28" as const;

export const X402_EXACT_EVM_SCHEME_SOURCE =
	"https://github.com/coinbase/x402/blob/main/specs/schemes/exact/scheme_exact_evm.md";

export const X402_DEFAULT_ASSETS_SOURCE =
	"https://github.com/coinbase/x402/blob/main/typescript/packages/mechanisms/evm/src/defaultAssets.ts";

export const CIRCLE_EIP3009_SOURCE =
	"https://developers.circle.com/stablecoins/evm-smart-contracts";

export interface X402ValuePin<Value> extends RegistryPin {
	readonly value: Value;
}

export interface X402AssetPin {
	readonly transferMethod: X402ValuePin<"eip3009">;
	readonly domainName: X402ValuePin<string>;
	readonly domainVersion: X402ValuePin<string>;
	readonly amount: X402ValuePin<{ readonly min: bigint; readonly max: bigint }>;
}

const X402_AMOUNT_PIN = {
	value: { min: 10_000n, max: 10_000_000n },
	source: "https://github.com/selemondev/senly/issues/1607",
	checked: X402_CHECKED_DATE,
} as const;

const X402_TRANSFER_METHOD_PIN = {
	value: "eip3009",
	source: `${X402_EXACT_EVM_SCHEME_SOURCE}; ${CIRCLE_EIP3009_SOURCE}`,
	checked: X402_CHECKED_DATE,
} as const;

export const EVM_X402_EVIDENCE = {
	base: {
		USDC: {
			transferMethod: X402_TRANSFER_METHOD_PIN,
			domainName: {
				value: "USD Coin",
				source: `name() via eth_call on https://mainnet.base.org; ${X402_DEFAULT_ASSETS_SOURCE}`,
				checked: X402_CHECKED_DATE,
			},
			domainVersion: {
				value: "2",
				source: `version() via eth_call on https://mainnet.base.org, DOMAIN_SEPARATOR() 0x02fa7265e7c5d81118673727957699e4d68f74cd74b7db77da710fe8a2c7834f; ${X402_DEFAULT_ASSETS_SOURCE}`,
				checked: X402_CHECKED_DATE,
			},
			amount: X402_AMOUNT_PIN,
		},
	},
	"base-sepolia": {
		USDC: {
			transferMethod: X402_TRANSFER_METHOD_PIN,
			domainName: {
				value: "USDC",
				source: `name() via eth_call on https://sepolia.base.org; ${X402_DEFAULT_ASSETS_SOURCE}`,
				checked: X402_CHECKED_DATE,
			},
			domainVersion: {
				value: "2",
				source: `version() via eth_call on https://sepolia.base.org, DOMAIN_SEPARATOR() 0x71f17a3b2ff373b803d70a5a07c046c1a2bc8e89c09ef722fcb047abe94c9818; ${X402_DEFAULT_ASSETS_SOURCE}`,
				checked: X402_CHECKED_DATE,
			},
			amount: X402_AMOUNT_PIN,
		},
	},
} as const satisfies Readonly<Record<string, { readonly USDC: X402AssetPin }>>;

export const evmX402Evidence = (
	networkId: string,
	symbol: "USDC" | "USDT",
): X402AssetPin | undefined => {
	if (symbol !== "USDC" || !Object.hasOwn(EVM_X402_EVIDENCE, networkId)) {
		return undefined;
	}
	// SAFETY: Object.hasOwn verified networkId is a key of EVM_X402_EVIDENCE.
	return EVM_X402_EVIDENCE[networkId as keyof typeof EVM_X402_EVIDENCE].USDC;
};

export const evmNetworkEvidence = (
	networkId: string,
): RegistryPin | undefined =>
	Object.prototype.hasOwnProperty.call(EVM_NETWORK_EVIDENCE, networkId)
		? // SAFETY: Object.prototype.hasOwnProperty.call verified networkId is a key of EVM_NETWORK_EVIDENCE.
			EVM_NETWORK_EVIDENCE[networkId as keyof typeof EVM_NETWORK_EVIDENCE]
		: undefined;

export const evmAssetEvidence = (
	networkId: string,
	symbol: "USDC" | "USDT",
): RegistryPin | undefined => {
	if (!Object.prototype.hasOwnProperty.call(EVM_ASSET_EVIDENCE, networkId)) {
		return undefined;
	}
	// SAFETY: Object.prototype.hasOwnProperty.call verified networkId is a key of EVM_ASSET_EVIDENCE.
	const bySymbol = EVM_ASSET_EVIDENCE[
		networkId as keyof typeof EVM_ASSET_EVIDENCE
	] as Readonly<Record<string, RegistryPin>>;
	return Object.prototype.hasOwnProperty.call(bySymbol, symbol)
		? bySymbol[symbol]
		: undefined;
};

export const solanaNetworkEvidence = (
	networkId: string,
): SolanaNetworkPin | undefined =>
	Object.hasOwn(SOLANA_NETWORK_EVIDENCE, networkId)
		? // SAFETY: Object.hasOwn verified networkId is a key of SOLANA_NETWORK_EVIDENCE.
			SOLANA_NETWORK_EVIDENCE[networkId as keyof typeof SOLANA_NETWORK_EVIDENCE]
		: undefined;

export const solanaAssetEvidence = (
	networkId: string,
	symbol: "USDC" | "USDT",
): RegistryPin | undefined => {
	if (!Object.hasOwn(SOLANA_ASSET_EVIDENCE, networkId)) return undefined;
	// SAFETY: Object.hasOwn verified networkId is a key of SOLANA_ASSET_EVIDENCE.
	const bySymbol = SOLANA_ASSET_EVIDENCE[
		networkId as keyof typeof SOLANA_ASSET_EVIDENCE
	] as Readonly<Record<string, RegistryPin>>;
	return Object.hasOwn(bySymbol, symbol) ? bySymbol[symbol] : undefined;
};

export const tronNetworkEvidence = (
	networkId: string,
): TronNetworkPin | undefined =>
	Object.hasOwn(TRON_NETWORK_EVIDENCE, networkId)
		? // SAFETY: Object.hasOwn verified networkId is a key of TRON_NETWORK_EVIDENCE.
			TRON_NETWORK_EVIDENCE[networkId as keyof typeof TRON_NETWORK_EVIDENCE]
		: undefined;

export const tronAssetEvidence = (
	networkId: string,
	symbol: "USDC" | "USDT",
): RegistryPin | undefined => {
	if (!Object.hasOwn(TRON_ASSET_EVIDENCE, networkId)) return undefined;
	// SAFETY: Object.hasOwn verified networkId is a key of TRON_ASSET_EVIDENCE.
	const bySymbol = TRON_ASSET_EVIDENCE[
		networkId as keyof typeof TRON_ASSET_EVIDENCE
	] as Readonly<Record<string, RegistryPin>>;
	return Object.hasOwn(bySymbol, symbol) ? bySymbol[symbol] : undefined;
};
