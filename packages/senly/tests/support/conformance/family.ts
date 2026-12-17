import { inspect } from "node:util";

import { ProviderUnavailableError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import type { ChainFamily } from "@/core/payments/contract";
import {
	checkRefundTransfer,
	type RefundTransferExpectation,
} from "@/core/payments/refund-transfer-check";

import type { ConformanceCase } from "./adapter";

export type FamilyFault =
	| "none"
	| "unreachable"
	| "hang"
	| "server_error"
	| "rate_limited"
	| "unreadable";

export const FAMILY_FAULTS: readonly FamilyFault[] = [
	"none",
	"unreachable",
	"server_error",
	"rate_limited",
	"unreadable",
];

export interface FamilyConformanceProvider {
	fault(fault: FamilyFault): void;
	requests(): number;
}

export interface FamilyConformanceSamples {
	readonly network: string;
	readonly asset: string;
	readonly recipient: string;
	readonly validAddress: string;
	readonly invalidAddresses: readonly string[];
	readonly finalScan: {
		readonly after: string;
		readonly upTo: string;
		readonly expectedTxId: string;
		readonly expectedAmount: bigint;
	};
	readonly finalTxId: string;
	readonly pendingTxId?: string;
	readonly revertedTxId?: string;
	readonly missingTxId: string;
	readonly recordedRefund?: {
		readonly txId: string;
		readonly sender: string;
		readonly destination: string;
		readonly amount: number;
		readonly asset: RefundTransferExpectation["asset"];
		readonly sentAfter: Date;
	};
}

export interface FamilyConformanceHarness {
	readonly name: string;
	readonly optionValues: readonly string[];
	readonly samples: FamilyConformanceSamples;
	create(): {
		readonly family: ChainFamily;
		readonly provider: FamilyConformanceProvider;
	};
}

const leakedValues = (
	optionValues: readonly string[],
	outputs: readonly unknown[],
): string[] => {
	const text = inspect(outputs, {
		depth: null,
		maxArrayLength: null,
		maxStringLength: null,
		breakLength: Number.POSITIVE_INFINITY,
	});
	return optionValues.filter((value) => text.includes(value));
};

const assertOnlyUnavailableThrown = async <T>(
	run: () => Promise<T>,
	outputs: unknown[],
): Promise<void> => {
	let threw = false;
	try {
		outputs.push(await run());
	} catch (error) {
		threw = true;
		outputs.push(error);
		expect(error).toBeInstanceOf(ProviderUnavailableError);
	}
	expect(threw).toBe(true);
};

export const familyConformanceCases = (
	harness: FamilyConformanceHarness,
): ConformanceCase[] => {
	const runWith =
		(
			body: (ctx: {
				family: ChainFamily;
				provider: FamilyConformanceProvider;
				outputs: unknown[];
			}) => Promise<void>,
		) =>
		async (): Promise<void> => {
			const { family, provider } = harness.create();
			const outputs: unknown[] = [];
			try {
				await body({ family, provider, outputs });
				expect(leakedValues(harness.optionValues, outputs)).toEqual([]);
			} finally {
				provider.fault("none");
			}
		};

	return [
		{
			name: "networks() declares configured networks with positive source counts",
			run: runWith(async ({ family, outputs }) => {
				const networks = family.networks();
				outputs.push(networks);
				expect(networks.length).toBeGreaterThan(0);
				for (const network of networks) {
					expect(network.id.length).toBeGreaterThan(0);
					expect(network.sources).toBeGreaterThanOrEqual(1);
				}
			}),
		},
		{
			name: "canonicalAddress normalizes valid addresses idempotently and rejects names and invalid input",
			run: runWith(async ({ family, provider, outputs }) => {
				const { network, validAddress, invalidAddresses } = harness.samples;
				const before = provider.requests();
				const canonical = family.canonicalAddress(network, validAddress);
				outputs.push(canonical);
				expect(canonical).not.toBeNull();
				if (canonical !== null) {
					expect(family.canonicalAddress(network, canonical)).toBe(canonical);
				}
				for (const invalid of [
					"",
					"   ",
					"vitalik.eth",
					"alice.sol",
					...invalidAddresses,
				]) {
					expect(family.canonicalAddress(network, invalid)).toBeNull();
				}
				expect(provider.requests()).toBe(before);
			}),
		},
		{
			name: "simulatedAccount returns deterministic canonical addresses without network I/O",
			run: runWith(async ({ family, provider, outputs }) => {
				const { network } = harness.samples;
				const before = provider.requests();
				const seedA = new TextEncoder().encode("conformance-seed-a");
				const seedB = new TextEncoder().encode("conformance-seed-b");
				const firstA = family.simulatedAccount(seedA);
				const secondA = family.simulatedAccount(seedA);
				const firstB = family.simulatedAccount(seedB);
				outputs.push(firstA, secondA, firstB);

				expect(firstA).toBe(secondA);
				expect(firstA).not.toBe(firstB);
				expect(family.canonicalAddress(network, firstA)).toBe(firstA);
				expect(family.canonicalAddress(network, firstB)).toBe(firstB);
				expect(provider.requests()).toBe(before);
			}),
		},
		{
			name: "describePayment is pure, deterministic, and returns send_transfer instructions",
			run: runWith(async ({ family, provider, outputs }) => {
				const { network, asset, recipient } = harness.samples;
				const before = provider.requests();
				const input = {
					network,
					asset,
					recipient,
					amount: 2_500_000n,
				};
				const first = family.describePayment(input);
				const second = family.describePayment(input);
				outputs.push(first, second);

				expect(second).toEqual(first);
				expect(first.type).toBe("send_transfer");
				expect(first.network).toBe(network);
				expect(first.assetId).toBe(asset);
				expect(first.recipient).toBe(recipient);
				expect(first.amount).toBe(2_500_000n);
				expect(provider.requests()).toBe(before);
			}),
		},
		{
			name: "finalHead returns finalized position, height, blockId and blockTime",
			run: runWith(async ({ family, outputs }) => {
				const controller = new AbortController();
				const head = await family.finalHead(
					{ network: harness.samples.network, source: 0 },
					controller.signal,
				);
				outputs.push(head);
				expect(head.position.length).toBeGreaterThan(0);
				expect(head.height).toBeGreaterThanOrEqual(0n);
				expect(head.blockId.length).toBeGreaterThan(0);
				expect(head.blockTime instanceof Date).toBe(true);
			}),
		},
		{
			name: "scan finds finalized transfers and makes zero RPC calls on empty or inverted windows",
			run: runWith(async ({ family, provider, outputs }) => {
				const { network, asset, recipient, finalScan } = harness.samples;
				const controller = new AbortController();
				const scanned = await family.scan(
					{
						network,
						asset,
						recipient,
						after: finalScan.after,
						upTo: finalScan.upTo,
						source: 0,
					},
					controller.signal,
				);
				outputs.push(scanned);
				expect(scanned.upToBlockId).not.toBeNull();
				expect(scanned.nextHeight).toBeGreaterThanOrEqual(
					BigInt(finalScan.after),
				);
				const match = scanned.transfers.find(
					(transfer) => transfer.txId === finalScan.expectedTxId,
				);
				expect(match).toBeDefined();
				if (match !== undefined) {
					expect(match.network).toBe(network);
					expect(match.assetId).toBe(asset);
					expect(match.to).toBe(recipient);
					expect(match.amount).toBe(finalScan.expectedAmount);
					expect(match.blockId.length).toBeGreaterThan(0);
					expect(match.blockTime instanceof Date).toBe(true);
				}

				const beforeEmpty = provider.requests();
				const empty = await family.scan(
					{
						network,
						asset,
						recipient,
						after: finalScan.upTo,
						upTo: finalScan.upTo,
						source: 0,
					},
					controller.signal,
				);
				const inverted = await family.scan(
					{
						network,
						asset,
						recipient,
						after: finalScan.upTo,
						upTo: finalScan.after,
						source: 0,
					},
					controller.signal,
				);
				outputs.push(empty, inverted);
				expect(empty.transfers).toEqual([]);
				expect(inverted.transfers).toEqual([]);
				expect(provider.requests()).toBe(beforeEmpty);
			}),
		},
		{
			name: "scanUnfinal reads seen transfers above the finalized head",
			run: runWith(async ({ family, outputs }) => {
				if (family.scanUnfinal === undefined) return;
				const { network, asset, recipient, pendingTxId } = harness.samples;
				const controller = new AbortController();
				const head = await family.finalHead(
					{ network, source: 0 },
					controller.signal,
				);
				const unfinal = await family.scanUnfinal(
					{ network, asset, recipient, after: head.position, source: 0 },
					controller.signal,
				);
				outputs.push(unfinal);
				expect(unfinal.target).toBeGreaterThanOrEqual(head.height);
				if (pendingTxId !== undefined) {
					expect(
						unfinal.transfers.some((transfer) => transfer.txId === pendingTxId),
					).toBe(true);
				}
			}),
		},
		{
			name: "lookup distinguishes final, pending, reverted and not_found transactions",
			run: runWith(async ({ family, outputs }) => {
				const { network, finalTxId, pendingTxId, revertedTxId, missingTxId } =
					harness.samples;
				const controller = new AbortController();

				const finalResult = await family.lookup(
					{ network, txId: finalTxId, source: 0 },
					controller.signal,
				);
				outputs.push(finalResult);
				expect(finalResult.status).toBe("final");
				if (finalResult.status === "final") {
					expect(finalResult.transfers.length).toBeGreaterThan(0);
				}

				if (pendingTxId !== undefined) {
					const pendingResult = await family.lookup(
						{ network, txId: pendingTxId, source: 0 },
						controller.signal,
					);
					outputs.push(pendingResult);
					expect(pendingResult.status).toBe("pending");
					if (pendingResult.status === "pending") {
						expect(pendingResult.transfers.length).toBeGreaterThan(0);
					}
				}

				if (revertedTxId !== undefined) {
					const revertedResult = await family.lookup(
						{ network, txId: revertedTxId, source: 0 },
						controller.signal,
					);
					outputs.push(revertedResult);
					expect(revertedResult.status).toBe("reverted");
				}

				const missingResult = await family.lookup(
					{ network, txId: missingTxId, source: 0 },
					controller.signal,
				);
				outputs.push(missingResult);
				expect(missingResult.status).toBe("not_found");
			}),
		},
		{
			name: "recorded refund verified once",
			run: runWith(async ({ family, outputs }) => {
				const { network, asset, recordedRefund } = harness.samples;
				if (recordedRefund === undefined) return;
				const controller = new AbortController();
				const canonicalAddress = (value: string) =>
					family.canonicalAddress(network, value);
				const expected: RefundTransferExpectation = {
					transaction:
						family.canonicalTransaction(network, recordedRefund.txId) ?? "",
					network,
					assetId: asset,
					asset: recordedRefund.asset,
					amount: recordedRefund.amount,
					currency: recordedRefund.asset.unit,
					destination: canonicalAddress(recordedRefund.destination) ?? "",
					sources: [canonicalAddress(recordedRefund.sender) ?? ""],
					sentAfter: recordedRefund.sentAfter,
					canonicalAddress,
				};
				const lookupCandidates = async () => {
					const result = await family.lookup(
						{ network, txId: recordedRefund.txId, source: 0 },
						controller.signal,
					);
					outputs.push(result);
					expect(result.status).toBe("final");
					return result.status === "final"
						? result.transfers.map((transfer) => ({
								transaction: transfer.txId,
								network: transfer.network,
								assetId: transfer.assetId,
								from: transfer.from,
								to: transfer.to,
								amount: transfer.amount,
								occurredAt: transfer.blockTime,
							}))
						: [];
				};

				const first = await lookupCandidates();
				const second = await lookupCandidates();

				expect(
					first.filter(
						(candidate) =>
							canonicalAddress(candidate.to) === expected.destination,
					),
				).toHaveLength(1);
				expect(second).toEqual(first);
				expect(checkRefundTransfer(first, expected)).toMatchObject({
					kind: "verified",
				});
				expect(checkRefundTransfer(second, expected)).toMatchObject({
					kind: "verified",
				});
				expect(
					checkRefundTransfer(first, {
						...expected,
						amount: recordedRefund.amount + 1,
					}),
				).toEqual({ kind: "rejected", field: "amount" });
			}),
		},
		{
			name: "check passes on a healthy source and faults throw only ProviderUnavailableError",
			run: runWith(async ({ family, provider, outputs }) => {
				const { network, asset, recipient, finalScan, finalTxId } =
					harness.samples;
				const controller = new AbortController();
				const checkResults = await family.check(
					{ network, source: 0 },
					controller.signal,
				);
				outputs.push(checkResults);
				expect(checkResults.length).toBeGreaterThan(0);
				expect(checkResults.every((item) => item.status === "pass")).toBe(true);

				for (const fault of FAMILY_FAULTS) {
					if (fault === "none") continue;
					provider.fault(fault);
					await assertOnlyUnavailableThrown(
						() => family.finalHead({ network, source: 0 }, controller.signal),
						outputs,
					);
					await assertOnlyUnavailableThrown(
						() =>
							family.scan(
								{
									network,
									asset,
									recipient,
									after: finalScan.after,
									upTo: finalScan.upTo,
									source: 0,
								},
								controller.signal,
							),
						outputs,
					);
					if (family.scanUnfinal !== undefined) {
						const scanUnfinal = family.scanUnfinal.bind(family);
						await assertOnlyUnavailableThrown(
							() =>
								scanUnfinal(
									{
										network,
										asset,
										recipient,
										after: finalScan.upTo,
										source: 0,
									},
									controller.signal,
								),
							outputs,
						);
					}
					await assertOnlyUnavailableThrown(
						() =>
							family.lookup(
								{ network, txId: finalTxId, source: 0 },
								controller.signal,
							),
						outputs,
					);
					await assertOnlyUnavailableThrown(
						() => family.check({ network, source: 0 }, controller.signal),
						outputs,
					);
					provider.fault("none");
				}

				provider.fault("hang");
				const abortController = new AbortController();
				const pending = family.finalHead(
					{ network, source: 0 },
					abortController.signal,
				);
				abortController.abort();
				await assertOnlyUnavailableThrown(() => pending, outputs);
				provider.fault("none");
			}),
		},
	];
};

export const runFamilyConformance = (
	harness: FamilyConformanceHarness,
): void => {
	describe(`${harness.name} family conformance`, () => {
		for (const entry of familyConformanceCases(harness)) {
			test(entry.name, entry.run, 60_000);
		}
	});
};
