import { expect, it } from "vitest";

import { FUNDING_NETWORKS, fundingDestination } from "../src/funding-assets";
import {
	stablecoinNetworkLogo,
	stablecoinNetworkColor,
} from "../src/stablecoin-networks";

type RegistryNetwork = {
	id: string;
	family: string;
	chainId?: number;

	assets: readonly { symbol: string; id: string; decimals: number }[];
};

it("allows funding shorthand only for unique built-in six-decimal tokens", async () => {
	const source = new URL(
		"../../provider/src/stablecoins/networks/registry.ts",
		import.meta.url,
	);
	const { EVM_NETWORKS, SOLANA_NETWORKS, TRON_NETWORKS } = await import(
		source.href
	);
	const networks: RegistryNetwork[] = [
		...EVM_NETWORKS,
		...SOLANA_NETWORKS,
		...TRON_NETWORKS,
	];
	const expected = Object.fromEntries(
		networks.map((network) => {
			const chainId =
				network.family === "evm" ? String(network.chainId) : network.id;
			const options = network.assets.map(({ symbol, id, decimals }) => ({
				symbol,
				assetId: id,
				decimals,
			}));
			for (const asset of options) {
				expect(
					fundingDestination(
						{ [asset.symbol]: "https://example.com/fund" },
						{ ...network, chainId, assets: options },
						asset,
					),
					network.id,
				).toBe("https://example.com/fund");
			}
			expect(stablecoinNetworkLogo(network.id), network.id).not.toBeNull();
			expect(stablecoinNetworkColor(network.id), network.id).not.toBe(
				stablecoinNetworkColor("unknown"),
			);
			const assets = Object.fromEntries(
				network.assets.map(({ symbol, id, decimals }) => {
					expect(decimals).toBe(6);
					return [symbol, id];
				}),
			);
			expect(Object.keys(assets)).toHaveLength(network.assets.length);
			const { family } = network;
			return [
				network.id,
				family === "evm" ? { family, chainId, assets } : { family, assets },
			];
		}),
	);
	expect(FUNDING_NETWORKS).toEqual(expected);
});
