import { solanaSimulatedAccount } from "@senly/provider/solana";
import {
	createConfiguredStablecoinAdapters,
	createStablecoinAdapterForCheck,
	checkSolanaRegistryRow,
	SOLANA_NETWORKS,
	type SolanaRegistryNetwork,
} from "@senly/provider/stablecoins";
import {
	STABLECOIN_CATALOG,
	solanaCatalogEntry,
} from "@senly/provider/stablecoins/catalog";
import { describe, expect, it } from "vitest";

import { activate } from "@/core/providers/activation";
import { describeProviders, loadCatalogPeer } from "@/core/providers/catalog";
import type { NetworkReport } from "@/core/providers/types";
import type { JsonValue } from "@/core/utils/metadata";

const MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const ADDRESS = solanaSimulatedAccount(new TextEncoder().encode("merchant"));
const LOADED = { type: "loaded" } as const;

const report = (env: Record<string, string>) =>
	activate({
		catalog: STABLECOIN_CATALOG,
		env: Object.freeze({ NODE_ENV: "test", ...env }),
		baseURL: null,
		storedMode: null,
		peers: { solana: LOADED, evm: LOADED },
		pins: {},
	});

const solanaNetwork = (
	env: Record<string, string>,
	id: string,
): NetworkReport | undefined =>
	report(env)
		.providers.find((provider) => provider.key === "solana")
		?.networks.find((network) => network.id === id);

const MAINNET_ENV = {
	SENLY_SOLANA_ADDRESS: ADDRESS,
	SENLY_SOLANA_RPC_URLS: "https://rpc.example.com",
};

const row = (id: string): SolanaRegistryNetwork => {
	const found = SOLANA_NETWORKS.find((network) => network.id === id);
	if (found === undefined) throw new Error(`no registry row ${id}`);
	return found;
};

describe("Solana registry rows", () => {
	it("pins mainnet USDC and USDT mints with 6 decimals and the mainnet genesis hash", () => {
		const mainnet = row(MAINNET);
		expect(mainnet).toMatchObject({
			family: "solana",
			slug: "solana",
			testnet: false,
			genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
			fee_asset: "SOL",
			explorer_tx_template: "https://explorer.solana.com/tx/{tx}",
			request_budget: { requestsPerSecond: 4, burst: 40 },
			high_value_from: 1_000_000_000n,
		});
		expect(
			mainnet.assets.map(({ symbol, address, decimals }) => ({
				symbol,
				address,
				decimals,
			})),
		).toEqual([
			{
				symbol: "USDC",
				address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
				decimals: 6,
			},
			{
				symbol: "USDT",
				address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
				decimals: 6,
			},
		]);
		expect(mainnet.expected_wait_seconds.min).toBe(13);
		expect(mainnet.window.finalityBoundMs).toBe(
			mainnet.expected_wait_seconds.max * 1000,
		);
	});

	it("pins devnet USDC from Circle and the devnet genesis hash", () => {
		const devnet = row(DEVNET);
		expect(devnet).toMatchObject({
			slug: "solana_devnet",
			testnet: true,
			genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
			explorer_tx_template:
				"https://explorer.solana.com/tx/{tx}?cluster=devnet",
		});
		expect(devnet.faucets.length).toBeGreaterThan(0);
		expect(
			devnet.assets.map(({ symbol, address }) => [symbol, address]),
		).toEqual([["USDC", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"]]);
	});

	it("gives every Solana asset row an evidence entry, a checked date and high_value_from", () => {
		for (const network of SOLANA_NETWORKS) {
			expect(checkSolanaRegistryRow(network)).toEqual([]);
			expect(network.id.startsWith("solana:")).toBe(true);
			if (network.local === true) continue;
			expect(network.id).toBe(`solana:${network.genesisHash?.slice(0, 32)}`);
			for (const asset of network.assets) {
				expect(asset.high_value_from).toBe(1_000_000_000n);
				expect(asset.source).toMatch(/^https:\/\//);
				expect(asset.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			}
		}
	});

	it("fails a Solana row without an evidence entry or without high_value_from", () => {
		const mainnet = row(MAINNET);
		expect(
			checkSolanaRegistryRow({ ...mainnet, id: "solana:unpinned" }),
		).not.toEqual([]);
		const [asset] = mainnet.assets;
		expect(
			checkSolanaRegistryRow({
				...mainnet,
				assets: [{ ...asset!, high_value_from: 0n }],
			}),
		).toEqual([`${asset!.id}: no high_value_from`]);
	});
});

describe("solana catalogue entry", () => {
	it("activates solana and leaves an unset solana_devnet inactive with no blocking reason", () => {
		const provider = report(MAINNET_ENV).providers.find(
			(entry) => entry.key === "solana",
		);
		expect(provider?.status).toBe("active");
		expect(provider?.networks.find((n) => n.id === MAINNET)).toMatchObject({
			state: "active",
			reasons: [],
		});
		const devnet = provider?.networks.find((n) => n.id === DEVNET);
		expect(devnet?.state).toBe("unset");
		expect(devnet?.reasons.map((reason) => reason.type)).toEqual([
			"missing_variable",
			"missing_variable",
		]);
	});

	it("blocks solana_devnet on a live instance with test_network_on_live_instance", () => {
		const devnet = solanaNetwork(
			{
				...MAINNET_ENV,
				SENLY_SOLANA_DEVNET_ADDRESS: ADDRESS,
				SENLY_SOLANA_DEVNET_RPC_URLS: "https://devnet.example.com",
			},
			DEVNET,
		);
		expect(devnet?.reasons).toEqual([
			{ type: "test_network_on_live_instance" },
		]);
	});

	it("rejects a pinned public RPC host on the live network", () => {
		const mainnet = solanaNetwork(
			{
				...MAINNET_ENV,
				SENLY_SOLANA_RPC_URLS: "https://api.mainnet-beta.solana.com",
			},
			MAINNET,
		);
		expect(mainnet?.state).not.toBe("active");
		expect(mainnet?.reasons).toContainEqual(
			expect.objectContaining({
				type: "invalid_variable",
				variable: "SENLY_SOLANA_RPC_URLS",
				code: "STABLECOIN_RPC_URL_PUBLIC",
			}),
		);
	});

	it.each([
		["", "ASSETS_EMPTY"],
		["USDC,", "ASSETS_ENTRY_EMPTY"],
		["USDC,USDC", "ASSETS_DUPLICATE"],
		["USDC,FOO", "ASSETS_UNKNOWN"],
	])("treats SENLY_SOLANA_ASSETS=%j as invalid_variable", (value, code) => {
		const mainnet = solanaNetwork(
			{ ...MAINNET_ENV, SENLY_SOLANA_ASSETS: value },
			MAINNET,
		);
		expect(mainnet?.state).toBe("invalid");
		expect(mainnet?.reasons).toContainEqual(
			expect.objectContaining({
				type: "invalid_variable",
				variable: "SENLY_SOLANA_ASSETS",
				code,
			}),
		);
	});

	it("builds the twin through twin() without loading a Solana peer", async () => {
		expect(solanaCatalogEntry.browserTransports).toEqual(["walletconnect"]);
		const twin = await solanaCatalogEntry.twin();
		expect(twin.id).toBe("SOLANA");
		expect(twin.describe().networks.map((network) => network.id)).toEqual([
			MAINNET,
			DEVNET,
			"solana:localnet",
		]);
	});

	it("describes every SENLY_SOLANA_* variable with a summary and a secret mark", () => {
		const solana = describeProviders(STABLECOIN_CATALOG).find(
			(entry) => entry.key === "solana",
		);
		expect(solana?.variables.map(({ name, secret }) => [name, secret])).toEqual(
			[
				["SENLY_SOLANA_ADDRESS", false],
				["SENLY_SOLANA_RPC_URLS", true],
				["SENLY_SOLANA_ASSETS", false],
				["SENLY_SOLANA_DEVNET_ADDRESS", false],
				["SENLY_SOLANA_DEVNET_RPC_URLS", true],
				["SENLY_SOLANA_DEVNET_ASSETS", false],
				["SENLY_SOLANA_LOCAL_ADDRESS", false],
				["SENLY_SOLANA_LOCAL_RPC_URLS", true],
				["SENLY_SOLANA_LOCAL_ASSETS", false],
			],
		);
		for (const variable of solana?.variables ?? []) {
			expect(variable.summary).toMatch(/\S/);
		}
	});
});

describe("solana runtime adapters", () => {
	const env = { NODE_ENV: "test", ...MAINNET_ENV };
	const loadPeer = (providerKey: string, peerName?: string) =>
		loadCatalogPeer(providerKey, STABLECOIN_CATALOG, peerName);
	const rpc =
		(genesisHash: string | null) =>
		async (_url: string | URL | Request, init?: RequestInit) => {
			if (genesisHash === null) throw new TypeError("fetch failed");
			const body = JSON.parse(String(init?.body));
			const results = new Map<string, JsonValue>([
				["getGenesisHash", genesisHash],
				["getSlot", 100],
				["getBlockTime", Math.floor(Date.now() / 1000)],
				["getFirstAvailableBlock", 0],
				[
					"getBlock",
					{
						blockhash: "11111111111111111111111111111111",
						blockTime: Math.floor(Date.now() / 1000),
					},
				],
				["getAccountInfo", { context: { slot: 100 }, value: null }],
			]);
			return Response.json(
				results.has(body.method)
					? { jsonrpc: "2.0", id: body.id, result: results.get(body.method) }
					: {
							jsonrpc: "2.0",
							id: body.id,
							error: { code: -32601, message: "unavailable" },
						},
			);
		};

	it.each([
		["a dead RPC", null],
		["the wrong genesis hash", "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"],
	])(
		"reports a failing doctor row for an active Solana network with %s",
		async (_label, genesis) => {
			const adapter = await createStablecoinAdapterForCheck({
				adapterId: "SOLANA",
				env,
				report: report(MAINNET_ENV),
				loadPeer,
				fetchFn: rpc(genesis),
			});
			expect(adapter).not.toBeNull();
			const result = await adapter!.check(
				{ network: MAINNET },
				AbortSignal.timeout(10_000),
			);
			expect(result.outcome).not.toBe("passed");
			if (genesis !== null) {
				expect(result.results).toContainEqual(
					expect.objectContaining({
						status: "fail",
						code: "STABLECOIN_CHAIN_MISMATCH",
					}),
				);
			}
		},
	);

	it("keeps a watch-only adapter on the pinned address when the configured address changed", async () => {
		const pinned = solanaSimulatedAccount(new TextEncoder().encode("pinned"));
		const pins = { [`SOLANA:${MAINNET}`]: pinned };
		const providers = activate({
			catalog: STABLECOIN_CATALOG,
			env: Object.freeze(env),
			baseURL: null,
			storedMode: null,
			peers: { solana: LOADED },
			pins,
		});
		const adapters = await createConfiguredStablecoinAdapters({
			env,
			report: providers,
			pins,
			loadPeer,
			includeTwins: false,
		});
		const watcher = adapters.watchOnly.find((item) => item.id === "SOLANA");
		expect(watcher?.describe().networks.map((n) => [n.id, n.accounts])).toEqual(
			[[MAINNET, [pinned]]],
		);
		expect(adapters.live.some((item) => item.id === "SOLANA")).toBe(false);
	});

	it("registers the Solana twin under test clocks and its wording when Solana is inactive", async () => {
		const adapters = await createConfiguredStablecoinAdapters({
			env: { NODE_ENV: "test" },
			report: report({}),
			loadPeer,
			includeTwins: true,
		});
		expect(adapters.twins.map((item) => item.id)).toContain("SOLANA");
		expect(adapters.wording.map((item) => item.id)).toContain("SOLANA");
	});
});
