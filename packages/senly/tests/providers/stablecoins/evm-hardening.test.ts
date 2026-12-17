import { ProviderUnavailableError } from "@senly/errors";
import { Currency } from "@senly/shared";
import { describe, expect, it, vi } from "vitest";

import { openStkRound } from "@/core/payments/attempts/attempt-rounds";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import {
	transferReceiptKey,
	type ChainFamily,
	type ObservedTransfer,
	type TransferFact,
} from "@/core/payments/contract";
import { ingestObservedTransfers } from "@/core/payments/inbound/observed-transfer";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { activate } from "@/core/providers/activation";
import { evmCatalogEntry } from "@/core/providers/catalog";
import {
	canonicalEvmAddress,
	classifyTransportError,
	createChainAdapter,
	createEvmFamily,
	createEvmTwin,
	EVM_PROVIDER_ID,
	evmSimulatedAccount,
	findEvmNetworkById,
	isPublicRpcHost,
	parseRpcUrls,
	SourcePool,
	type ViemModule,
} from "@/core/providers/stablecoins";
import { foldSourceChecks } from "@/core/providers/stablecoins/adapter";
import type {
	HexString,
	ViemPublicClient,
} from "@/core/providers/stablecoins/evm/viem-types";
import type { EnvSnapshot } from "@/core/providers/types";
import {
	handleReceiptRecheck,
	handleReceiptVerify,
} from "@/core/queue/workers/neutral-receipts";
import type {
	InternalAdapter,
	PaymentAttemptMatchKeyInsert,
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { RedisClient } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";

const RECEIVING_ADDRESS = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const RECEIVING_LOWER = RECEIVING_ADDRESS.toLowerCase();
const PAYER_ADDRESS = "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266";
const TX_HASH_A = `0x${"aa".repeat(32)}` as const;
const TX_HASH_B = `0x${"bb".repeat(32)}` as const;
const BLOCK_HASH_1 = `0x${"11".repeat(32)}` as const;
const BLOCK_HASH_2 = `0x${"22".repeat(32)}` as const;

const baseNet = () => {
	const found = findEvmNetworkById("base");
	if (!found) throw new Error("base network missing");
	return found;
};

const baseUsdc = () => baseNet().assets[0]!;

const makeTransfer = (
	overrides: Partial<ObservedTransfer> = {},
): ObservedTransfer => ({
	network: "base",
	assetId: baseUsdc().id,
	txId: TX_HASH_A,
	eventIndex: 0,
	from: PAYER_ADDRESS,
	to: RECEIVING_LOWER,
	amount: 5_000_000n,
	references: [],
	blockRef: 100n,
	blockId: BLOCK_HASH_1,
	blockTime: new Date("2026-11-27T00:00:00Z"),
	...overrides,
});

const stubFamily = (
	overrides: Partial<ChainFamily> & { sources?: number } = {},
): ChainFamily => {
	const sources = overrides.sources ?? 1;
	const { sources: _s, ...familyOverrides } = overrides;
	return {
		family: "evm",
		networks: () => [{ id: "base", sources }],
		canonicalAddress: (_n, addr) => canonicalEvmAddress(addr),
		addressBody: (_n, addr) => addr.slice(2),
		destinationProblem: () => null,
		canonicalTransaction: (_n, value) => value.trim().toLowerCase(),
		simulatedAccount: evmSimulatedAccount,
		describePayment: (p) => ({
			type: "send_transfer",
			network: p.network,
			assetId: p.asset,
			recipient: p.recipient,
			amount: p.amount,
			reference: p.reference ?? null,
			paymentUri: null,
		}),
		finalHead: async () => ({
			position: "100",
			height: 100n,
			blockId: BLOCK_HASH_1,
			blockTime: new Date("2026-11-27T00:00:00Z"),
		}),
		scan: async () => ({
			transfers: [],
			next: "100",
			nextHeight: 100n,
			nextTime: new Date("2026-11-27T00:00:00Z"),
			upToBlockId: BLOCK_HASH_1,
		}),
		lookup: async () => ({ status: "not_found" }),
		check: async () => [],
		...familyOverrides,
	};
};

describe("dust protection, unfinalized scanning, and deduplication", () => {
	it("ignores sub-cent dust (1 base unit = $0.000001 USDC) in both adapter and ingestObservedTransfers without stalling cursor advancement", async () => {
		const dust = makeTransfer({ amount: 1n, eventIndex: 0 });
		const valid = makeTransfer({ amount: 1_000_000n, eventIndex: 1 });
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				scan: async () => ({
					transfers: [dust, valid],
					next: "101",
					nextHeight: 101n,
					nextTime: new Date("2026-11-27T00:01:00Z"),
					upToBlockId: BLOCK_HASH_2,
				}),
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 1,
				},
			],
		});

		const result = await adapter.observe!.scan(
			{
				stream: "base",
				after: { order: 100n, token: "100" },
				upTo: { order: 101n, token: "101" },
				now: new Date(),
				pending: [],
			},
			new AbortController().signal,
		);
		expect(result.next).toEqual({ order: 101n, token: "101" });
		expect(result.facts).toHaveLength(1);
		expect(result.facts[0]).toMatchObject({ amount: 1_000_000n });

		const apply = vi.fn(async () => "recovered" as const);
		const dustFact: TransferFact = {
			kind: "transfer",
			transaction: TX_HASH_A,
			origin: null,
			network: "base",
			assetId: baseUsdc().id,
			receipt: `${TX_HASH_A}:0`,
			from: PAYER_ADDRESS,
			to: RECEIVING_LOWER,
			amount: 1n,
			matchKeys: [],
			occurredAt: new Date("2026-11-27T00:00:00Z"),
			trust: "final",
			facts: {},
		};
		const ingestSummary = await ingestObservedTransfers({
			context: {
				internalAdapter: partialFake<InternalAdapter>({
					findProviderEventRecord: async () => null,
					createProviderEventRecord: async () => partialFake({ id: "evt_1" }),
					findPaymentReceiptByProviderTransactionId: async () => null,
				}),
			},
			provider: EVM_PROVIDER_ID,
			kind: "observe",
			asset: baseUsdc(),
			currency: Currency.USD,
			now: new Date(),
			facts: [dustFact],
			apply,
		});
		expect(apply).not.toHaveBeenCalled();
		expect(ingestSummary.errors).toBe(0);
	});

	it("runs scanUnfinal when upTo.order === after.order and preserves finalized facts when scanUnfinal fails", async () => {
		const seenTransfer = makeTransfer({
			blockRef: 102n,
			blockId: BLOCK_HASH_2,
		});
		const finalTransfer = makeTransfer({ blockRef: 101n, txId: TX_HASH_B });
		const scanSpy = vi.fn(async () => ({
			transfers: [finalTransfer],
			next: "101",
			nextHeight: 101n,
			nextTime: new Date("2026-11-27T00:01:00Z"),
			upToBlockId: BLOCK_HASH_1,
		}));
		let failUnfinal = false;
		const scanUnfinalSpy = vi.fn(async () => {
			if (failUnfinal) throw new ProviderUnavailableError({ source: 0 });
			return { transfers: [seenTransfer], target: 102n };
		});

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				scan: scanSpy,
				scanUnfinal: scanUnfinalSpy,
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 1,
				},
			],
		});

		const signal = new AbortController().signal;
		const betweenEpochs = await adapter.observe!.scan(
			{
				stream: "base",
				after: { order: 100n, token: "100" },
				upTo: { order: 100n, token: "100" },
				now: new Date(),
				pending: [],
			},
			signal,
		);
		expect(scanSpy).not.toHaveBeenCalled();
		expect(scanUnfinalSpy).toHaveBeenCalledTimes(1);
		expect(betweenEpochs.next).toEqual({ order: 100n, token: "100" });
		expect(betweenEpochs.facts).toHaveLength(1);
		expect(betweenEpochs.facts[0]).toMatchObject({
			transaction: TX_HASH_A,
			trust: "seen",
		});

		failUnfinal = true;
		const withUnfinalFailure = await adapter.observe!.scan(
			{
				stream: "base",
				after: { order: 100n, token: "100" },
				upTo: { order: 101n, token: "101" },
				now: new Date(),
				pending: [],
			},
			signal,
		);
		expect(withUnfinalFailure.next).toEqual({ order: 101n, token: "101" });
		expect(withUnfinalFailure.facts).toHaveLength(1);
		expect(withUnfinalFailure.facts[0]).toMatchObject({
			transaction: TX_HASH_B,
			trust: "final",
		});
	});

	it("reports a pending seen transfer that a reorg removed as dropped, and only when every unfinalized scan succeeded", async () => {
		const kept = makeTransfer({ blockRef: 101n, blockId: BLOCK_HASH_2 });
		const reorged = makeTransfer({
			blockRef: 101n,
			blockId: BLOCK_HASH_2,
			txId: TX_HASH_B,
		});
		let unfinal: ObservedTransfer[] = [kept, reorged];
		let failUnfinal = false;
		let final: ObservedTransfer[] = [];
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				scan: async () => ({
					transfers: final,
					next: "101",
					nextHeight: 101n,
					nextTime: new Date("2026-11-27T00:01:00Z"),
					upToBlockId: BLOCK_HASH_2,
				}),
				scanUnfinal: async () => {
					if (failUnfinal) throw new ProviderUnavailableError({ source: 0 });
					return { transfers: unfinal, target: 112n };
				},
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 1,
				},
			],
		});
		const signal = new AbortController().signal;
		const scan = (pending: readonly string[], upTo = 100n) =>
			adapter.observe!.scan(
				{
					stream: "base",
					after: { order: 100n, token: "100" },
					upTo: { order: upTo, token: upTo.toString() },
					now: new Date(),
					pending: pending.map((receipt) => ({ receipt })),
				},
				signal,
			);

		const first = await scan([]);
		const [keptKey, reorgedKey] = first.facts.flatMap((fact) =>
			fact.kind === "transfer" ? [transferReceiptKey(fact)] : [],
		);
		expect(first.dropped).toEqual([]);

		unfinal = [kept];
		const afterReorg = await scan([keptKey!, reorgedKey!]);
		expect(afterReorg.dropped).toEqual([reorgedKey]);

		failUnfinal = true;
		const unfinalDown = await scan([keptKey!, reorgedKey!]);
		expect(unfinalDown.dropped).toEqual([]);

		failUnfinal = false;
		unfinal = [];
		final = [kept];
		const keptFinalized = await scan([keptKey!], 101n);
		expect(keptFinalized.dropped).toEqual([]);
	});

	it("ingests multiple transfers in the same txHash and allows a seen transfer to transition to final without being deduplicated away", async () => {
		const recordedEventIds = new Set<string>();
		const applied: Array<{ receipt: string; trust: string }> = [];
		const internalAdapter = partialFake<InternalAdapter>({
			findProviderEventRecord: async (_p, _a, eventId) =>
				recordedEventIds.has(eventId)
					? partialFake({ id: `per_${eventId}` })
					: null,
			createProviderEventRecord: async (data) => {
				recordedEventIds.add(data.event_id);
				return partialFake({ id: `per_${data.event_id}` });
			},
			findPaymentReceiptByProviderTransactionId: async () => null,
			createProviderCallback: async () => partialFake({ id: "pcl_1" }),
		});

		const makeFact = (
			eventIndex: number,
			trust: "seen" | "final",
		): TransferFact => ({
			kind: "transfer",
			transaction: TX_HASH_A,
			origin: null,
			network: "base",
			assetId: baseUsdc().id,
			receipt: `${TX_HASH_A}:${eventIndex}`,
			from: PAYER_ADDRESS,
			to: RECEIVING_LOWER,
			amount: 2_000_000n,
			matchKeys: [],
			occurredAt: new Date("2026-11-27T00:00:00Z"),
			trust,
			facts: {},
		});

		const multiSummary = await ingestObservedTransfers({
			context: { internalAdapter },
			provider: EVM_PROVIDER_ID,
			kind: "observe",
			asset: baseUsdc(),
			currency: Currency.USD,
			now: new Date(),
			facts: [makeFact(0, "final"), makeFact(1, "final")],
			apply: async (fact) => {
				applied.push({ receipt: fact.receipt, trust: fact.trust });
				return "recovered";
			},
		});
		expect(multiSummary.recovered).toBe(2);
		expect(applied).toEqual([
			{ receipt: `${TX_HASH_A}:0`, trust: "final" },
			{ receipt: `${TX_HASH_A}:1`, trust: "final" },
		]);

		const transitionApplied: string[] = [];
		const seenSummary = await ingestObservedTransfers({
			context: { internalAdapter },
			provider: EVM_PROVIDER_ID,
			kind: "observe",
			asset: baseUsdc(),
			currency: Currency.USD,
			now: new Date(),
			facts: [makeFact(2, "seen")],
			apply: async (fact) => {
				transitionApplied.push(`seen:${fact.receipt}`);
				return "unmatched";
			},
		});
		expect(seenSummary.unmatched).toBe(1);
		expect(recordedEventIds.has(`${TX_HASH_A}:2`)).toBe(false);

		const finalSummary = await ingestObservedTransfers({
			context: { internalAdapter },
			provider: EVM_PROVIDER_ID,
			kind: "observe",
			asset: baseUsdc(),
			currency: Currency.USD,
			now: new Date(),
			facts: [makeFact(2, "final")],
			apply: async (fact) => {
				transitionApplied.push(`final:${fact.receipt}`);
				return "recovered";
			},
		});
		expect(finalSummary.recovered).toBe(1);
		expect(finalSummary.duplicates).toBe(0);
		expect(transitionApplied).toEqual([
			`seen:${TX_HASH_A}:2`,
			`final:${TX_HASH_A}:2`,
		]);
		expect(recordedEventIds.has(`${TX_HASH_A}:2`)).toBe(true);
	});
});

describe("offset reservation and payment_attempt_match_keys persistence", () => {
	it("persists payment_attempt_match_keys and allocates distinct offsets for two USD 7.75 Base USDC confirms", async () => {
		const registry = new ProviderRegistry().register(createEvmTwin());
		const storedMatchKeys: PaymentAttemptMatchKeyRecord[] = [];
		let attemptSeq = 0;

		const internalAdapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			lockPaymentReservationGroup: async (group) => ({
				id: `prg_${group.asset_id}_${group.step_amount.toString()}`,
				provider: group.provider,
				network: group.network,
				account: group.account,
				asset_id: group.asset_id,
				step_amount: group.step_amount,
				created_at: new Date(),
			}),
			freePaymentAttemptMatchKeys: async () => 0,
			listReservedPaymentAttemptMatchKeysForGroup: async (groupId) =>
				storedMatchKeys.filter(
					(row) => row.group_id === groupId && row.reserved,
				),
			createPaymentAttemptMatchKey: async (
				data: PaymentAttemptMatchKeyInsert,
			) => {
				const record: PaymentAttemptMatchKeyRecord = {
					id: `pamk_${storedMatchKeys.length + 1}`,
					attempt_id: `pat_${data.attempt_id}`,
					provider: data.provider,
					network: data.network,
					match_key: data.match_key,
					group_id: data.group_id ?? null,
					offset: data.offset ?? null,
					active: true,
					reserved: true,
					released_at: null,
					quarantine_until: null,
					created_at: new Date(),
					updated_at: new Date(),
				};
				storedMatchKeys.push(record);
				return record;
			},
			findHeldPaymentAttemptMatchKey: async (provider, network, matchKey) =>
				storedMatchKeys.find(
					(row) =>
						row.provider === provider &&
						row.network === network &&
						row.match_key === matchKey &&
						row.active &&
						row.reserved,
				) ?? null,
			findProviderNetworkHealth: async (provider, network) => ({
				provider,
				network,
				status: "healthy",
				code: null,
				checked_at: new Date(),
				healthy_since: new Date(),
				outage_started_at: null,
				updated_at: new Date(),
			}),
			createPaymentAttempt: async (data) => {
				attemptSeq += 1;
				return partialFake<PaymentAttemptRecord>({
					id: `pat_01923f3a-7c2e-7000-8000-00000000000${attemptSeq}`,
					payment_intent_id: data.payment_intent_id,
					provider: data.provider ?? EVM_PROVIDER_ID,
					network: data.network ?? "base",
					flow: data.flow ?? "PAYER_TRANSFER",
					account: data.account ?? "",
					asset_id: data.asset_id ?? baseUsdc().id,
					asset_amount: data.asset_amount ?? 0n,
					asset_offset: data.asset_offset ?? 0n,
				});
			},
		});

		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});

		const heartbeatRedis = partialFake<RedisClient>({
			get: async () => "worker-1",
		});

		const confirmOne = async (intentId: string) => {
			const route = await resolveConfirm(
				{ paymentRegistry: registry, internalAdapter, redis: heartbeatRedis },
				{
					intent: { id: intentId, amount: 775, currency: "USD" },
					paymentMethod: { type: "stablecoin", network: "base", asset: "USDC" },
				},
			);
			return openStkRound(
				{ adapter: dbAdapter, internalAdapter, paymentRegistry: registry },
				{
					id: intentId,
					status: "REQUIRES_PAYMENT_METHOD",
					amount: 775,
					currency: "USD",
					provider: EVM_PROVIDER_ID,
				},
				{
					dunningAttempt: null,
					prepared: {
						provider: route.provider,
						network: route.network.id,
						flow: route.flow,
						asset_id: route.asset.id,
						asset_symbol: route.asset.symbol,
						asset_decimals: route.asset.decimals,
						asset_unit: route.asset.unit,
						asset_amount: route.prepared!.amount,
						expected_amount: route.prepared!.expectedAmount,
						asset_offset: route.prepared!.offset,
						account: route.prepared!.account,
						payer_type: null,
						payer_identifier: null,
						next_action: route.prepared!.nextAction,
						match_keys: route.prepared!.matchKeys,
					},
				},
			);
		};

		const firstAttempt = await confirmOne("pi_usd_775_a");
		const secondAttempt = await confirmOne("pi_usd_775_b");

		expect(firstAttempt.asset_offset).toBeGreaterThanOrEqual(1n);
		expect(firstAttempt.asset_offset).toBeLessThan(10_000n);
		expect(firstAttempt.asset_offset % 10n).not.toBe(0n);
		expect(firstAttempt.asset_amount).toBe(
			7_750_000n + firstAttempt.asset_offset,
		);
		expect(secondAttempt.asset_offset).toBeGreaterThanOrEqual(1n);
		expect(secondAttempt.asset_offset).toBeLessThan(10_000n);
		expect(secondAttempt.asset_offset % 10n).not.toBe(0n);
		expect(secondAttempt.asset_offset).not.toBe(firstAttempt.asset_offset);
		expect(secondAttempt.asset_amount).toBe(
			7_750_000n + secondAttempt.asset_offset,
		);
		expect(storedMatchKeys).toHaveLength(2);
		expect(storedMatchKeys[0]!.match_key).not.toBe(
			storedMatchKeys[1]!.match_key,
		);

		const foundFirst = await internalAdapter.findHeldPaymentAttemptMatchKey(
			EVM_PROVIDER_ID,
			"base",
			storedMatchKeys[0]!.match_key,
		);
		const foundSecond = await internalAdapter.findHeldPaymentAttemptMatchKey(
			EVM_PROVIDER_ID,
			"base",
			storedMatchKeys[1]!.match_key,
		);
		expect(foundFirst?.attempt_id).toBe(firstAttempt.id);
		expect(foundSecond?.attempt_id).toBe(secondAttempt.id);
	});
});

describe("multi-source verification, check degradation, rate-limit caps, and EVM family edge cases", () => {
	it("rejects duplicate-element bypass and differing references in 2-source verification", async () => {
		const transferA = makeTransfer({ eventIndex: 0, references: ["ref-1"] });
		const transferB = makeTransfer({ eventIndex: 1, references: ["ref-1"] });
		const transferARef2 = makeTransfer({
			eventIndex: 0,
			references: ["ref-2"],
		});

		const dupAdapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				sources: 2,
				scan: async ({ source }) => ({
					transfers:
						source === 0 ? [transferA, transferB] : [transferA, transferA],
					next: "101",
					nextHeight: 101n,
					nextTime: new Date("2026-11-27T00:01:00Z"),
					upToBlockId: BLOCK_HASH_2,
				}),
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 2,
				},
			],
		});

		await expect(
			dupAdapter.observe!.scan(
				{
					stream: "base",
					after: { order: 100n, token: "100" },
					upTo: { order: 101n, token: "101" },
					now: new Date(),
					pending: [],
				},
				new AbortController().signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);

		const refAdapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				sources: 2,
				lookup: async ({ source }) => ({
					status: "final",
					transfers: [source === 0 ? transferA : transferARef2],
				}),
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 2,
				},
			],
		});

		await expect(
			refAdapter.collect!.lookup!(
				{
					network: "base",
					transaction: TX_HASH_A,
					purpose: "settle",
					prior: null,
					events: [],
					now: new Date(),
				},
				new AbortController().signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
	});

	it("rejects 2-source head divergence when both sources report the same height with different blockId", async () => {
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				sources: 2,
				finalHead: async ({ source }) => ({
					position: "100",
					height: 100n,
					blockId: source === 0 ? BLOCK_HASH_1 : BLOCK_HASH_2,
					blockTime: new Date("2026-11-27T00:00:00Z"),
				}),
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 2,
				},
			],
		});

		await expect(
			adapter.observe!.head("base", new Date(), new AbortController().signal),
		).rejects.toBeInstanceOf(ProviderUnavailableError);
	});

	it("returns inconclusive in check() when one of two configured RPC sources cannot answer", async () => {
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				sources: 2,
				check: async ({ source }) => {
					if (source === 1) throw new ProviderUnavailableError({ source });
					return [{ id: "source_0_chain_id", status: "pass", code: null }];
				},
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 2,
				},
			],
		});

		const check = await adapter.check(
			{ network: "base" },
			new AbortController().signal,
		);
		expect(check.outcome).toBe("inconclusive");
		expect(check.code).toBe("PROVIDER_UNAVAILABLE");
	});

	it.each([
		["the recorded transfer", makeTransfer(), true],
		[
			"a different transfer in the same transaction",
			makeTransfer({ eventIndex: 1 }),
			false,
		],
		["a different sender", makeTransfer({ from: RECEIVING_LOWER }), false],
		["one extra base unit", makeTransfer({ amount: 5_000_001n }), false],
	] as const)(
		"checks a settled receipt against %s immediately and after 24 hours",
		async (_, transfer, matches) => {
			const adapter = createChainAdapter({
				id: EVM_PROVIDER_ID,
				family: stubFamily({
					lookup: async () => ({ status: "final", transfers: [transfer] }),
				}),
				networks: [
					{
						network: baseNet(),
						receivingAccount: RECEIVING_LOWER,
						assets: baseNet().assets,
						sources: 1,
					},
				],
			});
			const receipt = partialFake<PaymentReceiptRecord>({
				id: "pr_settled",
				provider: EVM_PROVIDER_ID,
				network: "base",
				asset_id: baseUsdc().id,
				asset_amount: "5000000",
				amount: 500,
				account: RECEIVING_ADDRESS,
				payer_identifier: PAYER_ADDRESS,
				payer_removed_at: null,
				provider_transaction_id: `${TX_HASH_A}:0`,
				payment_intent_id: "pi_settled",
				status: "SETTLED",
				raw: { transaction: TX_HASH_A },
			});
			const flag = vi.fn(async () => receipt);
			const internalAdapter = partialFake<InternalAdapter>({
				findPaymentReceiptById: async () => receipt,
				findPaymentIntentById: async () => null,
				listPaymentAttemptsForIntent: async () => [],
				flagSettledPaymentReceiptNeedsReview: flag,
			});
			const deps = {
				context: partialFake<PaymentContext>({
					paymentRegistry: new ProviderRegistry().register(adapter),
					logger: partialFake({ info: vi.fn(), error: vi.fn() }),
				}),
				adapter: partialFake<DBAdapter>({}),
				internalAdapter,
				apiVersion: "2026-11-26" as const,
			};
			const job = { receipt_id: receipt.id, network: "base" };
			expect((await handleReceiptVerify(job, deps)).status).toBe(
				matches ? "verified" : "contradicted",
			);
			expect((await handleReceiptRecheck(job, deps)).status).toBe(
				matches ? "verified" : "flagged_missing",
			);
			if (matches) expect(flag).not.toHaveBeenCalled();
			else
				expect(flag).toHaveBeenCalledWith(
					receipt.id,
					"settled_transfer_missing",
				);
		},
	);

	it("moves a DETECTED receipt to NEEDS_REVIEW when final lookup returns empty or mismatched transfers", async () => {
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: stubFamily({
				lookup: async () => ({ status: "final", transfers: [] }),
			}),
			networks: [
				{
					network: baseNet(),
					receivingAccount: RECEIVING_LOWER,
					assets: baseNet().assets,
					sources: 1,
				},
			],
		});
		const registry = new ProviderRegistry().register(adapter);
		const reviewPaymentReceipt = vi.fn(async () => null);
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentReceiptById: async () =>
				partialFake({
					id: "pr_empty_final",
					provider: EVM_PROVIDER_ID,
					network: "base",
					asset_id: baseUsdc().id,
					asset_amount: "5000000",
					provider_transaction_id: `${TX_HASH_A}:0`,
					payment_intent_id: null,
					status: "DETECTED",
					amount: 500,
					currency: "USD",
					raw: { transaction: TX_HASH_A },
				}),
			reviewPaymentReceipt,
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			logger: partialFake({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
			options: partialFake({}),
		});

		const outcome = await handleReceiptVerify(
			{ receipt_id: "pr_empty_final", attempt: 0, flow: "PAYER_TRANSFER" },
			{
				context,
				adapter: partialFake<DBAdapter>({}),
				internalAdapter,
				apiVersion: "2026-11-26",
			},
		);
		expect(outcome).toMatchObject({ status: "needs_review", settled: false });
		expect(reviewPaymentReceipt).toHaveBeenCalledWith(
			"pr_empty_final",
			"unverified",
		);
	});

	it("caps adversarial Retry-After headers by maxBackoffMs and avoids false-positive 429 matches on ports/block numbers", async () => {
		let nowMs = 1_000;
		const pool = new SourcePool(
			[{ id: "base", sources: 1, budget: { requestsPerSecond: 5, burst: 10 } }],
			{ clock: () => nowMs, baseBackoffMs: 1_000, maxBackoffMs: 15_000 },
		);

		await expect(
			pool.request(
				"base",
				0,
				async () => {
					throw Object.assign(new Error("Too Many Requests"), {
						status: 429,
						headers: { "retry-after": "86400" },
					});
				},
				new AbortController().signal,
			),
		).rejects.toBeInstanceOf(ProviderUnavailableError);

		expect(pool.backoffRemainingMs("base", 0)).toBe(15_000);
		nowMs += 15_000;
		expect(pool.isBackedOff("base", 0)).toBe(false);

		expect(
			classifyTransportError(
				new Error("connect ECONNREFUSED 127.0.0.1:4290"),
				nowMs,
			).rateLimited,
		).toBe(false);
		expect(
			classifyTransportError(new Error("block 142900 not found"), nowMs)
				.rateLimited,
		).toBe(false);
		expect(
			classifyTransportError(new Error("HTTP 429 response"), nowMs).rateLimited,
		).toBe(true);
	});

	it("rejects duplicate RPC URLs and trailing-dot public RPC hostnames", () => {
		expect(
			parseRpcUrls("https://rpc.acme.internal/v1,https://rpc.acme.internal/v1"),
		).toEqual({ ok: false });
		expect(
			parseRpcUrls(
				"https://rpc.acme.internal/v1,https://rpc.acme.internal./v1#second",
			),
		).toEqual({ ok: false });
		expect(isPublicRpcHost("https://mainnet.base.org./", baseNet())).toBe(true);

		const report = activate({
			catalog: [evmCatalogEntry],
			// SAFETY: test env fixture holds only catalog-defined string variables.
			env: {
				NODE_ENV: "test",
				SENLY_BASE_ADDRESS: RECEIVING_ADDRESS,
				SENLY_BASE_RPC_URLS: "https://mainnet.base.org./",
			} as EnvSnapshot,
			baseURL: null,
			storedMode: null,
			peers: {},
			pins: {},
		});
		const base = report.providers[0]?.networks.find((n) => n.id === "base");
		expect(base).toMatchObject({
			state: "invalid",
			reasons: [
				expect.objectContaining({
					kind: "invalid_variable",
					code: "STABLECOIN_RPC_URL_PUBLIC",
				}),
			],
		});
	});

	it("handles EVM family check failures, removed logs, blockHash lookups, unexpected receipt status, maxBlockRange chunking, and concurrent AbortSignal isolation", async () => {
		const getBlockCalls: Array<
			| { readonly blockTag: "finalized" | "latest" | "safe" }
			| { readonly blockNumber: bigint }
			| { readonly blockHash: `0x${string}` }
		> = [];
		let chainIdResponse = 999_999;
		let finalizedTagFails = true;
		let codeResponse: `0x${string}` | undefined = "0x";
		let receiptStatus = "pending";
		let canonicalBlockHash: `0x${string}` = BLOCK_HASH_2;

		// SAFETY: test fixture addresses are valid 0x-prefixed hex EVM addresses.
		const usdcHex = baseUsdc().canonicalAddress as `0x${string}`;
		// SAFETY: test fixture addresses are valid 0x-prefixed hex EVM addresses.
		const payerHex = PAYER_ADDRESS as `0x${string}`;
		// SAFETY: test fixture addresses are valid 0x-prefixed hex EVM addresses.
		const receivingHex = RECEIVING_LOWER as `0x${string}`;
		const fakeClient: ViemPublicClient = {
			getChainId: async () => chainIdResponse,
			getBlock: async (args) => {
				getBlockCalls.push(args);
				if ("blockTag" in args && args.blockTag === "finalized") {
					if (finalizedTagFails) {
						throw new Error("invalid block tag: finalized");
					}
					return {
						number: 200n,
						hash: BLOCK_HASH_1,
						timestamp: 1_700_000_200n,
					};
				}
				if ("blockNumber" in args && args.blockNumber === 100n) {
					return {
						number: 100n,
						hash: canonicalBlockHash,
						timestamp: 1_700_000_100n,
					};
				}
				if ("blockNumber" in args) {
					return {
						number: args.blockNumber,
						hash: BLOCK_HASH_2,
						timestamp: 1_700_000_150n,
					};
				}
				return {
					number: 105n,
					hash: "blockHash" in args ? args.blockHash : BLOCK_HASH_1,
					timestamp: 1_700_000_105n,
				};
			},
			getLogs: async ({ fromBlock, toBlock }) => [
				{
					address: usdcHex,
					data: "0x",
					topics: [],
					blockNumber: fromBlock,
					blockHash: BLOCK_HASH_1,
					transactionHash: TX_HASH_A,
					logIndex: 0,
					removed: true,
					args: {
						from: payerHex,
						to: receivingHex,
						value: 1_000_000n,
					},
				},
				{
					address: usdcHex,
					data: "0x",
					topics: [],
					blockNumber: toBlock,
					blockHash: BLOCK_HASH_1,
					transactionHash: TX_HASH_B,
					logIndex: 1,
					removed: false,
					args: {
						from: payerHex,
						to: receivingHex,
						value: 2_000_000n,
					},
				},
			],
			getTransactionReceipt: async () => ({
				status: receiptStatus,
				blockNumber: 100n,
				blockHash: BLOCK_HASH_1,
				transactionHash: TX_HASH_A,
				logs: [],
			}),
			getCode: async () => codeResponse,
		};

		const seenSignals: Array<AbortSignal | undefined> = [];
		const fakeViem: ViemModule = {
			createPublicClient: () => fakeClient,
			http: (_url, config) => {
				void config?.fetchFn;
				return {};
			},
			parseAbiItem: () => ({ type: "event", name: "Transfer" }),
			decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
		};

		const family = createEvmFamily({
			viem: fakeViem,
			maxBlockRange: 5n,
			now: () => new Date(1_700_000_020_000),
			networks: [
				{
					id: "base",
					chainId: 8453,
					rpcUrls: ["https://rpc.acme-base.internal/v1"],
					assets: [
						{
							id: baseUsdc().id,
							canonicalAddress: baseUsdc().canonicalAddress,
						},
					],
				},
			],
		});

		const signal = new AbortController().signal;
		const failedChecks = await family.check(
			{ network: "base", source: 0 },
			signal,
		);
		expect(failedChecks).toEqual([
			{
				id: "source_0_chain_id",
				status: "fail",
				code: "STABLECOIN_CHAIN_MISMATCH",
			},
			{
				id: "source_0_finalized_head",
				status: "fail",
				code: "STABLECOIN_FINALIZED_TAG_UNSUPPORTED",
			},
			{
				id: "source_0_latest_head",
				status: "pass",
				code: null,
				latestBlockTime: new Date(1_700_000_105 * 1000),
			},
			{
				id: `source_0_contract_${baseUsdc().id}`,
				status: "fail",
				code: "STABLECOIN_CONTRACT_NOT_DEPLOYED",
			},
		]);

		chainIdResponse = 8453;
		finalizedTagFails = false;
		codeResponse = "0x6000";

		const chunked = await family.scan(
			{
				network: "base",
				asset: baseUsdc().id,
				recipient: RECEIVING_LOWER,
				after: "100",
				upTo: "120",
				source: 0,
			},
			signal,
		);
		expect(chunked.next).toBe("105");
		expect(chunked.transfers).toHaveLength(1);
		expect(chunked.transfers[0]!.txId).toBe(TX_HASH_B);
		expect(
			getBlockCalls.some(
				(call) => "blockHash" in call && call.blockHash === BLOCK_HASH_1,
			),
		).toBe(true);

		await expect(
			family.lookup({ network: "base", txId: TX_HASH_A, source: 0 }, signal),
		).rejects.toBeInstanceOf(ProviderUnavailableError);

		receiptStatus = "success";
		canonicalBlockHash = BLOCK_HASH_2;
		const reorged = await family.lookup(
			{ network: "base", txId: TX_HASH_A, source: 0 },
			signal,
		);
		expect(reorged).toEqual({ status: "not_found" });

		let capturedFetchFn:
			| ((
					input: string | URL | Request,
					init?: RequestInit,
			  ) => Promise<Response>)
			| undefined;
		const isoViem: ViemModule = {
			createPublicClient: () => ({
				...fakeClient,
				getBlock: async () => {
					await capturedFetchFn!("https://rpc.acme-base.internal/v1");
					return { number: 10n, hash: BLOCK_HASH_1, timestamp: 1_700_000_010n };
				},
			}),
			http: (_url, config) => {
				capturedFetchFn = config?.fetchFn;
				return {};
			},
			parseAbiItem: () => ({ type: "event", name: "Transfer" }),
			decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
		};

		const isoFamily = createEvmFamily({
			viem: isoViem,
			fetchFn: async (_res, init) => {
				seenSignals.push(init?.signal ?? undefined);
				if (init?.signal?.aborted) throw new Error("aborted");
				return new Response("{}", { status: 200 });
			},
			networks: [
				{
					id: "base",
					chainId: 8453,
					rpcUrls: ["https://rpc.acme-base.internal/v1"],
					assets: [
						{
							id: baseUsdc().id,
							canonicalAddress: baseUsdc().canonicalAddress,
						},
					],
				},
			],
		});

		const c1 = new AbortController();
		const c2 = new AbortController();
		c1.abort();
		const [r1, r2] = await Promise.allSettled([
			isoFamily.finalHead({ network: "base", source: 0 }, c1.signal),
			isoFamily.finalHead({ network: "base", source: 0 }, c2.signal),
		]);
		expect(r1.status).toBe("rejected");
		if (r1.status === "rejected") {
			expect(r1.reason).toBeInstanceOf(ProviderUnavailableError);
			if (r1.reason instanceof ProviderUnavailableError) {
				expect(r1.reason.source).toBe(0);
			}
		}
		expect(r2.status).toBe("fulfilled");
		expect(seenSignals.length).toBe(1);
	});
});

describe("EVM doctor checks for contract code across networks and the scan log range", () => {
	const ARBITRUM_USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
	const HEAD = 10_000n;

	const chainClient = (input: {
		chainId: number;
		code: (address: string) => HexString | undefined;
		getLogs?: ViemPublicClient["getLogs"];
	}): ViemPublicClient => ({
		getChainId: async () => input.chainId,
		getBlock: async (args) => ({
			number: "blockNumber" in args ? args.blockNumber : HEAD,
			hash: BLOCK_HASH_1,
			timestamp: 1_700_000_000n,
		}),
		getLogs: input.getLogs ?? (async () => []),
		getTransactionReceipt: async () => {
			throw new Error("not used by check");
		},
		getCode: async ({ address }) => input.code(address.toLowerCase()),
	});

	const twoNetworkFamily = (
		base: ViemPublicClient,
		arbitrum: ViemPublicClient,
	): ChainFamily => {
		const clients = [base, arbitrum];
		return createEvmFamily({
			viem: {
				createPublicClient: () => clients.shift()!,
				http: () => ({}),
				parseAbiItem: () => ({ type: "event", name: "Transfer" }),
				decodeEventLog: () => ({ eventName: "Transfer", args: {} }),
			},
			now: () => new Date(1_700_000_020_000),
			networks: [
				{
					id: "base",
					chainId: 8453,
					rpcUrls: ["https://rpc.acme-base.internal/v1"],
					receivingAccount: RECEIVING_LOWER,
					assets: [
						{
							id: baseUsdc().id,
							canonicalAddress: baseUsdc().canonicalAddress,
						},
					],
				},
				{
					id: "arbitrum",
					chainId: 42161,
					rpcUrls: ["https://rpc.acme-arbitrum.internal/v1"],
					receivingAccount: RECEIVING_LOWER,
					assets: [{ id: "arbitrum-usdc", canonicalAddress: ARBITRUM_USDC }],
				},
			],
		});
	};

	const codeMatch = async (receiverCodeOnArbitrum: HexString) => {
		const family = twoNetworkFamily(
			chainClient({
				chainId: 8453,
				code: (address) => (address === RECEIVING_LOWER ? "0x" : "0x6000"),
			}),
			chainClient({
				chainId: 42161,
				code: (address) =>
					address === RECEIVING_LOWER ? receiverCodeOnArbitrum : "0x6000",
			}),
		);
		const results = await family.check(
			{ network: "base", source: 0, doctor: true },
			new AbortController().signal,
		);
		return results.filter((result) => result.id.includes("_code_match_"));
	};

	it("warns when an address configured on two EVM networks holds different contract code", async () => {
		expect(await codeMatch("0x6080604052")).toEqual([
			{
				id: `source_0_code_match_${RECEIVING_LOWER}`,
				status: "warn",
				code: "STABLECOIN_CONTRACT_CODE_MISMATCH",
			},
		]);
	});

	it("passes when the shared address holds the same code on every network, and skips addresses only one network uses", async () => {
		expect(await codeMatch("0x")).toEqual([
			{
				id: `source_0_code_match_${RECEIVING_LOWER}`,
				status: "pass",
				code: null,
			},
		]);
	});

	it("reports a failed log query over the scan chunk size as inconclusive, not passed or failed", async () => {
		const ranges: Array<{ fromBlock: bigint; toBlock: bigint }> = [];
		let rangeRefused = true;
		const family = twoNetworkFamily(
			chainClient({
				chainId: 8453,
				code: () => "0x6000",
				getLogs: async ({ fromBlock, toBlock }) => {
					ranges.push({ fromBlock, toBlock });
					if (rangeRefused) {
						throw new Error("query exceeds max block range 1000");
					}
					return [];
				},
			}),
			chainClient({ chainId: 42161, code: () => "0x6000" }),
		);
		const check = async (doctor = true) => {
			const results = await family.check(
				{ network: "base", source: 0, doctor },
				new AbortController().signal,
			);
			return {
				logRange: results.find((result) => result.id === "source_0_log_range"),
				folded: foldSourceChecks([{ source: 0, ok: true, results }]),
			};
		};

		const health = await check(false);
		expect(ranges).toEqual([]);
		expect(health.logRange).toBeUndefined();
		expect(health.folded.outcome).toBe("passed");

		const refused = await check();
		expect(ranges[0]).toEqual({ fromBlock: HEAD - 1_999n, toBlock: HEAD });
		expect(refused.logRange).toEqual({
			id: "source_0_log_range",
			status: "inconclusive",
			code: "STABLECOIN_LOG_RANGE_UNANSWERED",
		});
		expect(refused.folded).toMatchObject({
			outcome: "inconclusive",
			code: "STABLECOIN_LOG_RANGE_UNANSWERED",
		});

		rangeRefused = false;
		const answered = await check();
		expect(answered.logRange).toEqual({
			id: "source_0_log_range",
			status: "pass",
			code: null,
		});
		expect(answered.folded.outcome).toBe("passed");
	});

	it("keeps a network's health check off other networks' RPCs, so a hanging one cannot stall it", async () => {
		let arbitrumCalls = 0;
		const hanging = chainClient({ chainId: 42161, code: () => "0x" });
		const family = twoNetworkFamily(
			chainClient({
				chainId: 8453,
				code: (address) => (address === RECEIVING_LOWER ? "0x" : "0x6000"),
			}),
			{
				...hanging,
				getCode: async () => {
					arbitrumCalls += 1;
					return new Promise<HexString | undefined>(() => {});
				},
			},
		);
		const results = await family.check(
			{ network: "base", source: 0 },
			new AbortController().signal,
		);
		expect(arbitrumCalls).toBe(0);
		expect(results.some((result) => result.id.includes("_code_match_"))).toBe(
			false,
		);
		expect(foldSourceChecks([{ source: 0, ok: true, results }]).outcome).toBe(
			"passed",
		);
	});
});
