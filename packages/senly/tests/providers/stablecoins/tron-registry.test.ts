import { describe, expect, it } from "vitest";

import { activate } from "@/core/providers/activation";
import {
	describeProviders,
	loadCatalogPeer,
	PROVIDER_CATALOG,
	tronCatalogEntry,
} from "@/core/providers/catalog";
import {
	createConfiguredStablecoinAdapters,
	createStablecoinAdapterForCheck,
} from "@/core/providers/stablecoins";
import {
	checkTronRegistryRow,
	findTronNetworkById,
	TRON_NETWORKS,
	tronHexNetworkId,
	type TronRegistryNetwork,
} from "@/core/providers/stablecoins/registry";
import {
	TRON_ASSET_EVIDENCE,
	TRON_NETWORK_EVIDENCE,
} from "@/core/providers/stablecoins/registry-evidence";
import {
	tronChainReference,
	tronSimulatedAccount,
} from "@/core/providers/stablecoins/tron/address";
import type { NetworkReport } from "@/core/providers/types";

const MAINNET = "tron:728126428";
const NILE = "tron:3448148188";
const ADDRESS = tronSimulatedAccount(new TextEncoder().encode("merchant"));

const report = (
	env: Record<string, string>,
	pins: Readonly<Record<string, string>> = {},
) =>
	activate({
		catalog: PROVIDER_CATALOG,
		env: Object.freeze({ NODE_ENV: "test", ...env }),
		baseURL: null,
		storedMode: null,
		peers: {},
		pins,
	});

const tronNetwork = (
	env: Record<string, string>,
	id: string,
): NetworkReport | undefined =>
	report(env)
		.providers.find((provider) => provider.key === "tron")
		?.networks.find((network) => network.id === id);

const MAINNET_ENV = {
	SENLY_TRON_ADDRESS: ADDRESS,
	SENLY_TRON_API_KEY: "trongrid-key",
};

const row = (id: string): TronRegistryNetwork => {
	const found = TRON_NETWORKS.find((network) => network.id === id);
	if (found === undefined) throw new Error(`no registry row ${id}`);
	return found;
};

describe("Tron registry rows", () => {
	it("pins mainnet USDT TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t with 6 decimals and no USDC", () => {
		const mainnet = row(MAINNET);
		expect(mainnet).toMatchObject({
			family: "tron",
			slug: "tron",
			testnet: false,
			api_url: "https://api.trongrid.io",
			fee_asset: "TRX",
			expected_wait_seconds: { min: 57, max: 90 },
			explorer_tx_template: "https://tronscan.org/#/transaction/{tx}",
			request_budget: TRON_NETWORK_EVIDENCE[MAINNET].request_budget,
			high_value_from: 1_000_000_000n,
			stall_after_seconds: 120,
			window: { finalityBoundMs: 90_000 },
			faucets: [],
		});
		expect(mainnet.id.split(":")[0]).toBe("tron");
		expect(
			mainnet.assets.map(({ id, symbol, address, decimals, max_amount }) => ({
				id,
				symbol,
				address,
				decimals,
				max_amount,
			})),
		).toEqual([
			{
				id: `${MAINNET}/trc20:TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`,
				symbol: "USDT",
				address: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
				decimals: 6,
				max_amount: 10_000_000_000n,
			},
		]);
		expect(mainnet.tx_id_pattern.test("a".repeat(64))).toBe(true);
		expect(mainnet.tx_id_pattern.test("0x" + "a".repeat(64))).toBe(false);
	});

	it("pins Nile test USDT TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf and says it is not Tether's", () => {
		const nile = row(NILE);
		expect(nile).toMatchObject({
			family: "tron",
			slug: "tron_nile",
			testnet: true,
			api_url: "https://nile.trongrid.io",
			explorer_tx_template: "https://nile.tronscan.org/#/transaction/{tx}",
			high_value_from: 1_000_000_000n,
		});
		expect(nile.faucets.length).toBeGreaterThan(0);
		expect(
			nile.assets.map(({ address, decimals }) => [address, decimals]),
		).toEqual([["TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf", 6]]);
		expect(nile.assets[0]?.source).toMatch(/not issued by Tether/);
	});

	it("gives every Tron row and asset an evidence entry and a checked date", () => {
		for (const network of TRON_NETWORKS) {
			expect(checkTronRegistryRow(network)).toEqual([]);
			expect(network.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			for (const asset of network.assets) {
				expect(asset.source).toMatch(/\S/);
				expect(asset.checked).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			}
		}
		expect(Object.keys(TRON_ASSET_EVIDENCE)).toEqual([MAINNET, NILE]);
	});

	it("derives each Tron row id from its pinned genesis block id and fails a row without evidence", () => {
		for (const [id, pin] of Object.entries(TRON_NETWORK_EVIDENCE)) {
			expect(`tron:${tronChainReference(pin.genesisBlockId)}`).toBe(id);
			expect(row(id).id).toBe(id);
		}
		expect(checkTronRegistryRow({ ...row(NILE), id: "tron:1" })).toContain(
			"tron:1: no evidence entry",
		);
	});

	it("derives tron:0x2b6653dc from tron:728126428 and resolves that hex form to the tron row", () => {
		expect(tronHexNetworkId(MAINNET)).toBe("tron:0x2b6653dc");
		expect(findTronNetworkById("tron:0x2b6653dc")?.slug).toBe("tron");
		expect(findTronNetworkById("tron:0x2B6653DC")?.id).toBe(MAINNET);
		expect(findTronNetworkById(MAINNET)?.slug).toBe("tron");
		expect(
			findTronNetworkById(`tron:${tronHexNetworkId(NILE)?.slice(5)}`)?.slug,
		).toBe("tron_nile");
		expect(findTronNetworkById("tron:0xzz")).toBeUndefined();
	});
});

describe("tron catalogue entry", () => {
	it("leaves tron unset when no SENLY_TRON_* variable is set", () => {
		const provider = report({}).providers.find((entry) => entry.key === "tron");
		expect(provider?.status).not.toBe("active");
		expect(provider?.networks.map((network) => network.state)).toEqual([
			"unset",
			"unset",
		]);
	});

	it("activates tron with a complete set and no package installed", () => {
		const provider = report(MAINNET_ENV).providers.find(
			(entry) => entry.key === "tron",
		);
		expect(tronCatalogEntry.peers).toEqual([]);
		expect(provider?.status).toBe("active");
		expect(provider?.networks.find((n) => n.id === MAINNET)).toMatchObject({
			state: "active",
			reasons: [],
			assets: ["USDT"],
		});
	});

	it("blocks tron_nile on a live instance with test_network_on_live_instance", () => {
		const nile = tronNetwork(
			{
				...MAINNET_ENV,
				SENLY_TRON_NILE_ADDRESS: ADDRESS,
				SENLY_TRON_NILE_API_KEY: "nile-key",
			},
			NILE,
		);
		expect(nile?.state).not.toBe("active");
		expect(nile?.reasons).toEqual([{ kind: "test_network_on_live_instance" }]);
	});

	it("makes tron inactive with STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK for SENLY_TRON_ASSETS=USDC", () => {
		const mainnet = tronNetwork(
			{ ...MAINNET_ENV, SENLY_TRON_ASSETS: "USDC" },
			MAINNET,
		);
		expect(mainnet?.state).not.toBe("active");
		expect(mainnet?.reasons).toContainEqual(
			expect.objectContaining({
				kind: "invalid_variable",
				variable: "SENLY_TRON_ASSETS",
				code: "STABLECOIN_ASSET_NOT_ISSUED_ON_NETWORK",
			}),
		);
	});

	it.each([
		["", "ASSETS_EMPTY"],
		["USDT,", "ASSETS_ENTRY_EMPTY"],
		["USDT,USDT", "ASSETS_DUPLICATE"],
		["USDT,FOO", "ASSETS_UNKNOWN"],
	])("treats SENLY_TRON_ASSETS=%j as invalid_variable", (value, code) => {
		const mainnet = tronNetwork(
			{ ...MAINNET_ENV, SENLY_TRON_ASSETS: value },
			MAINNET,
		);
		expect(mainnet?.state).not.toBe("active");
		expect(mainnet?.reasons).toContainEqual(
			expect.objectContaining({
				kind: "invalid_variable",
				variable: "SENLY_TRON_ASSETS",
				code,
			}),
		);
	});

	it("builds the Nile twin through twin() with simulated accounts", async () => {
		expect(tronCatalogEntry.browserTransports).toEqual([]);
		const twin = await tronCatalogEntry.twin();
		expect(twin.id).toBe("TRON");
		expect(twin.describe().networks.map((network) => network.id)).toEqual([
			NILE,
		]);
	});

	it("describes every SENLY_TRON_* and SENLY_TRON_NILE_* variable with a summary", () => {
		const tron = describeProviders().find((entry) => entry.key === "tron");
		expect(tron?.variables.map(({ name, secret }) => [name, secret])).toEqual([
			["SENLY_TRON_ADDRESS", false],
			["SENLY_TRON_API_KEY", true],
			["SENLY_TRON_API_URL", true],
			["SENLY_TRON_VERIFY_URL", true],
			["SENLY_TRON_ASSETS", false],
			["SENLY_TRON_NILE_ADDRESS", false],
			["SENLY_TRON_NILE_API_KEY", true],
			["SENLY_TRON_NILE_API_URL", true],
			["SENLY_TRON_NILE_VERIFY_URL", true],
			["SENLY_TRON_NILE_ASSETS", false],
		]);
		for (const variable of tron?.variables ?? []) {
			expect(variable.summary).toMatch(/\S/);
		}
		expect(tron?.networks.map((network) => network.id)).toEqual([
			MAINNET,
			NILE,
		]);
	});
});

describe("tron runtime adapters", () => {
	const env = { NODE_ENV: "test", ...MAINNET_ENV };
	const loadPeer = (providerKey: string, peerName?: string) =>
		loadCatalogPeer(providerKey, undefined, peerName);
	const node =
		(genesisBlockId: string | null) =>
		async (_url: string | URL | Request, init?: RequestInit) => {
			if (genesisBlockId === null) throw new TypeError("fetch failed");
			const body = JSON.parse(String(init?.body));
			const number = Number(body.id_or_num ?? 1000);
			return Response.json({
				blockID: number === 0 ? genesisBlockId : "a".repeat(64),
				block_header: {
					raw_data: { number, timestamp: number === 0 ? 0 : Date.now() },
				},
			});
		};

	it("starts a live Tron adapter at startup without any package", async () => {
		const adapters = await createConfiguredStablecoinAdapters({
			env,
			report: report(MAINNET_ENV),
			loadPeer,
			includeTwins: false,
		});
		const live = adapters.live.find((item) => item.id === "TRON");
		expect(live?.describe().networks.map((n) => [n.id, n.accounts])).toEqual([
			[MAINNET, [ADDRESS]],
		]);
		expect(live?.describe().networks.map((n) => n.explorerTxTemplate)).toEqual([
			"https://tronscan.org/#/transaction/{tx}",
		]);
		expect(live?.describe().timing.checkTimeoutMs).toBe(16_000);
	});

	it.each([
		["a dead API", null],
		["the Nile genesis block", TRON_NETWORK_EVIDENCE[NILE].genesisBlockId],
	])(
		"reports a failing doctor row for an active Tron network with %s",
		async (_label, genesis) => {
			const adapter = await createStablecoinAdapterForCheck({
				adapterId: "TRON",
				env,
				report: report(MAINNET_ENV),
				loadPeer,
				fetchFn: node(genesis),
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

	it("does not report a chain mismatch against the mainnet genesis block", async () => {
		const adapter = await createStablecoinAdapterForCheck({
			adapterId: "TRON",
			env,
			report: report(MAINNET_ENV),
			loadPeer,
			fetchFn: node(TRON_NETWORK_EVIDENCE[MAINNET].genesisBlockId),
		});
		const result = await adapter!.check(
			{ network: MAINNET },
			AbortSignal.timeout(10_000),
		);
		expect(result.code).not.toBe("STABLECOIN_CHAIN_MISMATCH");
		expect(result.results).not.toContainEqual(
			expect.objectContaining({ code: "STABLECOIN_CHAIN_MISMATCH" }),
		);
	});

	it("keeps a watch-only adapter on the pinned address when the configured address changed", async () => {
		const pinned = tronSimulatedAccount(new TextEncoder().encode("pinned"));
		const pins = { [`TRON:${MAINNET}`]: pinned };
		const adapters = await createConfiguredStablecoinAdapters({
			env,
			report: report(MAINNET_ENV, pins),
			pins,
			loadPeer,
			includeTwins: false,
		});
		const watcher = adapters.watchOnly.find((item) => item.id === "TRON");
		expect(watcher?.describe().networks.map((n) => [n.id, n.accounts])).toEqual(
			[[MAINNET, [pinned]]],
		);
		expect(adapters.live.some((item) => item.id === "TRON")).toBe(false);
	});

	it("registers the Tron twin under test clocks and its wording when Tron is inactive", async () => {
		const adapters = await createConfiguredStablecoinAdapters({
			env: { NODE_ENV: "test" },
			report: report({}),
			loadPeer,
			includeTwins: true,
		});
		expect(adapters.twins.map((item) => item.id)).toContain("TRON");
		expect(adapters.wording.map((item) => item.id)).toContain("TRON");
		expect(adapters.live.some((item) => item.id === "TRON")).toBe(false);
	});
});
