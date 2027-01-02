import type {
	StablecoinAssetOption,
	StablecoinNetworkOption,
} from "./checkout-client";

export const FUNDING_NETWORKS = {
	ethereum: {
		family: "evm",
		chainId: "1",
		assets: {
			USDC: "eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
			USDT: "eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7",
		},
	},
	base: {
		family: "evm",
		chainId: "8453",
		assets: {
			USDC: "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
		},
	},
	arbitrum: {
		family: "evm",
		chainId: "42161",
		assets: {
			USDC: "eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831",
		},
	},
	optimism: {
		family: "evm",
		chainId: "10",
		assets: {
			USDC: "eip155:10/erc20:0x0b2c639c533813f4aa9d7837caf62653d097ff85",
		},
	},
	polygon: {
		family: "evm",
		chainId: "137",
		assets: {
			USDC: "eip155:137/erc20:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
		},
	},
	"ethereum-sepolia": {
		family: "evm",
		chainId: "11155111",
		assets: {
			USDC: "eip155:11155111/erc20:0x1c7d4b196cb0c7b01d743fbc6116a902379c7238",
		},
	},
	"base-sepolia": {
		family: "evm",
		chainId: "84532",
		assets: {
			USDC: "eip155:84532/erc20:0x036cbd53842c5426634e7929541ec2318f3dcf7e",
		},
	},
	"arbitrum-sepolia": {
		family: "evm",
		chainId: "421614",
		assets: {
			USDC: "eip155:421614/erc20:0x75faf114eafb1bdbe2f0316df893fd58ce46aa4d",
		},
	},
	"optimism-sepolia": {
		family: "evm",
		chainId: "11155420",
		assets: {
			USDC: "eip155:11155420/erc20:0x5fd84259d66cd46123540766be93dfe6d43130d7",
		},
	},
	"polygon-amoy": {
		family: "evm",
		chainId: "80002",
		assets: {
			USDC: "eip155:80002/erc20:0x41e94eb019c0762f9bfcf9fb1e58725bfb0e7582",
		},
	},
	"eip155:31337": {
		family: "evm",
		chainId: "31337",
		assets: {
			USDC: "eip155:31337/erc20:0x5fbdb2315678afecb367f032d93f642f64180aa3",
		},
	},
	"solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": {
		family: "solana",
		assets: {
			USDC: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
			USDT: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
		},
	},
	"solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": {
		family: "solana",
		assets: {
			USDC: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/token:4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
		},
	},
	"solana:localnet": {
		family: "solana",
		assets: {
			USDC: "solana:localnet/token:28uccjZrkQVrJuSzd2y1AXo2QBwtDfTe3x7iNtsyzuHQ",
		},
	},
	"tron:728126428": {
		family: "tron",
		assets: { USDT: "tron:728126428/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t" },
	},
	"tron:3448148188": {
		family: "tron",
		assets: {
			USDT: "tron:3448148188/trc20:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf",
		},
	},
} as const;

type FundingNetwork = (
	| { family: "evm"; chainId: string }
	| { family: "solana" | "tron" }
) & {
	assets: Readonly<Record<string, string>>;
};

const symbols = new Set(
	Object.values(FUNDING_NETWORKS).flatMap(({ assets }) => Object.keys(assets)),
);

function isFundingNetwork(id: string): id is keyof typeof FUNDING_NETWORKS {
	return Object.hasOwn(FUNDING_NETWORKS, id);
}

export function networkBrandId(id: string): string {
	if (!isFundingNetwork(id)) return id;
	const { family } = FUNDING_NETWORKS[id];
	return family === "evm" ? id : family;
}

export function fundingDestination(
	destinations: Readonly<Record<string, string>>,
	network: Pick<
		StablecoinNetworkOption,
		"id" | "chainId" | "family" | "assets"
	>,
	asset: StablecoinAssetOption,
): string | undefined {
	if (symbols.has(asset.assetId)) return;
	if (Object.hasOwn(destinations, asset.assetId)) {
		return destinations[asset.assetId];
	}
	if (
		!Object.hasOwn(destinations, asset.symbol) ||
		!isFundingNetwork(network.id)
	) {
		return;
	}
	const trusted: FundingNetwork = FUNDING_NETWORKS[network.id];
	if (
		trusted.family !== network.family ||
		(trusted.family === "evm" ? trusted.chainId : network.id) !==
			network.chainId ||
		!Object.hasOwn(trusted.assets, asset.symbol) ||
		asset.decimals !== 6
	) {
		return;
	}
	const matches = network.assets.filter(
		(option) => option.symbol === asset.symbol,
	);
	if (
		matches.length !== 1 ||
		matches[0]?.assetId !== asset.assetId ||
		matches[0].decimals !== asset.decimals
	) {
		return;
	}
	const assetId =
		network.family === "evm" && /^0x[0-9a-f]{40}$/i.test(asset.assetId)
			? `eip155:${network.chainId}/erc20:${asset.assetId.toLowerCase()}`
			: asset.assetId;
	if (assetId !== trusted.assets[asset.symbol]) return;
	return destinations[asset.symbol];
}
