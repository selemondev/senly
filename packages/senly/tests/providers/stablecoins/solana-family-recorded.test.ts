import { readFileSync } from "node:fs";
import { join } from "node:path";

import * as token from "@solana-program/token";
import { describe, expect, it } from "vitest";
import * as z from "zod";

import {
	createSolanaAdapter,
	createSolanaFamily,
	type StablecoinRegistryAsset,
} from "@/core/providers/stablecoins";
import { solanaTestNetwork } from "@/test-support/solana/conformance";
import {
	type RecordedCall,
	recordedCallSchema,
	replayFetch,
} from "@/test-support/solana/recorded-rpc";

const fixtureSchema = z.object({
	genesisHash: z.string(),
	mint: z.string(),
	secondMint: z.string(),
	merchant: z.string(),
	merchantTokenAccount: z.string(),
	sender: z.string(),
	reference: z.string(),
	after: z.string(),
	upTo: z.string(),
	refTx: z.string(),
	plainTx: z.string(),
	twoMintTx: z.string(),
	failedTx: z.string(),
	pendingTx: z.string(),
	checkNow: z.iso.datetime(),
	calls: z.object({
		scanFull: z.array(recordedCallSchema),
		scanCapped: z.array(recordedCallSchema),
		lookupFinal: z.array(recordedCallSchema),
		lookupPending: z.array(recordedCallSchema),
		twoMintLookup: z.array(recordedCallSchema),
		checkTokenAccount: z.array(recordedCallSchema),
	}),
});

const fixture = fixtureSchema.parse(
	JSON.parse(
		readFileSync(
			join(
				import.meta.dirname,
				"../../support/solana/fixtures/recorded-rpc.json",
			),
			"utf8",
		),
	),
);

const { network, asset } = solanaTestNetwork(fixture.genesisHash, fixture.mint);
const secondAsset: StablecoinRegistryAsset = {
	...asset,
	id: `${network.id}/token:${fixture.secondMint}`,
	symbol: "USDT",
	address: fixture.secondMint,
	canonicalAddress: fixture.secondMint,
};
const signal = new AbortController().signal;

const replayFamily = (
	calls: readonly RecordedCall[],
	options: {
		readonly maxScanTransactions?: number;
		readonly receivingAccount?: string;
	} = {},
) => {
	const replay = replayFetch(calls);
	const family = createSolanaFamily({
		libs: { token },
		fetchFn: replay.fetchFn,
		signaturePageLimit: 2,
		maxScanTransactions: options.maxScanTransactions,
		now: () => new Date(fixture.checkNow),
		networks: [
			{
				id: network.id,
				genesisHash: fixture.genesisHash,
				rpcUrls: ["http://recorded.invalid"],
				receivingAccount: options.receivingAccount ?? fixture.merchant,
				assets: [
					{ id: asset.id, mint: fixture.mint, decimals: 6 },
					{ id: secondAsset.id, mint: fixture.secondMint, decimals: 6 },
				],
			},
		],
	});
	return { family, unmatched: replay.unmatched };
};

const scanInput = {
	network: network.id,
	asset: asset.id,
	recipient: fixture.merchant,
	after: fixture.after,
	upTo: fixture.upTo,
	source: 0,
};

describe("Solana family on recorded solana-test-validator responses", () => {
	it("pages finalized signatures, skips the failed transaction and reads each credit with its reference", async () => {
		const { family, unmatched } = replayFamily(fixture.calls.scanFull);
		const result = await family.scan(scanInput, signal);
		expect(unmatched).toEqual([]);
		expect(
			fixture.calls.scanFull.filter(
				(call) => call.method === "getSignaturesForAddress",
			).length,
		).toBeGreaterThan(1);
		expect(
			result.transfers.map(({ txId, amount, to, references }) => ({
				txId,
				amount,
				to,
				references,
			})),
		).toEqual([
			{
				txId: fixture.refTx,
				amount: 10_300_000n,
				to: fixture.merchant,
				references: [fixture.reference],
			},
			{
				txId: fixture.plainTx,
				amount: 1_000_000n,
				to: fixture.merchant,
				references: [],
			},
			{
				txId: fixture.twoMintTx,
				amount: 2_000_000n,
				to: fixture.merchant,
				references: [],
			},
		]);
		for (const transfer of result.transfers) {
			expect(transfer.from).toBe(fixture.sender);
			expect(transfer.eventIndex).toBeGreaterThan(0);
		}
		expect(result.nextHeight).toBe(BigInt(fixture.upTo));
		expect(result.upToBlockId).not.toBeNull();
	});

	it("stops a capped scan at a slot boundary and resumes from it", async () => {
		const { family, unmatched } = replayFamily(fixture.calls.scanCapped, {
			maxScanTransactions: 2,
		});
		const result = await family.scan(scanInput, signal);
		expect(unmatched).toEqual([]);
		expect(result.transfers.map((transfer) => transfer.txId)).toEqual([
			fixture.refTx,
			fixture.plainTx,
		]);
		expect(result.nextHeight).toBe(result.transfers[1]!.blockRef);
		expect(result.next).toBe(result.transfers[1]!.blockRef.toString());
	});

	it("returns final for a finalized transaction and pending with its transfer otherwise", async () => {
		const final = replayFamily(fixture.calls.lookupFinal);
		const finalResult = await final.family.lookup(
			{ network: network.id, txId: fixture.refTx, source: 0 },
			signal,
		);
		expect(final.unmatched).toEqual([]);
		expect(finalResult).toMatchObject({
			status: "final",
			transfers: [
				{
					amount: 10_300_000n,
					assetId: asset.id,
					references: [fixture.reference],
				},
			],
		});

		const pending = replayFamily(fixture.calls.lookupPending);
		const pendingResult = await pending.family.lookup(
			{ network: network.id, txId: fixture.pendingTx, source: 0 },
			signal,
		);
		expect(pending.unmatched).toEqual([]);
		expect(pendingResult).toMatchObject({
			status: "pending",
			transfers: [{ amount: 4_000_000n, to: fixture.merchant }],
		});
	});

	it("gives two facts with different receipt keys when one transaction credits USDC and USDT", async () => {
		const replay = replayFetch(fixture.calls.twoMintLookup);
		const adapter = createSolanaAdapter({
			libs: { token },
			fetchFn: replay.fetchFn,
			networks: [
				{
					network,
					receivingAccount: fixture.merchant,
					rpcUrls: ["http://recorded.invalid"],
					assets: [asset, secondAsset],
				},
			],
		});
		const result = await adapter.collect!.lookup!(
			{
				network: network.id,
				transaction: fixture.twoMintTx,
				purpose: "settle",
				prior: null,
				events: [],
				now: new Date(fixture.checkNow),
			},
			signal,
		);
		expect(replay.unmatched).toEqual([]);
		expect(result.status).toBe("final");
		if (result.status !== "final") return;
		expect(
			result.transfers
				.map(({ assetId, amount }) => ({ assetId, amount }))
				.sort((left, right) => Number(left.amount - right.amount)),
		).toEqual([
			{ assetId: asset.id, amount: 2_000_000n },
			{ assetId: secondAsset.id, amount: 3_000_000n },
		]);
		const receipts = result.transfers.map((transfer) => transfer.receipt);
		expect(new Set(receipts).size).toBe(2);
		for (const receipt of receipts) {
			expect(receipt.startsWith(`${fixture.twoMintTx}:`)).toBe(true);
		}
	});

	it("fails the health check with STABLECOIN_RECEIVING_ACCOUNT_NOT_READY when the address is a token account", async () => {
		const { family, unmatched } = replayFamily(
			fixture.calls.checkTokenAccount,
			{
				receivingAccount: fixture.merchantTokenAccount,
			},
		);
		const results = await family.check(
			{ network: network.id, source: 0 },
			signal,
		);
		expect(unmatched).toEqual([]);
		expect(results).toContainEqual({
			id: "source_0_receiving_account",
			status: "fail",
			code: "STABLECOIN_RECEIVING_ACCOUNT_NOT_READY",
		});
		expect(
			results
				.filter((result) => result.id !== "source_0_receiving_account")
				.every((result) => result.status === "pass"),
		).toBe(true);
	});

	it("keeps a valid signature unchanged in canonicalTransaction and rejects wrong lengths and characters", () => {
		const { family } = replayFamily([]);
		const canonical = (value: string) =>
			family.canonicalTransaction(network.id, value);
		expect(canonical(fixture.refTx)).toBe(fixture.refTx);
		expect(canonical(`  ${fixture.refTx}\n`)).toBe(fixture.refTx);
		expect(canonical(fixture.refTx.slice(0, -8))).toBeNull();
		expect(
			canonical(`${fixture.refTx}${fixture.refTx.slice(0, 8)}`),
		).toBeNull();
		expect(canonical(`0${fixture.refTx.slice(1)}`)).toBeNull();
		expect(canonical(fixture.merchant)).toBeNull();
		expect(canonical("")).toBeNull();
		const lower = fixture.refTx.toLowerCase();
		expect([null, lower]).toContain(canonical(lower));
		expect(canonical(fixture.refTx)).not.toBe(lower);
	});
});
