import {
	createSolanaAdapter,
	createSolanaFamily,
	SOLANA_LOCAL_MINT_AUTHORITY,
	SOLANA_LOCAL_MINT_AUTHORITY_SECRET,
	SOLANA_LOCAL_NETWORK_ID,
	SOLANA_LOCAL_USDC_MINT,
	SOLANA_NETWORKS,
	solanaMintAccountFile,
	solanaSimulatedAccount,
} from "@senly/provider/stablecoins";
import { STABLECOIN_CATALOG } from "@senly/provider/stablecoins/catalog";
import * as token from "@solana-program/token";
import { getMintEncoder } from "@solana-program/token";
import {
	address,
	createKeyPairSignerFromPrivateKeyBytes,
	some,
} from "@solana/kit";
import { describe, expect, it } from "vitest";

import { activate } from "@/core/providers/activation";
import type { EnvSnapshot } from "@/core/providers/types";

type RpcResult =
	| string
	| number
	| null
	| readonly RpcResult[]
	| { readonly [key: string]: RpcResult };

const RECEIVING = solanaSimulatedAccount(new TextEncoder().encode("merchant"));
const LOCAL_ENV = {
	SENLY_SOLANA_LOCAL_ADDRESS: RECEIVING,
	SENLY_SOLANA_LOCAL_RPC_URLS: "http://127.0.0.1:8899",
};

const localRow = () => {
	const row = SOLANA_NETWORKS.find(
		(network) => network.id === SOLANA_LOCAL_NETWORK_ID,
	);
	if (row === undefined) throw new Error("solana_local missing");
	return row;
};

const localNetworkReport = (
	env: Record<string, string>,
	storedMode: "live" | null,
) =>
	activate({
		catalog: STABLECOIN_CATALOG,
		// SAFETY: test env fixtures contain only catalogue string variables.
		env: { NODE_ENV: "test", ...env } as EnvSnapshot,
		baseURL: null,
		storedMode,
		peers: { solana: { kind: "loaded" }, evm: { kind: "loaded" } },
		pins: {},
	})
		.providers.find((provider) => provider.key === "solana")
		?.networks.find((network) => network.id === SOLANA_LOCAL_NETWORK_ID);

describe("solana_local registry row", () => {
	it("is Local Solana, a local testnet with 6-decimal test USDC pinned to senly dev, no explorer and no pinned genesis", () => {
		const row = localRow();
		expect(row).toMatchObject({
			id: "solana:localnet",
			slug: "solana_local",
			name: "Local Solana",
			testnet: true,
			local: true,
			explorer_name: null,
			genesisHash: null,
			public_rpc_hosts: [],
		});
		expect(row.assets).toHaveLength(1);
		expect(row.assets[0]).toMatchObject({
			symbol: "USDC",
			address: SOLANA_LOCAL_USDC_MINT,
			decimals: 6,
			source: "senly dev",
		});
	});

	it("publishes the development mint authority whose secret signs as the pinned authority", async () => {
		const signer = await createKeyPairSignerFromPrivateKeyBytes(
			Uint8Array.from(Buffer.from(SOLANA_LOCAL_MINT_AUTHORITY_SECRET, "hex")),
		);
		expect(signer.address).toBe(SOLANA_LOCAL_MINT_AUTHORITY);
	});

	it("writes the mint account file as an initialized 6-decimal SPL mint owned by the token program", () => {
		const file = solanaMintAccountFile();
		const expected = getMintEncoder().encode({
			mintAuthority: some(address(SOLANA_LOCAL_MINT_AUTHORITY)),
			supply: 0n,
			decimals: 6,
			isInitialized: true,
			freezeAuthority: some(address(SOLANA_LOCAL_MINT_AUTHORITY)),
		});
		expect(file.pubkey).toBe(SOLANA_LOCAL_USDC_MINT);
		expect(file.account.owner).toBe(token.TOKEN_PROGRAM_ADDRESS);
		expect(file.account.space).toBe(expected.length);
		expect(Buffer.from(file.account.data[0], "base64")).toEqual(
			Buffer.from(expected),
		);
	});

	it("activates with SENLY_SOLANA_LOCAL_* on a test instance and stays inactive on a live instance", () => {
		expect(localNetworkReport(LOCAL_ENV, null)).toMatchObject({
			slug: "solana_local",
			mode: "test",
			state: "active",
			assets: ["USDC"],
		});
		expect(localNetworkReport(LOCAL_ENV, "live")).toMatchObject({
			state: "mode_blocked",
			reasons: [{ kind: "instance_mode_changed", stored: "live" }],
		});
		expect(
			localNetworkReport(
				{
					...LOCAL_ENV,
					SENLY_SOLANA_ADDRESS: RECEIVING,
					SENLY_SOLANA_RPC_URLS: "https://rpc.example.com",
				},
				null,
			),
		).toMatchObject({
			state: "mode_blocked",
			reasons: [{ kind: "test_network_on_live_instance" }],
		});
	});
});

describe("check on solana_local", () => {
	it("replaces the genesis check with the pinned mint check and stays healthy after long idle", async () => {
		const row = localRow();
		const methods: string[] = [];
		const nowSeconds = 1_800_000_000;
		const family = createSolanaFamily({
			libs: { token },
			now: () => new Date((nowSeconds + 3_600) * 1000),
			fetchFn: async (_url, init) => {
				// SAFETY: the Solana family posts JSON-RPC `{ id, method, params }` bodies.
				const request = JSON.parse(String(init?.body)) as {
					id: number;
					method: string;
					params: readonly (string | object)[];
				};
				methods.push(request.method);
				const reply = (result: RpcResult) =>
					Response.json({ jsonrpc: "2.0", id: request.id, result });
				switch (request.method) {
					case "getSlot":
						return reply(40);
					case "getBlock":
						return reply({
							blockhash: SOLANA_LOCAL_USDC_MINT,
							blockTime: nowSeconds,
						});
					case "getBlockTime":
						return reply(nowSeconds);
					case "getFirstAvailableBlock":
						return reply(0);
					case "getAccountInfo":
						return reply({
							context: { slot: 40 },
							value:
								request.params[0] === SOLANA_LOCAL_USDC_MINT
									? {
											owner: token.TOKEN_PROGRAM_ADDRESS,
											data: {
												program: "spl-token",
												parsed: {
													type: "mint",
													info: { decimals: 6 },
												},
											},
										}
									: null,
						});
					default:
						return reply(null);
				}
			},
			networks: [
				{
					id: row.id,
					genesisHash: row.genesisHash,
					rpcUrls: ["http://127.0.0.1:8899"],
					stallAfterSeconds: row.stall_after_seconds,
					local: true,
					assets: row.assets.map((asset) => ({
						id: asset.id,
						mint: asset.canonicalAddress,
						decimals: asset.decimals,
					})),
				},
			],
		});
		const results = await family.check(
			{ network: row.id, source: 0 },
			new AbortController().signal,
		);
		expect(methods).not.toContain("getGenesisHash");
		expect(
			results.find((result) => result.id.includes("genesis")),
		).toBeUndefined();
		expect(
			results.find(
				(result) => result.id === `source_0_decimals_${row.assets[0]!.id}`,
			),
		).toMatchObject({ status: "pass", code: null });
		expect(
			results.find((result) => result.id === "source_0_latest_head"),
		).toMatchObject({ status: "pass", code: null });
	});

	it("returns inconclusive, not failed, when the validator does not answer", async () => {
		const row = localRow();
		const adapter = createSolanaAdapter({
			libs: { token },
			networks: [
				{
					network: row,
					receivingAccount: RECEIVING,
					rpcUrls: ["http://127.0.0.1:1"],
					assets: row.assets,
				},
			],
		});
		const check = await adapter.check!(
			{ network: row.id },
			new AbortController().signal,
		);
		expect(check.outcome).toBe("inconclusive");
	});
});
