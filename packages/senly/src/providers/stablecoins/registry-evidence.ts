export interface RegistryPin {
	readonly source: string;
	readonly checked: string;
}

export const REGISTRY_CHECKED_DATE = "2026-11-27" as const;

export const CIRCLE_USDC_ADDRESSES_SOURCE =
	"https://developers.circle.com/stablecoins/usdc-contract-addresses";

export const TETHER_USDT_ADDRESSES_SOURCE =
	"https://tether.to/en/supported-protocols";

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
