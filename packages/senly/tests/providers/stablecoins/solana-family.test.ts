import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ProviderUnavailableError } from "@senly/errors";
import {
	amountMatchKey,
	canonicalSolanaAddress,
	createSolanaAdapter,
	createSolanaFamily,
	referenceMatchKey,
	SOLANA_CATALOG_PEERS,
	solanaReference,
} from "@senly/provider/stablecoins";
import * as token from "@solana-program/token";
import { describe, expect, it, vi } from "vitest";

import type { PrepareInput } from "@/core/payments/contract";
import { loadProviders } from "@/core/providers/load";
import type { CatalogEntry } from "@/core/providers/types";
import { solanaTestNetwork } from "@/test-support/solana/conformance";

const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const MERCHANT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const { network, asset } = solanaTestNetwork(GENESIS, MINT);
const PRO_PLAN_USD_ASSET_AMOUNT = 10_350_000n;

const adapterWith = (
	fetchFn: (
		input: string | URL | Request,
		init?: RequestInit,
	) => Promise<Response>,
	rpcUrls: readonly string[] = ["https://rpc.example.test/key"],
) =>
	createSolanaAdapter({
		libs: { token },
		label: "Acme Pro",
		networks: [
			{ network, receivingAccount: MERCHANT, rpcUrls, assets: [asset] },
		],
		fetchFn,
		sourcePoolOptions: {
			baseBackoffMs: 60_000,
			maxBackoffMs: 60_000,
			retryDelayMs: 1,
		},
	});

const prepareInput = (entropy: Uint8Array): PrepareInput => ({
	reference: "pi_pro_plan",
	payer: null,
	network: network.id,
	assetId: asset.id,
	expectedAmount: PRO_PLAN_USD_ASSET_AMOUNT,
	offset: 0n,
	entropy,
});

describe("Solana chain family", () => {
	it("returns identical prepare results for the same input and entropy, with reference and amount keys and a Solana Pay URL", () => {
		const adapter = adapterWith(async () => new Response("{}"));
		const entropy = new Uint8Array(16).fill(7);
		const first = adapter.collect!.prepare(prepareInput(entropy));
		const second = adapter.collect!.prepare(prepareInput(entropy));
		expect(second).toEqual(first);
		const reference = solanaReference(entropy);
		expect(canonicalSolanaAddress(reference)).toBe(reference);
		expect(first).toMatchObject({
			type: "prepared",
			amount: PRO_PLAN_USD_ASSET_AMOUNT,
			account: MERCHANT,
			matchKeys: [
				referenceMatchKey({
					recipient: MERCHANT,
					assetId: asset.id,
					reference,
				}),
				amountMatchKey({
					recipient: MERCHANT,
					assetId: asset.id,
					amount: PRO_PLAN_USD_ASSET_AMOUNT,
				}),
			],
			nextAction: {
				type: "send_transfer",
				reference,
				paymentUri: `solana:${MERCHANT}?amount=10.35&spl-token=${MINT}&reference=${reference}&label=Acme%20Pro`,
			},
		});
		const other = adapter.collect!.prepare(
			prepareInput(new Uint8Array(16).fill(8)),
		);
		expect(other).not.toEqual(first);
	});

	it("keeps base58 addresses unchanged and rejects other forms", () => {
		expect(canonicalSolanaAddress(MERCHANT)).toBe(MERCHANT);
		expect(canonicalSolanaAddress(` ${MERCHANT} `)).toBe(MERCHANT);
		for (const invalid of [
			"0OIl",
			`${MERCHANT}1`,
			"0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
			"alice.sol",
		]) {
			expect(canonicalSolanaAddress(invalid)).toBeNull();
		}
	});

	it("exposes no verifyOwnership on the family or the adapter", () => {
		const family = createSolanaFamily({ libs: { token }, networks: [] });
		const adapter = adapterWith(async () => new Response("{}"));
		expect("verifyOwnership" in family).toBe(false);
		expect("verifyOwnership" in adapter).toBe(false);
		expect("verifyOwnership" in adapter.collect!).toBe(false);
	});

	it("counts a 403 as a source failure retried once on the only source, while a 429 backs the source off without a retry", async () => {
		let status = 403;
		let requests = 0;
		const adapter = adapterWith(async () => {
			requests += 1;
			return new Response("denied", {
				status,
				headers: status === 429 ? { "retry-after": "60" } : {},
			});
		});
		const head = () =>
			adapter.observe!.head(
				network.id,
				new Date(),
				new AbortController().signal,
			);

		const forbidden = await head().catch((error: Error) => error);
		if (!(forbidden instanceof ProviderUnavailableError)) {
			throw new Error("a 403 must surface as ProviderUnavailableError");
		}
		expect(forbidden.retryAfterMs).toBeNull();
		expect(requests).toBe(2);
		await head().catch(() => null);
		expect(requests).toBe(4);

		status = 429;
		const limited = await head().catch((error: Error) => error);
		if (!(limited instanceof ProviderUnavailableError)) {
			throw new Error("a 429 must surface as ProviderUnavailableError");
		}
		expect(limited.retryAfterMs).toBeGreaterThan(0);
		expect(requests).toBe(5);
		await head().catch(() => null);
		expect(requests).toBe(5);
	});

	it("gives inconclusive, not STABLECOIN_CHAIN_MISMATCH, when a source times out during check", async () => {
		const adapter = adapterWith(
			async (_input, init) => {
				const { promise, reject } = Promise.withResolvers<Response>();
				init?.signal?.addEventListener(
					"abort",
					() => reject(init.signal?.reason),
					{
						once: true,
					},
				);
				return promise;
			},
			["https://rpc-a.example.test", "https://rpc-b.example.test"],
		);
		const result = await adapter.check!(
			{ network: network.id },
			AbortSignal.timeout(50),
		);
		expect(result.outcome).toBe("inconclusive");
		expect(result.code).not.toBe("STABLECOIN_CHAIN_MISMATCH");
		expect(
			result.results.some((item) => item.code === "STABLECOIN_CHAIN_MISMATCH"),
		).toBe(false);
	});
});

describe("Solana peers", () => {
	const solanaEntry = (load: () => Promise<object>): CatalogEntry => ({
		key: "solana",
		name: "Solana",
		adapterId: "SOLANA",
		browserTransports: [],
		variables: [
			{ name: "SENLY_SOLANA_TEST_ADDRESS", secret: false },
			{ name: "SENLY_SOLANA_TEST_RPC_URLS", secret: true },
		],
		peers: SOLANA_CATALOG_PEERS.map((peer) => ({ ...peer, load })),
		networks: [
			{
				id: network.id,
				slug: network.slug,
				name: network.name,
				flow: "PAYER_TRANSFER",
				assets: [{ symbol: "USDC", unit: "USD" }],
				assetSelection: false,
				receivingAccountVariable: "SENLY_SOLANA_TEST_ADDRESS",
				canonicalAccount: canonicalSolanaAddress,
				mode: () => "test",
				required: {
					name: "collect",
					port: "collect",
					warnWhenUnset: false,
					requirements: [
						{
							type: "all",
							variables: [
								"SENLY_SOLANA_TEST_ADDRESS",
								"SENLY_SOLANA_TEST_RPC_URLS",
							],
						},
					],
				},
				optional: [],
				validate: () => [],
			},
		],
	});

	it("declares @solana/kit ^8.6.0 and @solana-program/token ^0.18.0 as lazily loaded peers", () => {
		expect(
			SOLANA_CATALOG_PEERS.map(({ name, range }) => ({ name, range })),
		).toEqual([
			{ name: "@solana/kit", range: "^8.6.0" },
			{ name: "@solana-program/token", range: "^0.18.0" },
		]);
	});

	it("loads no Solana peer when no SENLY_SOLANA_* variable is set", async () => {
		const load = vi.fn(async () => ({}));
		const report = await loadProviders({
			catalog: [solanaEntry(load)],
			env: { NODE_ENV: "test" },
			baseURL: null,
			storedMode: null,
		});
		expect(load).not.toHaveBeenCalled();
		expect(report.providers[0]?.status).not.toBe("active");
	});

	it("starts with Solana inactive as missing_package and npm, pnpm, yarn and bun install lines when @solana/kit is absent", async () => {
		const report = await loadProviders({
			catalog: [
				solanaEntry(async () => {
					throw Object.assign(new Error("Cannot find package '@solana/kit'"), {
						code: "ERR_MODULE_NOT_FOUND",
					});
				}),
			],
			env: {
				NODE_ENV: "test",
				SENLY_SOLANA_TEST_ADDRESS: MERCHANT,
				SENLY_SOLANA_TEST_RPC_URLS: "https://rpc.example.test",
			},
			baseURL: null,
			storedMode: null,
		});
		expect(report.providers[0]?.networks[0]).toMatchObject({
			state: "peer_missing",
			reasons: [
				{
					type: "missing_package",
					package: "@solana/kit",
					install: {
						npm: "npm install @solana/kit",
						pnpm: "pnpm add @solana/kit",
						yarn: "yarn add @solana/kit",
						bun: "bun add @solana/kit",
					},
				},
			],
		});
	});

	it("derives repeatable Solana twin buyers and finds their payments without the Solana peers installed", async () => {
		const dir = await mkdtemp(join(tmpdir(), "senly-no-solana-"));
		try {
			const build = await Bun.build({
				entrypoints: [
					resolve(
						import.meta.dirname,
						"../../../../provider/src/stablecoins/solana/twin.ts",
					),
				],
				target: "bun",
				outdir: dir,
				external: ["@solana/kit", "@solana-program/token"],
			});
			expect(build.success, build.logs.join("\n")).toBe(true);
			const script = `
				import { createSolanaTwin } from "./twin.js";
				const kit = await import("@solana/kit").then(() => "installed", () => "missing");
				const token = await import("@solana-program/token").then(() => "installed", () => "missing");
				const network = "${network.id}";
				const account = (seed) => createSolanaTwin({ seed }).describe().networks
					.find((row) => row.id === network).accounts[0];
				const now = new Date("2031-03-01T09:00:00Z");
				const transaction = "1".repeat(64);
				const twin = createSolanaTwin({
					seed: "merchant",
					transfers: [{
						network, assetId: "${asset.id}", txId: transaction, eventIndex: 0,
						from: account("twin-buyer-1"), to: account("merchant"),
						amount: 10_350_000n, blockRef: 2n, blockTime: now, status: "final",
					}],
				});
				const result = await twin.collect.lookup({
					network, transaction, purpose: "settle", prior: null, events: [], now,
				}, new AbortController().signal);
				console.log(JSON.stringify({
					kit, token, buyer: result.transfers[0].from, other: account("twin-buyer-2"),
				}));
			`;
			const run = () =>
				spawnSync(process.execPath, ["--no-install", "-e", script], {
					cwd: dir,
					encoding: "utf8",
				});
			const first = run();
			const second = run();
			expect(first.status, first.stderr).toBe(0);
			expect(second.status, second.stderr).toBe(0);
			expect(JSON.parse(first.stdout)).toEqual({
				kit: "missing",
				token: "missing",
				buyer: "GfA7nnNW5NNnPZh3avh39iF8i6MdL4rCzee7yXNzA243",
				other: "4WyvfKQ3uEYcUevRJo9Q57C8u9jqD5Teo9htFfqtKjSb",
			});
			expect(second.stdout).toBe(first.stdout);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	}, 60_000);
});
