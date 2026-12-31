import { ProviderWatchCursorStatus } from "@senly/machines";
import { evm } from "@senly/provider/evm";
import {
	amountMatchKey,
	createChainAdapter,
	createEvmTwin,
	EVM_PROVIDER_ID,
	findEvmNetworkById,
	referenceMatchKey,
	solanaReference,
} from "@senly/provider/stablecoins";
import {
	Currency,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
} from "@senly/shared";
import { describe, expect, it, vi } from "vitest";

import { runWithClock } from "@/core/context/clock";
import { BALANCE_FUNDING_INTENT_KIND } from "@/core/customer-balance";
import type { AdapterContext } from "@/core/db/adapters/internal/adapter-context";
import { createBaseHelpers } from "@/core/db/adapters/internal/helpers/base";
import { createPaymentReceiptsMethods } from "@/core/db/adapters/internal/payment-receipts";
import { openPromptRound } from "@/core/payments/attempts/attempt-rounds";
import {
	allocateReservationOffset,
	isReservationGroupCrowded,
	isValidReservationOffset,
	summarizeGroupOffsets,
	validReservationOffsetCount,
} from "@/core/payments/attempts/offset-allocator";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import {
	attemptWindowAt,
	type AttemptWindowMs,
	matchKeyQuarantineMs,
	stablecoinWindowConfig,
	transferWindowMs,
} from "@/core/payments/attempts/windows";
import {
	type ChainFamily,
	type ObservedTransfer,
	type PaymentProviderAdapter,
	type StreamPosition,
	type TransferFact,
	transferReceiptKey,
} from "@/core/payments/contract";
import { bookDuplicateSuccess } from "@/core/payments/duplicate-success";
import { paymentReceiptStatusOf } from "@/core/payments/payment-receipt-state";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { isReceiptReviewableStatus } from "@/core/payments/receipt-review";
import { attemptRemainderJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptExpire,
	handleAttemptRemainder,
} from "@/core/queue/workers/neutral-payment-jobs";
import {
	handleObserve,
	handleReceiptVerify,
} from "@/core/queue/workers/neutral-receipts";
import {
	computeRefundableAmount,
	type PaymentIntentResponse,
	type RefundResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptInsert,
	PaymentAttemptMatchKeyInsert,
	PaymentAttemptMatchKeyRecord,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import { partialFake } from "@/test-support/partial-fake";
import { installCatalog } from "@/test-support/provider-scope";

const T0 = new Date("2026-11-27T12:00:00.000Z");

const fixedClock = (at: Date) => ({
	now: () => new Date(at.getTime()),
	testClockId: null,
});

const silentLogger = partialFake<PaymentContext["logger"]>({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

const baseRegistryNetwork = () => {
	const net = findEvmNetworkById("base");
	if (!net) throw new Error("base network missing from registry");
	return net;
};

interface TestAllocationRow {
	id: string;
	receipt_id?: string;
	payment_intent_id?: string;
	attempt_id?: string | null;
	amount?: number;
	currency?: string;
	[field: string]: string | number | boolean | Date | null | undefined;
}

interface TestLedgerRow {
	id: string;
	account?: string;
	direction?: string;
	amount?: number;
	currency?: string;
	[field: string]: string | number | boolean | Date | null | undefined;
}

interface TestReceiptRow {
	id: string;
	provider?: string;
	network?: string;
	asset_id?: string;
	asset_amount?: string;
	provider_transaction_id?: string;
	amount?: number;
	currency?: Currency;
	account?: string;
	payment_intent_id?: string | null;
	matched_invoice_id?: string | null;
	review_reason?: string | null;
	status?: string;
	status_changes?: { from: string; to: string; at: string }[];
	raw?: Record<string, string | number | boolean | null | undefined>;
	occurred_at?: Date;
	settled_at?: Date | null;
	settled_amount?: number | null;
	settled_currency?: string | null;
	created_at?: Date;
	updated_at?: Date;
}

type ReceiptUpdatePatch = Parameters<
	InternalAdapter["updatePaymentReceipt"]
>[1];

const applyReceiptPatch = (
	current: PaymentReceiptRecord,
	patch: ReceiptUpdatePatch,
): PaymentReceiptRecord => {
	const next: PaymentReceiptRecord = {
		...current,
		status:
			patch.status ?? (patch.payment_intent_id ? "SETTLED" : current.status),
		settled_at: patch.settled_at
			? Math.floor(patch.settled_at.getTime() / 1000)
			: current.settled_at,
	};
	if (patch.amount !== undefined) next.amount = patch.amount;
	if (patch.matched_invoice_id !== undefined) {
		next.matched_invoice_id = patch.matched_invoice_id;
	}
	if (patch.payment_intent_id !== undefined) {
		next.payment_intent_id = patch.payment_intent_id;
	}
	if (patch.transaction_record_id !== undefined) {
		next.transaction_record_id = patch.transaction_record_id;
	}
	if (patch.raw !== undefined) next.raw = patch.raw;
	if (patch.review_reason !== undefined) {
		next.review_reason = patch.review_reason;
	}
	return next;
};

type CursorKey = Parameters<InternalAdapter["advanceProviderWatchCursor"]>[0];

const createCursorStore = (initial: {
	provider: string;
	network: string;
	account: string;
	stream: string;
	order: bigint;
	updatedAt: Date;
}) => {
	let position: StreamPosition = {
		order: initial.order,
		token: initial.order.toString(),
	};
	let updatedAt = initial.updatedAt;
	return {
		setOrder: (order: bigint) => {
			position = { order, token: order.toString() };
		},
		findProviderWatchCursor: async () => ({
			id: "pwc_1",
			provider: initial.provider,
			network: initial.network,
			account: initial.account,
			stream: initial.stream,
			status: ProviderWatchCursorStatus.ACTIVE,
			position,
			created_at: T0,
			updated_at: updatedAt,
		}),
		advanceProviderWatchCursor: async (
			_key: CursorKey,
			next: StreamPosition,
		) => {
			position = next;
			updatedAt = new Date(updatedAt.getTime() + 1_000);
			return {
				id: "pwc_1",
				provider: initial.provider,
				network: initial.network,
				account: initial.account,
				stream: initial.stream,
				status: ProviderWatchCursorStatus.ACTIVE,
				position,
				created_at: T0,
				updated_at: updatedAt,
			};
		},
		failProviderWatchCursor: async (
			_key: CursorKey,
			fallback: StreamPosition,
		) => ({
			id: "pwc_1",
			provider: initial.provider,
			network: initial.network,
			account: initial.account,
			stream: initial.stream,
			status: ProviderWatchCursorStatus.FAILING,
			position: fallback,
			created_at: T0,
			updated_at: updatedAt,
		}),
	};
};

describe("reserved sub-cent suffix allocator (0001-9999, never ending in 0)", () => {
	it("exposes exactly 9,000 valid offsets for a 10,000-unit step and never returns one ending in 0", () => {
		const step = 10_000n;
		expect(validReservationOffsetCount(step)).toBe(9_000);
		expect(isValidReservationOffset(0n, step)).toBe(false);
		expect(isValidReservationOffset(10n, step)).toBe(false);
		expect(isValidReservationOffset(100n, step)).toBe(false);
		expect(isValidReservationOffset(1000n, step)).toBe(false);
		expect(isValidReservationOffset(9990n, step)).toBe(false);
		expect(isValidReservationOffset(10_000n, step)).toBe(false);
		expect(isValidReservationOffset(1n, step)).toBe(true);
		expect(isValidReservationOffset(9999n, step)).toBe(true);

		const reserved = new Set<bigint>();
		let invalidCount = 0;
		for (let i = 0; i < 9_000; i += 1) {
			const picked = allocateReservationOffset({
				step,
				reservedOffsets: reserved,
				randomInt: (max) => i % max,
			});
			if (
				picked === null ||
				picked < 1n ||
				picked > 9999n ||
				picked % 10n === 0n ||
				reserved.has(picked)
			) {
				invalidCount += 1;
				continue;
			}
			reserved.add(picked);
		}
		expect(invalidCount).toBe(0);
		expect(reserved.size).toBe(9_000);
		expect(
			allocateReservationOffset({ step, reservedOffsets: reserved }),
		).toBeNull();

		const recipient = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
		const assetId = baseRegistryNetwork().assets[0]!.id;
		const expectedBase = 7_750_000n;
		const reservedKeys = new Set(
			[...reserved].map((offset) =>
				amountMatchKey({ recipient, assetId, amount: expectedBase + offset }),
			),
		);
		const roundedAndTruncated = [
			7_750_000n,
			7_751_000n,
			7_750_100n,
			7_750_010n,
			7_759_990n,
		];
		for (const badAmount of roundedAndTruncated) {
			expect(
				reservedKeys.has(
					amountMatchKey({ recipient, assetId, amount: badAmount }),
				),
			).toBe(false);
		}
	}, 60_000);

	it("allocates least-recently-released suffix first and breaks ties at random", () => {
		const step = 30n;
		const allValid: bigint[] = [];
		for (let c = 1n; c < step; c += 1n) {
			if (c % 10n !== 0n) allValid.push(c);
		}
		const reserved = new Set(allValid.filter((c) => c > 3n));
		const rows: Pick<
			PaymentAttemptMatchKeyRecord,
			"offset" | "reserved" | "released_at"
		>[] = [
			{
				offset: 1n,
				reserved: false,
				released_at: new Date("2026-11-27T10:00:00Z"),
			},
			{
				offset: 2n,
				reserved: false,
				released_at: new Date("2026-11-27T09:00:00Z"),
			},
			{
				offset: 2n,
				reserved: false,
				released_at: new Date("2026-11-27T11:00:00Z"),
			},
			{
				offset: 3n,
				reserved: false,
				released_at: new Date("2026-11-27T10:00:00Z"),
			},
		];
		const summary = summarizeGroupOffsets(rows);
		expect(
			allocateReservationOffset({
				step,
				reservedOffsets: reserved,
				lastReleasedAtByOffset: summary.lastReleasedAtByOffset,
				randomInt: () => 0,
			}),
		).toBe(1n);
		expect(
			allocateReservationOffset({
				step,
				reservedOffsets: reserved,
				lastReleasedAtByOffset: summary.lastReleasedAtByOffset,
				randomInt: () => 1,
			}),
		).toBe(3n);

		reserved.add(1n);
		reserved.add(3n);
		expect(
			allocateReservationOffset({
				step,
				reservedOffsets: reserved,
				lastReleasedAtByOffset: summary.lastReleasedAtByOffset,
			}),
		).toBe(2n);
	});

	it("returns PAYMENT_RESERVATION_CAPACITY_EXHAUSTED with no attempt row when all 9,000 offsets are held, while one cent away succeeds", async () => {
		const registry = new ProviderRegistry().register(createEvmTwin());
		const storedMatchKeys: PaymentAttemptMatchKeyRecord[] = [];
		const createdAttempts: PaymentAttemptRecord[] = [];
		const baseAsset = baseRegistryNetwork().assets[0]!;
		const groupKeyFor = (stepAmount: bigint) =>
			`prg_${baseAsset.id}_${stepAmount.toString()}`;

		const fullGroupId = groupKeyFor(7_750_000n);
		for (let candidate = 1n; candidate < 10_000n; candidate += 1n) {
			if (candidate % 10n === 0n) continue;
			storedMatchKeys.push({
				id: `pamk_seed_${candidate.toString()}`,
				attempt_id: "pat_seed",
				provider: EVM_PROVIDER_ID,
				network: "base",
				match_key: `amt:seed:${baseAsset.id}:${(7_750_000n + candidate).toString()}`,
				group_id: fullGroupId,
				offset: candidate,
				active: true,
				reserved: true,
				released_at: null,
				quarantine_until: null,
				created_at: T0,
				updated_at: T0,
			});
		}
		expect(storedMatchKeys).toHaveLength(9_000);

		const internalAdapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			lockPaymentReservationGroup: async (group) => ({
				id: groupKeyFor(group.step_amount),
				provider: group.provider,
				network: group.network,
				account: group.account,
				asset_id: group.asset_id,
				step_amount: group.step_amount,
				created_at: T0,
			}),
			freePaymentAttemptMatchKeys: async () => 0,
			listReservedPaymentAttemptMatchKeysForGroup: async (groupId) =>
				storedMatchKeys.filter(
					(row) => row.group_id === groupId && row.reserved,
				),
			listPaymentAttemptMatchKeysForGroup: async (groupId) =>
				storedMatchKeys.filter((row) => row.group_id === groupId),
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
					created_at: T0,
					updated_at: T0,
				};
				storedMatchKeys.push(record);
				return record;
			},
			createPaymentAttempt: async (
				data: PaymentAttemptInsert,
				options?: { window?: AttemptWindowMs },
			) => {
				const window = options?.window
					? attemptWindowAt(T0, options.window)
					: null;
				const record = partialFake<PaymentAttemptRecord>({
					id: `pat_${createdAttempts.length + 1}`,
					payment_intent_id: data.payment_intent_id,
					provider: data.provider,
					network: data.network,
					flow: data.flow,
					account: data.account,
					asset_id: data.asset_id,
					asset_amount: data.asset_amount,
					asset_offset: data.asset_offset ?? 0n,
					asset_amount_received: 0n,
					expires_at: window?.expires_at ?? null,
					watch_until: window?.watch_until ?? null,
				});
				createdAttempts.push(record);
				return record;
			},
			findProviderNetworkHealth: async (provider, network) => ({
				provider,
				network,
				status: "healthy",
				code: null,
				checked_at: T0,
				healthy_since: T0,
				outage_started_at: null,
				updated_at: T0,
			}),
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});

		const confirmAmount = async (intentId: string, amount: number) => {
			const route = await resolveConfirm(
				{
					paymentRegistry: registry,
					internalAdapter,
					redis: partialFake<RedisClient>({ get: async () => "1" }),
				},
				{
					intent: { id: intentId, amount, currency: Currency.USD },
					paymentMethod: { type: "stablecoin", network: "base", asset: "USDC" },
				},
			);
			return openPromptRound(
				{ adapter: dbAdapter, internalAdapter, paymentRegistry: registry },
				{
					id: intentId,
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					amount,
					currency: Currency.USD,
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

		await expect(confirmAmount("pi_full_775", 775)).rejects.toMatchObject({
			errorCode: "PAYMENT_RESERVATION_CAPACITY_EXHAUSTED",
			statusCode: 503,
		});
		expect(createdAttempts).toHaveLength(0);

		const oneCentAway = await confirmAmount("pi_ok_776", 776);
		expect(createdAttempts).toHaveLength(1);
		expect(
			oneCentAway.asset_offset >= 1n && oneCentAway.asset_offset <= 9999n,
		).toBe(true);
		expect(oneCentAway.asset_offset % 10n).not.toBe(0n);
		expect(oneCentAway.asset_amount).toBe(
			7_760_000n + oneCentAway.asset_offset,
		);
	});
});

describe("core-computed stablecoin windows, high occupancy, and quarantine", () => {
	it("clamps the reservation setting, ignores a watch-grace setting, and enforces network minimum windows", () => {
		expect(stablecoinWindowConfig({})).toEqual({ reservationMs: 900_000 });
		expect(
			stablecoinWindowConfig({
				SENLY_STABLECOIN_RESERVATION_SECONDS: "10",
				SENLY_STABLECOIN_WATCH_GRACE_SECONDS: "10",
			}),
		).toEqual({ reservationMs: 300_000 });
		expect(
			stablecoinWindowConfig({
				SENLY_STABLECOIN_RESERVATION_SECONDS: "999999",
				SENLY_STABLECOIN_WATCH_GRACE_SECONDS: "999999",
			}),
		).toEqual({ reservationMs: 3_600_000 });

		const slowNetworkWindow = {
			expiresAfterMs: 900_000,
			minExpiresAfterMs: 1_200_000,
			watchGraceMs: 3_600_000,
			minWatchGraceMs: 1_800_000,
		};
		expect(
			transferWindowMs(slowNetworkWindow, false, { reservationMs: 300_000 }),
		).toEqual({
			expiresAfterMs: 1_200_000,
			watchAfterMs: 4_800_000,
		});
		expect(transferWindowMs(slowNetworkWindow, true)).toEqual({
			expiresAfterMs: 1_200_000,
			watchAfterMs: 3_000_000,
		});
	});

	it("switches to 300 s reservation and 600 s watch grace above 0.5 occupancy", async () => {
		expect(isReservationGroupCrowded(4_500, 10_000n)).toBe(false);
		expect(isReservationGroupCrowded(4_501, 10_000n)).toBe(true);

		const registry = new ProviderRegistry().register(createEvmTwin());
		const baseAsset = baseRegistryNetwork().assets[0]!;
		const storedMatchKeys: PaymentAttemptMatchKeyRecord[] = [];
		let count = 0;
		for (let c = 1n; c < 10_000n && count < 4_501; c += 1n) {
			if (c % 10n === 0n) continue;
			count += 1;
			storedMatchKeys.push({
				id: `pamk_crowd_${count}`,
				attempt_id: "pat_crowd",
				provider: EVM_PROVIDER_ID,
				network: "base",
				match_key: `amt:crowd:${baseAsset.id}:${(5_000_000n + c).toString()}`,
				group_id: "prg_crowd",
				offset: c,
				active: true,
				reserved: true,
				released_at: null,
				quarantine_until: null,
				created_at: T0,
				updated_at: T0,
			});
		}

		let capturedWindow: AttemptWindowMs | undefined;
		const internalAdapter = partialFake<InternalAdapter>({
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			lockPaymentReservationGroup: async (group) => ({
				id: "prg_crowd",
				...group,
				created_at: T0,
			}),
			freePaymentAttemptMatchKeys: async () => 0,
			listPaymentAttemptMatchKeysForGroup: async () => storedMatchKeys,
			createPaymentAttemptMatchKey: async (data) =>
				partialFake<PaymentAttemptMatchKeyRecord>({
					id: "pamk_new",
					...data,
					active: true,
					reserved: true,
				}),
			createPaymentAttempt: async (data, options) => {
				capturedWindow = options?.window;
				const window = options?.window
					? attemptWindowAt(T0, options.window)
					: null;
				return partialFake<PaymentAttemptRecord>({
					id: "pat_crowded_new",
					...data,
					expires_at: window?.expires_at ?? null,
					watch_until: window?.watch_until ?? null,
				});
			},
			findProviderNetworkHealth: async (provider, network) => ({
				provider,
				network,
				status: "healthy",
				code: null,
				checked_at: T0,
				healthy_since: T0,
				outage_started_at: null,
				updated_at: T0,
			}),
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});

		const route = await resolveConfirm(
			{
				paymentRegistry: registry,
				internalAdapter,
				redis: partialFake<RedisClient>({ get: async () => "1" }),
			},
			{
				intent: { id: "pi_crowded", amount: 500, currency: Currency.USD },
				paymentMethod: { type: "stablecoin", network: "base", asset: "USDC" },
			},
		);
		const attempt = await openPromptRound(
			{ adapter: dbAdapter, internalAdapter, paymentRegistry: registry },
			{
				id: "pi_crowded",
				status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				amount: 500,
				currency: Currency.USD,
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

		expect(capturedWindow).toEqual({
			expiresAfterMs: 300_000,
			watchAfterMs: 900_000,
		});
		expect(attempt.expires_at).toEqual(new Date(T0.getTime() + 300_000));
		expect(attempt.watch_until).toEqual(new Date(T0.getTime() + 900_000));
	});

	it("quarantines released keys for 120 s + network finality bound and matches no transfer during quarantine", async () => {
		const baseNet = baseRegistryNetwork();
		const asset = baseNet.assets[0]!;
		const receivingAccount = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
		const reservedAmount = 7_750_123n;
		const keyString = amountMatchKey({
			recipient: receivingAccount,
			assetId: asset.id,
			amount: reservedAmount,
		});
		const txHash = `0x${"aa".repeat(32)}`;
		const transfer: ObservedTransfer = {
			network: "base",
			assetId: asset.id,
			txId: txHash,
			eventIndex: 0,
			from: "0x1111111111111111111111111111111111111111",
			to: receivingAccount,
			amount: reservedAmount,
			references: [],
			blockRef: 20n,
			blockId: `0x${"bb".repeat(32)}`,
			blockTime: new Date(T0.getTime() + 5_000_000),
		};

		let scanTransfers: ObservedTransfer[] = [];
		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: {
				family: "evm",
				networks: () => [{ id: "base", sources: 1 }],
				canonicalAddress: (_n, v) => v.toLowerCase(),
				addressBody: (_n, v) => v,
				destinationProblem: () => null,
				canonicalTransaction: (_n, v) => v.toLowerCase(),
				simulatedAccount: () => receivingAccount,
				describePayment: (p) => ({
					type: "send_transfer",
					network: p.network,
					assetId: p.asset,
					recipient: p.recipient,
					amount: p.amount,
					paymentUri: null,
					reference: p.reference ?? null,
				}),
				finalHead: async () => ({
					position: "20",
					height: 20n,
					blockId: `0x${"bb".repeat(32)}`,
					blockTime: new Date(T0.getTime() + 5_000_000),
				}),
				scan: async () => ({
					transfers: scanTransfers,
					upToBlockId: `0x${"bb".repeat(32)}`,
					next: "20",
					nextHeight: 20n,
					nextTime: new Date(T0.getTime() + 5_000_000),
				}),
				lookup: async () => ({ status: "final", transfers: scanTransfers }),
				check: async () => [],
			},
			networks: [
				{
					network: baseNet,
					receivingAccount,
					assets: baseNet.assets,
					sources: 1,
				},
			],
		});

		const baseDesc = adapter.describe().networks[0]!;
		expect(matchKeyQuarantineMs(baseDesc)).toBe(120_000 + 960_000);

		const matchKeys: PaymentAttemptMatchKeyRecord[] = [
			{
				id: "pamk_q1",
				attempt_id: "pat_q1",
				provider: EVM_PROVIDER_ID,
				network: "base",
				match_key: keyString,
				group_id: "prg_q1",
				offset: 123n,
				active: true,
				reserved: true,
				released_at: null,
				quarantine_until: null,
				created_at: T0,
				updated_at: T0,
			},
		];
		const watchUntil = new Date(T0.getTime() + 4_500_000);
		const expireAt = new Date(watchUntil.getTime() + 200_000);
		let attemptRecord = partialFake<PaymentAttemptRecord>({
			id: "pat_q1",
			payment_intent_id: "pi_q1",
			provider: EVM_PROVIDER_ID,
			network: "base",
			account: receivingAccount,
			flow: "PAYER_TRANSFER",
			status: "STARTED",
			reference: "pi_q1",
			amount: 775,
			currency: Currency.USD,
			asset_id: asset.id,
			asset_amount: reservedAmount,
			asset_offset: 123n,
			asset_amount_received: 0n,
			raw: {},
			created_at: T0,
			expires_at: new Date(T0.getTime() + 900_000),
			watch_until: watchUntil,
		});
		let intentStatus: PaymentIntentStatus = PaymentIntentStatus.PROCESSING;
		const receipts = new Map<string, PaymentReceiptRecord>();
		const cursor = createCursorStore({
			provider: EVM_PROVIDER_ID,
			network: "base",
			account: receivingAccount,
			stream: "base",
			order: 19n,
			updatedAt: expireAt,
		});

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentAttempt: async (id) =>
				id === attemptRecord.id ? attemptRecord : null,
			findPaymentIntentById: async (id) =>
				id === "pi_q1"
					? partialFake<PaymentIntentResponse>({
							id: "pi_q1",
							status: intentStatus,
							amount: 775,
							currency: Currency.USD,
							test_clock_id: null,
						})
					: null,
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: cursor.findProviderWatchCursor,
			advanceProviderWatchCursor: cursor.advanceProviderWatchCursor,
			failProviderWatchCursor: cursor.failProviderWatchCursor,
			findPaymentReceiptsByReference: async () => [],
			lockPaymentIntent: async () => {},
			lockX402PaymentByIntent: async () => null,
			findX402PaymentByAttempt: async () => null,
			lockPaymentAttemptsForIntent: async () => [attemptRecord],
			updatePaymentAttemptStatusIfCurrent: async (_id, statuses, data) => {
				if (!statuses.includes(attemptRecord.status)) return null;
				attemptRecord = { ...attemptRecord, ...data };
				return attemptRecord;
			},
			updatePaymentIntentStatusIfCurrent: async (_id, statuses, data) => {
				if (!statuses.includes(intentStatus)) return null;
				intentStatus = data.status;
				return partialFake<PaymentIntentResponse>({
					id: "pi_q1",
					status: intentStatus,
					amount: 775,
					currency: Currency.USD,
				});
			},
			createEvent: async () => partialFake({ id: "evt_1" }),
			releasePaymentAttemptMatchKeys: async (attemptId, release) => {
				let changed = 0;
				for (const row of matchKeys) {
					if (row.attempt_id === attemptId && row.active) {
						row.active = false;
						row.released_at = release.released_at;
						row.quarantine_until = release.quarantine_until;
						changed += 1;
					}
				}
				return changed;
			},
			findHeldPaymentAttemptMatchKey: async (provider, network, key) =>
				matchKeys.find(
					(row) =>
						row.provider === provider &&
						row.network === network &&
						row.match_key === key &&
						row.active &&
						row.reserved,
				) ?? null,
			findProviderEventRecord: async () => null,
			createProviderEventRecord: async () => partialFake({ id: "per_1" }),
			createProviderCallback: async () => partialFake({ id: "cb_1" }),
			updateProviderCallback: async () => true,
			findPaymentReceiptByProviderTransactionId: async (
				provider,
				network,
				txId,
			) =>
				[...receipts.values()].find(
					(r) =>
						r.provider === provider &&
						r.network === network &&
						r.provider_transaction_id === txId,
				) ?? null,
			createPaymentReceipt: async (data) => {
				const rec = partialFake<PaymentReceiptRecord>({
					id: `rcpt_${receipts.size + 1}`,
					provider: data.provider,
					network: data.network,
					asset_id: data.asset_id,
					asset_amount: data.asset_amount,
					provider_transaction_id: data.provider_transaction_id,
					payment_reference: data.payment_reference,
					amount: data.amount,
					status: data.status ?? "UNMATCHED",
					payment_intent_id: null,
					matched_invoice_id: null,
					review_reason: data.review_reason ?? null,
					raw: data.raw,
				});
				receipts.set(rec.id, rec);
				return rec;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});
		const registry = new ProviderRegistry().register(adapter);
		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(expireAt), async () => {
			const expired = await handleAttemptExpire(
				{ attempt_id: "pat_q1", network: "base" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(expired.status).toBe("expired");
		});

		expect(matchKeys[0]!.active).toBe(false);
		expect(matchKeys[0]!.reserved).toBe(true);
		expect(matchKeys[0]!.quarantine_until).toEqual(
			new Date(expireAt.getTime() + 120_000 + 960_000),
		);

		scanTransfers = [transfer];
		const duringQuarantine = new Date(expireAt.getTime() + 60_000);
		await runWithClock(fixedClock(duringQuarantine), async () => {
			const observed = await handleObserve(
				{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(observed).toMatchObject({
				status: "advanced",
				summary: { recovered: 0, unmatched: 1 },
			});
		});

		const [storedReceipt] = [...receipts.values()];
		expect(storedReceipt?.payment_intent_id).toBeNull();
		expect(storedReceipt?.status).toBe("UNMATCHED");
		expect(intentStatus).toBe(PaymentIntentStatus.REQUIRES_CONFIRMATION);
	});
});

describe("part payments (HELD, remainder key, single capture, allocations, and expiry to USD balance)", () => {
	const createSolanaStyleAdapter = (input: {
		recipient: string;
		getTransfers: () => readonly ObservedTransfer[];
	}): PaymentProviderAdapter => {
		const solAsset = {
			id: "solana:mainnet/spl:usdc",
			symbol: "USDC" as const,
			address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
			canonicalAddress: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
			decimals: 6 as const,
			unit: "USD" as const,
			step: 10_000n,
			min: 1_000_000n,
			max_amount: 10_000_000_000n,
			high_value_from: 1_000_000_000n,
			reserveOffset: false,
			source: "test",
			checked: "2026-11-27",
		};
		const solNetwork = {
			id: "solana",
			slug: "solana",
			name: "Solana",
			family: "solana" as const,
			genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
			testnet: true,
			fee_asset: "SOL",
			expected_wait_seconds: { min: 2, max: 30 },
			explorer_name: "Solscan",
			explorer_tx_template: "https://solscan.io/tx/{tx}",
			public_rpc_hosts: [],
			request_budget: { requestsPerSecond: 10, burst: 20 },
			payment_uri_verified: false as const,
			high_value_from: 1_000_000_000n,
			stall_after_seconds: 180,
			tx_id_pattern: /^[1-9A-HJ-NP-Za-km-z]{64,88}$/,
			faucets: [],
			window: {
				expiresAfterMs: 900_000,
				minExpiresAfterMs: 300_000,
				watchGraceMs: 3_600_000,
				minWatchGraceMs: 600_000,
				finalityBoundMs: 30_000,
			},
			assets: [solAsset],
			source: "test",
			checked: "2026-11-27",
		};
		const family: ChainFamily = {
			family: "solana",
			networks: () => [{ id: "solana", sources: 1 }],
			canonicalAddress: (_n, v) => v,
			addressBody: (_n, v) => v,
			destinationProblem: () => null,
			canonicalTransaction: (_n, v) => v,
			simulatedAccount: () => input.recipient,
			reference: (entropy) =>
				`solref_${Buffer.from(entropy).toString("hex").slice(0, 16)}`,
			describePayment: (p) => ({
				type: "send_transfer",
				network: p.network,
				assetId: p.asset,
				recipient: p.recipient,
				amount: p.amount,
				paymentUri: null,
				reference: p.reference ?? null,
			}),
			finalHead: async () => ({
				position: "50",
				height: 50n,
				blockId: "slot_50",
				blockTime: T0,
			}),
			scan: async () => ({
				transfers: input.getTransfers(),
				upToBlockId: "slot_50",
				next: "50",
				nextHeight: 50n,
				nextTime: T0,
			}),
			lookup: async ({ txId }) => {
				const matching = input.getTransfers().filter((t) => t.txId === txId);
				return matching.length > 0
					? { status: "final", transfers: matching }
					: { status: "not_found" };
			},
			check: async () => [],
		};
		return createChainAdapter({
			id: "SOLANA",
			family,
			networks: [
				{
					network: solNetwork,
					receivingAccount: input.recipient,
					assets: [solAsset],
					sources: 1,
				},
			],
		});
	};

	it.each([
		{
			label: "a USD 5.00 transfer against a USD 7.75 Solana-style attempt",
			cents: 775,
			partCents: 500,
			solRef: "solref_abcd1234",
		},
		{
			label:
				"a USD 10.30 exchange withdrawal against a USD 10.35 attempt bound by the Solana family's entropy reference",
			cents: 1035,
			partCents: 1030,
			solRef: solanaReference(new Uint8Array(16).fill(42)),
		},
		{
			label:
				"a USD 4.00 transfer toward USD 10.00 when the second recheck fails to queue",
			cents: 1000,
			partCents: 400,
			solRef: "solref_restored",
			interrupted: true,
		},
	])(
		"holds $label, reserves remainder via attempt-remainder, and settles both receipts in one capture",
		async ({ cents, partCents, solRef, interrupted }) => {
			const recipient = "MerchantSolAddr1111111111111111111111111111";
			const assetId = "solana:mainnet/spl:usdc";
			const assetAmount = BigInt(cents) * 10_000n;
			const partAmount = BigInt(partCents) * 10_000n;
			let currentTransfers: ObservedTransfer[] = [];
			const adapter = createSolanaStyleAdapter({
				recipient,
				getTransfers: () => currentTransfers,
			});
			const registry = new ProviderRegistry().register(adapter);

			const matchKeys: PaymentAttemptMatchKeyRecord[] = [
				{
					id: "pamk_sol_ref",
					attempt_id: "pat_sol_1",
					provider: "SOLANA",
					network: "solana",
					match_key: referenceMatchKey({
						recipient,
						assetId,
						reference: solRef,
					}),
					group_id: null,
					offset: null,
					active: true,
					reserved: true,
					released_at: null,
					quarantine_until: null,
					created_at: T0,
					updated_at: T0,
				},
			];
			let attemptRecord = partialFake<PaymentAttemptRecord>({
				id: "pat_sol_1",
				payment_intent_id: "pi_sol_1",
				provider: "SOLANA",
				network: "solana",
				account: recipient,
				flow: "PAYER_TRANSFER",
				status: "STARTED",
				reference: "pi_sol_1",
				amount: cents,
				currency: Currency.USD,
				asset_id: assetId,
				asset_symbol: "USDC",
				asset_decimals: 6,
				asset_unit: Currency.USD,
				asset_amount: assetAmount,
				asset_offset: 0n,
				asset_amount_received: 0n,
				next_action: {
					type: "send_transfer",
					network: "solana",
					asset_id: assetId,
					recipient,
					amount: assetAmount.toString(),
					payment_uri: null,
					reference: solRef,
					expires_at: Math.floor((T0.getTime() + 900_000) / 1000),
				},
				raw: {},
				created_at: T0,
				expires_at: new Date(T0.getTime() + 900_000),
				watch_until: new Date(T0.getTime() + 4_500_000),
			});
			let intentRecord = partialFake<PaymentIntentResponse>({
				id: "pi_sol_1",
				customer_id: "cus_sol_1",
				status: PaymentIntentStatus.PROCESSING,
				amount: cents,
				currency: Currency.USD,
				invoice_id: null,
				metadata: {},
				test_clock_id: null,
			});
			const receipts = new Map<string, PaymentReceiptRecord>();
			const allocations: TestAllocationRow[] = [];
			const ledgerEntries: TestLedgerRow[] = [];
			const queuedJobs: {
				name: string;
				data: PaymentJobData;
				opts?: {
					jobId?: string;
					deduplication?: { id: string; keepLastIfActive?: boolean };
				};
			}[] = [];
			let interrupt = interrupted;
			const mockQueues = partialFake<InternalQueues>({
				payment: partialFake({
					getJobState: async (id: string) =>
						queuedJobs.some((job) => job.opts?.jobId === id)
							? "delayed"
							: "unknown",
					add: vi.fn(
						async (
							name: string,
							data: PaymentJobData,
							opts?: {
								jobId?: string;
								deduplication?: { id: string; keepLastIfActive?: boolean };
							},
						) => {
							if (
								interrupt &&
								data.type === "receipt_recheck" &&
								queuedJobs.some((job) => job.data.type === "receipt_recheck")
							) {
								interrupt = false;
								throw new Error("second recheck unavailable");
							}
							queuedJobs.push({ name, data, opts });
							return partialFake({});
						},
					),
				}),
			});

			const toDbReceiptRow = (rec: PaymentReceiptRecord) => ({
				...rec,
				occurred_at: new Date(
					(rec.occurred_at ?? Math.floor(T0.getTime() / 1000)) * 1000,
				),
				settled_at:
					rec.settled_at !== null ? new Date(rec.settled_at * 1000) : null,
			});
			const dbAdapter: DBAdapter = partialFake<DBAdapter>({
				transaction: async (fn) => fn(dbAdapter),
				findOne: async ({ model, where }) => {
					if (model === "payment_receipt_allocations") {
						return (
							allocations.find((row) =>
								where.every((w) => row[w.field] === w.value),
							) ?? null
						);
					}
					if (model === "payment_receipts") {
						const id = where.find((w) => w.field === "id")?.value;
						const found = receipts.get(String(id));
						return found ? toDbReceiptRow(found) : null;
					}
					return null;
				},
				findMany: async ({ model }) => {
					if (model === "payment_attempts") return [attemptRecord];
					if (model === "payment_receipts") {
						return [...receipts.values()].map(toDbReceiptRow);
					}
					if (model === "ledger_entries") return ledgerEntries;
					return [];
				},
				create: async ({ model, data }) => {
					const fields = new Map(Object.entries(data));
					if (model === "payment_receipt_allocations") {
						const row: TestAllocationRow = {
							id: `alloc_${allocations.length + 1}`,
							receipt_id: String(fields.get("receipt_id") ?? ""),
							payment_intent_id: String(fields.get("payment_intent_id") ?? ""),
							amount: Number(fields.get("amount") ?? 0),
							currency: String(fields.get("currency") ?? ""),
						};
						allocations.push(row);
						return row;
					}
					if (model === "ledger_entries") {
						const row: TestLedgerRow = {
							id: `le_${ledgerEntries.length + 1}`,
							account: String(fields.get("account") ?? ""),
							direction: String(fields.get("direction") ?? ""),
							amount: Number(fields.get("amount") ?? 0),
							currency: String(fields.get("currency") ?? ""),
						};
						ledgerEntries.push(row);
						return row;
					}
					return data;
				},
				update: async ({ model, update }) => {
					if (model === "payment_receipts") return update;
					return null;
				},
			});

			const cursor = createCursorStore({
				provider: "SOLANA",
				network: "solana",
				account: recipient,
				stream: "solana",
				order: 40n,
				updatedAt: T0,
			});
			const internalAdapter = partialFake<InternalAdapter>({
				listUnverifiedPaymentReceipts: async () => [],
				findProviderWatchCursor: cursor.findProviderWatchCursor,
				advanceProviderWatchCursor: cursor.advanceProviderWatchCursor,
				failProviderWatchCursor: cursor.failProviderWatchCursor,
				findProviderEventRecord: async () => null,
				createProviderEventRecord: async () => partialFake({ id: "per_sol" }),
				createProviderCallback: async () => partialFake({ id: "cb_sol" }),
				updateProviderCallback: async () => true,
				findHeldPaymentAttemptMatchKey: async (provider, network, key) =>
					matchKeys.find(
						(row) =>
							row.provider === provider &&
							row.network === network &&
							row.match_key === key &&
							row.active &&
							row.reserved,
					) ?? null,
				listPaymentAttemptMatchKeysForAttempt: async (attemptId) =>
					matchKeys.filter(
						(row) =>
							row.attempt_id === attemptId ||
							row.attempt_id === `pat_${attemptId}`,
					),
				lockPaymentReservationGroup: async (group) => ({
					id: `prg_${group.step_amount.toString()}`,
					...group,
					created_at: T0,
				}),
				freePaymentAttemptMatchKeys: async () => 0,
				listPaymentAttemptMatchKeysForGroup: async (groupId) =>
					matchKeys.filter((row) => row.group_id === groupId),
				createPaymentAttemptMatchKey: async (data) => {
					const rec: PaymentAttemptMatchKeyRecord = {
						id: `pamk_${matchKeys.length + 1}`,
						attempt_id: data.attempt_id.startsWith("pat_")
							? data.attempt_id
							: `pat_${data.attempt_id}`,
						provider: data.provider,
						network: data.network,
						match_key: data.match_key,
						group_id: data.group_id ?? null,
						offset: data.offset ?? null,
						active: true,
						reserved: true,
						released_at: null,
						quarantine_until: null,
						created_at: T0,
						updated_at: T0,
					};
					matchKeys.push(rec);
					return rec;
				},
				findPaymentAttempt: async (id) =>
					id === attemptRecord.id || `pat_${id}` === attemptRecord.id
						? attemptRecord
						: null,
				findLatestPaymentAttempts: async () =>
					new Map([["pi_sol_1", attemptRecord]]),
				findPaymentIntentPayer: async () => ({
					phone_number: null,
					provider: "SOLANA",
				}),
				listPaymentAttemptsForIntent: async () => [attemptRecord],
				lockPaymentAttemptsForIntent: async () => [attemptRecord],
				lockCustomer: async () => {},
				lockPaymentIntent: async () => {},
				lockX402PaymentByIntent: async () => null,
				findX402PaymentByAttempt: async () => null,
				findPaymentIntentById: async (id) =>
					id === "pi_sol_1" ? intentRecord : null,
				findCheckoutSessionByPaymentIntentId: async () => null,
				findTransactionsByPaymentIntent: async () => [],
				setPaymentIntentLatestAttempt: async () => {},
				updatePaymentAttemptStatusIfCurrent: async (_id, statuses, data) => {
					if (!statuses.includes(attemptRecord.status)) return null;
					attemptRecord = { ...attemptRecord, ...data };
					return attemptRecord;
				},
				updatePaymentIntentStatusIfCurrent: async (_id, statuses, data) => {
					if (!statuses.includes(intentRecord.status)) return null;
					intentRecord = { ...intentRecord, status: data.status };
					return intentRecord;
				},
				createEvent: async () => partialFake({ id: "evt_sol" }),
				findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
				findPaymentReceiptByProviderTransactionId: async (
					provider,
					network,
					txId,
				) =>
					[...receipts.values()].find(
						(r) =>
							r.provider === provider &&
							r.network === network &&
							r.provider_transaction_id === txId,
					) ?? null,
				createPaymentReceipt: async (data) => {
					const rec = partialFake<PaymentReceiptRecord>({
						id: `rcpt_sol_${receipts.size + 1}`,
						payer_identifier: data.payer_identifier,
						provider: data.provider,
						network: data.network,
						asset_id: data.asset_id,
						asset_amount: data.asset_amount,
						provider_transaction_id: data.provider_transaction_id,
						payment_reference: data.payment_reference,
						amount: data.amount,
						status: data.status ?? "UNMATCHED",
						payment_intent_id: null,
						matched_invoice_id: null,
						review_reason: data.review_reason ?? null,
						account: data.account,
						raw: data.raw,
						occurred_at: data.occurred_at,
						settled_at: null,
					});
					receipts.set(rec.id, rec);
					return rec;
				},
				updatePaymentReceipt: async (id, patch) => {
					const next = applyReceiptPatch(receipts.get(id)!, patch);
					receipts.set(id, next);
					return next;
				},
			});

			const context = partialFake<PaymentContext>({
				paymentRegistry: registry,
				internalAdapter,
				adapter: dbAdapter,
				logger: silentLogger,
				options: partialFake({}),
				version: "2026-11-26",
			});

			currentTransfers = [
				{
					network: "solana",
					assetId,
					txId: "sol_tx_part_1",
					eventIndex: 0,
					from: "BuyerSolWallet11111111111111111111111111111",
					to: recipient,
					amount: partAmount,
					references: [solRef],
					blockRef: 45n,
					blockId: "slot_45",
					blockTime: T0,
				},
			];

			await runWithClock(fixedClock(T0), async () => {
				await handleObserve(
					{ provider: "SOLANA", stream: "solana", network: "solana" },
					{
						context,
						adapter: dbAdapter,
						internalAdapter,
						queues: mockQueues,
						apiVersion: "2026-11-26",
					},
				);
			});

			const firstReceipt = [...receipts.values()][0]!;
			expect(firstReceipt.status).toBe("HELD");
			expect(firstReceipt.amount).toBe(partCents);
			expect(intentRecord.status).toBe(PaymentIntentStatus.PROCESSING);
			expect(attemptRecord.asset_amount_received).toBe(partAmount);
			expect(queuedJobs).toHaveLength(1);
			expect(queuedJobs[0]!.opts).toMatchObject({
				deduplication: {
					id: attemptRemainderJobId("pat_sol_1"),
					keepLastIfActive: true,
				},
			});

			const remainderResult = await runWithClock(fixedClock(T0), () =>
				handleAttemptRemainder(
					{ attempt_id: "pat_sol_1", network: "solana" },
					{
						context,
						adapter: dbAdapter,
						internalAdapter,
						apiVersion: "2026-11-26",
					},
				),
			);
			expect(remainderResult.status).toBe("reserved");
			if (remainderResult.status !== "reserved") {
				throw new Error("expected reserved remainder");
			}
			expect(
				remainderResult.offset >= 1n && remainderResult.offset <= 9999n,
			).toBe(true);
			expect(remainderResult.offset % 10n).not.toBe(0n);
			expect(remainderResult.amount).toBe(
				assetAmount - partAmount + remainderResult.offset,
			);
			expect(remainderResult.matchKey).toBe(
				amountMatchKey({
					recipient,
					assetId,
					amount: remainderResult.amount,
				}),
			);
			expect(attemptRecord.next_action).toMatchObject({
				type: "send_transfer",
				amount: remainderResult.amount.toString(),
				reference: solRef,
			});

			cursor.setOrder(45n);
			currentTransfers = [
				{
					network: "solana",
					assetId,
					txId: "sol_tx_topup_2",
					eventIndex: 0,
					from: "BuyerSolWallet11111111111111111111111111111",
					to: recipient,
					amount: remainderResult.amount,
					references: [],
					blockRef: 48n,
					blockId: "slot_48",
					blockTime: new Date(T0.getTime() + 60_000),
				},
			];

			const observeTopup = (lag = 0) =>
				runWithClock(fixedClock(new Date(T0.getTime() + 60_000 + lag)), () =>
					handleObserve(
						{ provider: "SOLANA", stream: "solana", network: "solana" },
						{
							context,
							adapter: dbAdapter,
							internalAdapter,
							queues: mockQueues,
							apiVersion: "2026-11-26",
						},
					),
				);
			if (interrupted) {
				expect(await observeTopup()).toMatchObject({
					status: "failed",
					stage: "store",
				});
				expect(intentRecord.status).toBe(PaymentIntentStatus.SUCCEEDED);
			}
			expect(await observeTopup(interrupted ? 7_200_000 : 0)).toMatchObject({
				status: "advanced",
				summary: { recovered: interrupted ? 0 : 1, errors: 0 },
			});

			expect(intentRecord.status).toBe(PaymentIntentStatus.SUCCEEDED);
			expect(attemptRecord.status).toBe("SUCCEEDED");
			const allReceipts = [...receipts.values()];
			expect(allReceipts).toHaveLength(2);
			expect(allReceipts.every((r) => r.status === "SETTLED")).toBe(true);
			const rechecks = queuedJobs.filter(
				(job) => job.data.type === "receipt_recheck",
			);
			expect(rechecks).toHaveLength(2);
			for (const receipt of allReceipts) {
				expect(rechecks).toContainEqual(
					expect.objectContaining({
						data: {
							type: "receipt_recheck",
							data: { receipt_id: receipt.id, network: "solana" },
						},
						opts: expect.objectContaining({
							delay:
								interrupted && receipt === allReceipts[1]
									? 79_200_000
									: 86_400_000,
						}),
					}),
				);
			}

			const captureDebits = ledgerEntries.filter(
				(e) =>
					e.account === LedgerAccount.PROVIDER_CLEARING &&
					e.direction === LedgerDirection.DEBIT,
			);
			expect(captureDebits).toHaveLength(1);
			expect(captureDebits[0]!.amount).toBe(cents);

			expect(allocations).toHaveLength(2);
			expect(allocations.map((a) => a.amount)).toEqual([
				partCents,
				cents - partCents,
			]);
			expect(allocations.reduce((sum, a) => sum + Number(a.amount), 0)).toBe(
				cents,
			);
			expect(new Set(allocations.map((a) => a.receipt_id))).toEqual(
				new Set([allReceipts[0]!.id, allReceipts[1]!.id]),
			);
		},
	);

	it("keeps held part payment whole cents as USD balance through a balance-funding intent when the live attempt expires", async () => {
		const recipient = "MerchantSolAddr2222222222222222222222222222";
		const assetId = "solana:mainnet/spl:usdc";
		const adapter = createSolanaStyleAdapter({
			recipient,
			getTransfers: () => [],
		});
		const registry = new ProviderRegistry().register(adapter);

		const watchUntil = new Date(T0.getTime() + 4_500_000);
		const expireAt = new Date(watchUntil.getTime() + 200_000);
		const heldReceipt = partialFake<PaymentReceiptRecord>({
			id: "rcpt_held_exp_1",
			provider: "SOLANA",
			network: "solana",
			asset_id: assetId,
			asset_amount: "5001234",
			provider_transaction_id: "sol_tx_short_1:0",
			payment_reference: "ref:sol_exp",
			amount: 500,
			status: "HELD",
			payment_intent_id: null,
			matched_invoice_id: null,
			account: recipient,
			occurred_at: Math.floor(T0.getTime() / 1000),
			settled_at: null,
			raw: { held_for_attempt_id: "pat_sol_exp" },
		});
		const receipts = new Map<string, PaymentReceiptRecord>([
			[heldReceipt.id, heldReceipt],
		]);
		let attemptRecord = partialFake<PaymentAttemptRecord>({
			id: "pat_sol_exp",
			payment_intent_id: "pi_sol_exp",
			provider: "SOLANA",
			network: "solana",
			account: recipient,
			flow: "PAYER_TRANSFER",
			status: "STARTED",
			reference: "pi_sol_exp",
			amount: 775,
			currency: Currency.USD,
			asset_id: assetId,
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_unit: Currency.USD,
			asset_amount: 7_750_000n,
			asset_offset: 0n,
			asset_amount_received: 5_001_234n,
			raw: { held_receipt_ids: [heldReceipt.id] },
			created_at: T0,
			expires_at: new Date(T0.getTime() + 900_000),
			watch_until: watchUntil,
		});
		const intents = new Map<string, PaymentIntentResponse>([
			[
				"pi_sol_exp",
				partialFake<PaymentIntentResponse>({
					id: "pi_sol_exp",
					customer_id: "cus_exp_usd",
					status: PaymentIntentStatus.PROCESSING,
					amount: 775,
					currency: Currency.USD,
					invoice_id: null,
					metadata: {},
					test_clock_id: null,
				}),
			],
		]);
		const balanceRows = new Map<string, number>();
		const allocations: TestAllocationRow[] = [];
		const releasedCalls: { attemptId: string; quarantineUntil: Date }[] = [];
		const cursor = createCursorStore({
			provider: "SOLANA",
			network: "solana",
			account: recipient,
			stream: "solana",
			order: 50n,
			updatedAt: expireAt,
		});

		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
			findMany: async ({ model, where }) => {
				if (model === "payment_receipts") {
					const id = where?.find((w) => w.field === "id")?.value;
					const statusFilter = where?.find((w) => w.field === "status")?.value;
					if (statusFilter === "DETECTED") return [];
					const found = receipts.get(String(id));
					return found
						? [
								{
									...found,
									occurred_at: new Date(
										(found.occurred_at ?? Math.floor(T0.getTime() / 1000)) *
											1000,
									),
								},
							]
						: [];
				}
				if (model === "customers") {
					return [{ id: "cus_exp_usd", balance: 0 }];
				}
				if (model === "customer_balances") {
					const currency = String(
						where?.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const balance = balanceRows.get(currency);
					return balance === undefined
						? []
						: [
								{
									id: `cb_${currency}`,
									customer_id: "cus_exp_usd",
									currency,
									balance,
								},
							];
				}
				return [];
			},
			findOne: async ({ model, where }) => {
				if (model === "payment_receipt_allocations") {
					return (
						allocations.find((row) =>
							where.every((w) => row[w.field] === w.value),
						) ?? null
					);
				}
				if (model === "payment_receipts") {
					const id = where.find((w) => w.field === "id")?.value;
					return receipts.get(String(id)) ?? null;
				}
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const balance = balanceRows.get(currency);
					return balance === undefined
						? null
						: {
								id: `cb_${currency}`,
								customer_id: "cus_exp_usd",
								currency,
								balance,
							};
				}
				if (model === "customer_balance_transactions") return null;
				if (model === "ledger_entries") return null;
				return null;
			},
			create: async ({ model, data }) => {
				const fields = new Map(Object.entries(data));
				if (model === "payment_receipt_allocations") {
					const row: TestAllocationRow = {
						id: `alloc_${allocations.length + 1}`,
						receipt_id: String(fields.get("receipt_id") ?? ""),
						payment_intent_id: String(fields.get("payment_intent_id") ?? ""),
						amount: Number(fields.get("amount") ?? 0),
						currency: String(fields.get("currency") ?? ""),
					};
					allocations.push(row);
					return row;
				}
				if (model === "customer_balances") {
					const currency = String(fields.get("currency") ?? Currency.USD);
					const balance = Number(fields.get("balance") ?? 0);
					balanceRows.set(currency, balance);
					return { id: `cb_${currency}`, currency, balance };
				}
				return { id: `${model}_1`, ...data };
			},
			increment: async ({ model, where, by }) => {
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const cur = balanceRows.get(currency);
					if (cur === undefined) return null;
					const next = cur + by;
					balanceRows.set(currency, next);
					return next;
				}
				return null;
			},
			update: async ({ model, where, update }) => {
				const fields = new Map(Object.entries(update));
				if (model === "customers") {
					return { id: "cus_exp_usd", balance: 0, ...update };
				}
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const balance = Number(fields.get("balance") ?? 0);
					balanceRows.set(currency, balance);
					return { id: `cb_${currency}`, currency, balance };
				}
				return update;
			},
		});

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentAttempt: async (id) =>
				id === attemptRecord.id ? attemptRecord : null,
			findPaymentIntentById: async (id) => intents.get(id) ?? null,
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: cursor.findProviderWatchCursor,
			findPaymentReceiptsByReference: async () => [],
			findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
			lockPaymentIntent: async () => {},
			lockX402PaymentByIntent: async () => null,
			findX402PaymentByAttempt: async () => null,
			lockPaymentAttemptsForIntent: async (intentId) =>
				intentId === "pi_sol_exp" ? [attemptRecord] : [],
			findPaymentIntentLatestAttemptId: async () => null,
			findPaymentAttemptByProviderReference: async () => null,
			createPaymentIntent: async (data) => {
				const id = `pi_bf_held_${intents.size}`;
				const created = partialFake<PaymentIntentResponse>({
					id,
					customer_id: data.customer_id,
					amount: data.amount,
					currency: data.currency,
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					metadata: data.metadata ?? {},
					test_clock_id: null,
				});
				intents.set(id, created);
				return created;
			},
			createPaymentAttempt: async (data) =>
				partialFake<PaymentAttemptRecord>({
					id: `pat_bf_${intents.size}`,
					...data,
					status: data.status ?? "SUCCEEDED",
				}),
			createTransaction: async (data) => ({
				id: `txn_bf_${intents.size}`,
				customer_id: data.customer_id,
				payment_intent_id: data.payment_intent_id,
				amount: data.amount,
				type: data.type,
				status: data.status,
				payment_provider: data.provider,
				provider_reference: data.provider_reference,
				description: data.description,
			}),
			updatePaymentAttemptStatusIfCurrent: async (id, statuses, data) => {
				if (
					id !== attemptRecord.id ||
					!statuses.includes(attemptRecord.status)
				) {
					return null;
				}
				attemptRecord = { ...attemptRecord, ...data };
				return attemptRecord;
			},
			updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
				const cur = intents.get(id);
				if (!cur || !statuses.includes(cur.status)) return null;
				const next = { ...cur, status: data.status };
				intents.set(id, next);
				return next;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
			releasePaymentAttemptMatchKeys: async (attemptId, release) => {
				releasedCalls.push({
					attemptId,
					quarantineUntil: release.quarantine_until,
				});
				return 1;
			},
			createEvent: async () => partialFake({ id: "evt_exp" }),
			createAuditLog: async () => partialFake({}),
		});

		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(expireAt), async () => {
			const result = await handleAttemptExpire(
				{ attempt_id: "pat_sol_exp", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(result.status).toBe("expired");
		});

		expect(attemptRecord.status).toBe("FAILED");
		expect(intents.get("pi_sol_exp")?.status).toBe(
			PaymentIntentStatus.REQUIRES_CONFIRMATION,
		);
		const fundingIntent = [...intents.values()].find(
			(i) => i.id !== "pi_sol_exp",
		);
		expect(fundingIntent).toMatchObject({
			amount: 500,
			currency: Currency.USD,
			status: PaymentIntentStatus.SUCCEEDED,
			metadata: expect.objectContaining({
				kind: BALANCE_FUNDING_INTENT_KIND,
				expired_payment_intent_id: "pi_sol_exp",
			}),
		});
		expect(balanceRows.get(Currency.USD)).toBe(500);
		expect(receipts.get(heldReceipt.id)?.status).toBe("SETTLED");
		expect(receipts.get(heldReceipt.id)?.payment_intent_id).toBe(
			fundingIntent?.id,
		);
		expect(allocations).toHaveLength(1);
		expect(allocations[0]).toMatchObject({
			receipt_id: heldReceipt.id,
			amount: 500,
			currency: Currency.USD,
		});
		expect(releasedCalls).toEqual([
			{
				attemptId: "pat_sol_exp",
				quarantineUntil: new Date(expireAt.getTime() + 120_000 + 30_000),
			},
		]);

		await runWithClock(fixedClock(expireAt), async () => {
			const replay = await handleAttemptExpire(
				{ attempt_id: "pat_sol_exp", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(replay.status).toBe("expired");
		});
		expect(balanceRows.get(Currency.USD)).toBe(500);
		expect(intents.size).toBe(2);
		expect(allocations).toHaveLength(1);
	});

	it("credits stranded HELD receipts on retry after attempt already transitioned to FAILED and holds expiry on DETECTED match-key receipts", async () => {
		const recipient = "MerchantSolAddr3333333333333333333333333333";
		const assetId = "solana:mainnet/spl:usdc";
		const adapter = createSolanaStyleAdapter({
			recipient,
			getTransfers: () => [],
		});
		const registry = new ProviderRegistry().register(adapter);
		const watchUntil = new Date(T0.getTime() + 4_500_000);
		const expireAt = new Date(watchUntil.getTime() + 200_000);
		const heldReceipt = partialFake<PaymentReceiptRecord>({
			id: "rcpt_held_retry_1",
			provider: "SOLANA",
			network: "solana",
			asset_id: assetId,
			asset_amount: "3000000",
			provider_transaction_id: "sol_tx_retry_1:0",
			payment_reference: "ref:sol_retry",
			amount: 300,
			status: "HELD",
			payment_intent_id: null,
			matched_invoice_id: null,
			account: recipient,
			occurred_at: Math.floor(T0.getTime() / 1000),
			settled_at: null,
			raw: { held_for_attempt_id: "pat_sol_retry" },
		});
		const receipts = new Map<string, PaymentReceiptRecord>([
			[heldReceipt.id, heldReceipt],
		]);
		let detectedPendingReceipt = true;
		const attemptRecord = partialFake<PaymentAttemptRecord>({
			id: "pat_sol_retry",
			payment_intent_id: "pi_sol_retry",
			provider: "SOLANA",
			network: "solana",
			account: recipient,
			flow: "PAYER_TRANSFER",
			status: "FAILED",
			reference: "pi_sol_retry",
			amount: 775,
			currency: Currency.USD,
			asset_id: assetId,
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_unit: Currency.USD,
			asset_amount: 7_750_000n,
			asset_offset: 0n,
			asset_amount_received: 3_000_000n,
			raw: { held_receipt_ids: [heldReceipt.id] },
			created_at: T0,
			expires_at: new Date(T0.getTime() + 900_000),
			watch_until: watchUntil,
		});
		const intents = new Map<string, PaymentIntentResponse>([
			[
				"pi_sol_retry",
				partialFake<PaymentIntentResponse>({
					id: "pi_sol_retry",
					customer_id: "cus_retry_usd",
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					amount: 775,
					currency: Currency.USD,
					invoice_id: null,
					metadata: {},
					test_clock_id: null,
				}),
			],
		]);
		const balanceRows = new Map<string, number>();
		const allocations: TestAllocationRow[] = [];
		const cursor = createCursorStore({
			provider: "SOLANA",
			network: "solana",
			account: recipient,
			stream: "solana",
			order: 50n,
			updatedAt: expireAt,
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
			findMany: async ({ model, where }) => {
				if (model === "payment_receipts") {
					const statusFilter = where?.find((w) => w.field === "status")?.value;
					if (statusFilter === "DETECTED") {
						return detectedPendingReceipt
							? [{ id: "rcpt_detected_1", status: "DETECTED" }]
							: [];
					}
					const id = where?.find((w) => w.field === "id")?.value;
					const found = receipts.get(String(id));
					return found
						? [
								{
									...found,
									occurred_at: new Date(
										(found.occurred_at ?? Math.floor(T0.getTime() / 1000)) *
											1000,
									),
								},
							]
						: [];
				}
				if (model === "customers") {
					return [{ id: "cus_retry_usd", balance: 0 }];
				}
				if (model === "customer_balances") {
					const currency = String(
						where?.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const balance = balanceRows.get(currency);
					return balance === undefined
						? []
						: [
								{
									id: `cb_${currency}`,
									customer_id: "cus_retry_usd",
									currency,
									balance,
								},
							];
				}
				return [];
			},
			findOne: async ({ model, where }) => {
				if (model === "payment_receipt_allocations") {
					return (
						allocations.find((row) =>
							where.every((w) => row[w.field] === w.value),
						) ?? null
					);
				}
				return null;
			},
			create: async ({ model, data }) => {
				const fields = new Map(Object.entries(data));
				if (model === "payment_receipt_allocations") {
					const row: TestAllocationRow = {
						id: `alloc_${allocations.length + 1}`,
						receipt_id: String(fields.get("receipt_id") ?? ""),
						payment_intent_id: String(fields.get("payment_intent_id") ?? ""),
						amount: Number(fields.get("amount") ?? 0),
						currency: String(fields.get("currency") ?? ""),
					};
					allocations.push(row);
					return row;
				}
				if (model === "customer_balances") {
					const currency = String(fields.get("currency") ?? Currency.USD);
					const balance = Number(fields.get("balance") ?? 0);
					balanceRows.set(currency, balance);
					return { id: `cb_${currency}`, currency, balance };
				}
				return { id: `${model}_1`, ...data };
			},
			increment: async ({ model, where, by }) => {
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.USD,
					);
					const cur = balanceRows.get(currency);
					if (cur === undefined) return null;
					const next = cur + by;
					balanceRows.set(currency, next);
					return next;
				}
				return null;
			},
			update: async ({ model, update }) =>
				model === "customers"
					? { id: "cus_retry_usd", balance: 0, ...update }
					: update,
		});
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentAttempt: async () => attemptRecord,
			findPaymentIntentById: async (id) => intents.get(id) ?? null,
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: cursor.findProviderWatchCursor,
			findPaymentReceiptsByReference: async () => [],
			listPaymentAttemptMatchKeysForAttempt: async () => [
				{
					id: "pamk_retry_1",
					attempt_id: attemptRecord.id,
					provider: "SOLANA",
					network: "solana",
					match_key: `amt:${recipient}:${assetId}:4750011`,
					group_id: "prg_1",
					offset: 11n,
					active: true,
					reserved: true,
					released_at: null,
					quarantine_until: null,
					created_at: T0,
					updated_at: T0,
				},
			],
			findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
			lockPaymentIntent: async () => {},
			lockX402PaymentByIntent: async () => null,
			findX402PaymentByAttempt: async () => null,
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			findPaymentAttemptByProviderReference: async () => null,
			createPaymentIntent: async (data) => {
				const id = `pi_bf_retry_${intents.size}`;
				const created = partialFake<PaymentIntentResponse>({
					id,
					customer_id: data.customer_id,
					amount: data.amount,
					currency: data.currency,
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					metadata: data.metadata ?? {},
					test_clock_id: null,
				});
				intents.set(id, created);
				return created;
			},
			createPaymentAttempt: async (data) =>
				partialFake<PaymentAttemptRecord>({
					id: `pat_bf_retry_${intents.size}`,
					...data,
					status: data.status ?? "SUCCEEDED",
				}),
			createTransaction: async (data) => ({
				id: `txn_bf_retry_${intents.size}`,
				customer_id: data.customer_id,
				payment_intent_id: data.payment_intent_id,
				amount: data.amount,
				type: data.type,
				status: data.status,
				payment_provider: data.provider,
				provider_reference: data.provider_reference,
				description: data.description,
			}),
			updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
				const cur = intents.get(id);
				if (!cur || !statuses.includes(cur.status)) return null;
				const next = { ...cur, status: data.status };
				intents.set(id, next);
				return next;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
			releasePaymentAttemptMatchKeys: async () => 1,
			createEvent: async () => partialFake({ id: "evt_retry" }),
			createAuditLog: async () => partialFake({}),
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(expireAt), async () => {
			const heldByDetected = await handleAttemptExpire(
				{ attempt_id: "pat_sol_retry", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(heldByDetected.status).toBe("held_by_detected_receipt");
		});
		expect(balanceRows.get(Currency.USD)).toBeUndefined();

		detectedPendingReceipt = false;
		await runWithClock(fixedClock(expireAt), async () => {
			const retried = await handleAttemptExpire(
				{ attempt_id: "pat_sol_retry", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
			expect(retried.status).toBe("expired");
		});
		expect(balanceRows.get(Currency.USD)).toBe(300);
		expect(receipts.get(heldReceipt.id)?.status).toBe("SETTLED");
		expect(allocations).toHaveLength(1);
	});

	it("preserves held_receipt_ids across sequential part payments and commits no orphaned match key when attempt settles before lock", async () => {
		const recipient = "MerchantSolAddr4444444444444444444444444444";
		const assetId = "solana:mainnet/spl:usdc";
		const adapter = createSolanaStyleAdapter({
			recipient,
			getTransfers: () => [],
		});
		const registry = new ProviderRegistry().register(adapter);
		const matchKeys: PaymentAttemptMatchKeyRecord[] = [];
		let attemptRecord = partialFake<PaymentAttemptRecord>({
			id: "pat_sol_seq",
			payment_intent_id: "pi_sol_seq",
			provider: "SOLANA",
			network: "solana",
			account: recipient,
			flow: "PAYER_TRANSFER",
			status: "STARTED",
			reference: "pi_sol_seq",
			amount: 775,
			currency: Currency.USD,
			asset_id: assetId,
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_unit: Currency.USD,
			asset_amount: 7_750_000n,
			asset_offset: 0n,
			asset_amount_received: 2_000_000n,
			raw: { held_receipt_ids: ["rcpt_seq_1"] },
			created_at: T0,
			expires_at: new Date(T0.getTime() + 900_000),
			watch_until: new Date(T0.getTime() + 4_500_000),
		});
		let lockedSnapshot = attemptRecord;
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentAttempt: async () => attemptRecord,
			findPaymentIntentById: async () =>
				partialFake<PaymentIntentResponse>({
					id: "pi_sol_seq",
					test_clock_id: null,
				}),
			lockPaymentIntent: async () => {},
			lockX402PaymentByIntent: async () => null,
			findX402PaymentByAttempt: async () => null,
			lockPaymentAttemptsForIntent: async () => [lockedSnapshot],
			listPaymentAttemptMatchKeysForAttempt: async () => matchKeys,
			lockPaymentReservationGroup: async (group) => ({
				id: `prg_${group.step_amount.toString()}`,
				...group,
				created_at: T0,
			}),
			releasePaymentAttemptMatchKeyById: async (id, release) => {
				const found = matchKeys.find((k) => k.id === id);
				if (found) {
					found.active = false;
					found.released_at = release.released_at;
					found.quarantine_until = release.quarantine_until;
					return 1;
				}
				return 0;
			},
			freePaymentAttemptMatchKeys: async () => 0,
			listPaymentAttemptMatchKeysForGroup: async (groupId) =>
				matchKeys.filter((k) => k.group_id === groupId),
			createPaymentAttemptMatchKey: async (data) => {
				const rec: PaymentAttemptMatchKeyRecord = {
					id: `pamk_seq_${matchKeys.length + 1}`,
					attempt_id: attemptRecord.id,
					provider: data.provider,
					network: data.network,
					match_key: data.match_key,
					group_id: data.group_id ?? null,
					offset: data.offset ?? null,
					active: true,
					reserved: true,
					released_at: null,
					quarantine_until: null,
					created_at: T0,
					updated_at: T0,
				};
				matchKeys.push(rec);
				return rec;
			},
			updatePaymentAttemptStatusIfCurrent: async (_id, statuses, data) => {
				if (!statuses.includes(lockedSnapshot.status)) return null;
				attemptRecord = { ...lockedSnapshot, ...data };
				lockedSnapshot = attemptRecord;
				return attemptRecord;
			},
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: registry,
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		lockedSnapshot = {
			...attemptRecord,
			asset_amount_received: 5_000_000n,
			raw: { held_receipt_ids: ["rcpt_seq_1", "rcpt_seq_2"] },
		};
		const reserved = await runWithClock(fixedClock(T0), () =>
			handleAttemptRemainder(
				{ attempt_id: "pat_sol_seq", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			),
		);
		expect(reserved.status).toBe("reserved");
		if (reserved.status !== "reserved") throw new Error("expected reserved");
		expect(reserved.amount).toBe(2_750_000n + reserved.offset);
		expect(attemptRecord.raw).toMatchObject({
			held_receipt_ids: ["rcpt_seq_1", "rcpt_seq_2"],
			remainder_amount: reserved.amount.toString(),
		});
		expect(attemptRecord.next_action).toMatchObject({
			type: "send_transfer",
			amount: reserved.amount.toString(),
		});

		const keysBeforeSettledRace = matchKeys.length;
		lockedSnapshot = { ...attemptRecord, status: "SUCCEEDED" };
		attemptRecord = { ...attemptRecord, status: "STARTED" };
		const raced = await runWithClock(fixedClock(T0), () =>
			handleAttemptRemainder(
				{ attempt_id: "pat_sol_seq", network: "solana" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			),
		);
		expect(raced.status).toBe("skipped");
		expect(matchKeys).toHaveLength(keysBeforeSettledRace);
	});
});

describe("TransferFact keying by (transaction, origin) and quiet low_value receipts", () => {
	it("produces two receipts for two transfers in one transaction with different origin and one when seen twice", async () => {
		const baseNet = baseRegistryNetwork();
		const asset = baseNet.assets[0]!;
		const recipient = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
		const txHash = `0x${"cc".repeat(32)}`;
		const blockHash = `0x${"dd".repeat(32)}`;

		const factA: TransferFact = {
			type: "transfer",
			transaction: txHash,
			origin: { source: 0, sources: 1, blockId: blockHash, eventIndex: 0 },
			network: "base",
			assetId: asset.id,
			receipt: `${txHash}:0`,
			from: "0x1111111111111111111111111111111111111111",
			to: recipient,
			amount: 2_000_000n,
			matchKeys: [
				amountMatchKey({ recipient, assetId: asset.id, amount: 2_000_000n }),
			],
			occurredAt: T0,
			trust: "final",
			facts: { event_index: 0 },
		};
		const factB: TransferFact = {
			...factA,
			origin: { source: 0, sources: 1, blockId: blockHash, eventIndex: 1 },
			receipt: `${txHash}:1`,
			amount: 3_000_000n,
			matchKeys: [
				amountMatchKey({ recipient, assetId: asset.id, amount: 3_000_000n }),
			],
			facts: { event_index: 1 },
		};

		expect(transferReceiptKey(factA)).not.toBe(transferReceiptKey(factB));
		expect(transferReceiptKey(factA)).toBe(transferReceiptKey({ ...factA }));

		const factIdA: TransferFact = {
			...factA,
			receipt: txHash,
			origin: { source: 0, sources: 1, blockId: blockHash, id: "ix:0" },
			facts: {},
		};
		const factIdB: TransferFact = {
			...factA,
			receipt: txHash,
			origin: { source: 0, sources: 1, blockId: blockHash, id: "ix:1" },
			facts: {},
		};
		expect(transferReceiptKey(factIdA)).not.toBe(transferReceiptKey(factIdB));

		const factSource0: TransferFact = {
			...factA,
			receipt: txHash,
			origin: { source: 0, sources: 2, blockId: blockHash },
			facts: {},
		};
		const factSource1: TransferFact = {
			...factA,
			receipt: txHash,
			origin: { source: 1, sources: 2, blockId: blockHash },
			facts: {},
		};
		expect(transferReceiptKey(factSource0)).toBe(
			transferReceiptKey(factSource1),
		);

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: {
				family: "evm",
				networks: () => [{ id: "base", sources: 1 }],
				canonicalAddress: (_n, v) => v.toLowerCase(),
				addressBody: (_n, v) => v,
				destinationProblem: () => null,
				canonicalTransaction: (_n, v) => v.toLowerCase(),
				simulatedAccount: () => recipient,
				describePayment: (p) => ({
					type: "send_transfer",
					network: p.network,
					assetId: p.asset,
					recipient: p.recipient,
					amount: p.amount,
					paymentUri: null,
					reference: null,
				}),
				finalHead: async () => ({
					position: "10",
					height: 10n,
					blockId: blockHash,
					blockTime: T0,
				}),
				scan: async () => ({
					transfers: [
						{
							network: "base",
							assetId: asset.id,
							txId: txHash,
							eventIndex: 0,
							from: factA.from!,
							to: recipient,
							amount: 2_000_000n,
							references: [],
							blockRef: 10n,
							blockId: blockHash,
							blockTime: T0,
						},
						{
							network: "base",
							assetId: asset.id,
							txId: txHash,
							eventIndex: 1,
							from: factA.from!,
							to: recipient,
							amount: 3_000_000n,
							references: [],
							blockRef: 10n,
							blockId: blockHash,
							blockTime: T0,
						},
						{
							network: "base",
							assetId: asset.id,
							txId: txHash,
							eventIndex: 0,
							from: factA.from!,
							to: recipient,
							amount: 2_000_000n,
							references: [],
							blockRef: 10n,
							blockId: blockHash,
							blockTime: T0,
						},
					],
					upToBlockId: blockHash,
					next: "10",
					nextHeight: 10n,
					nextTime: T0,
				}),
				lookup: async () => ({ status: "not_found" }),
				check: async () => [],
			},
			networks: [
				{
					network: baseNet,
					receivingAccount: recipient,
					assets: baseNet.assets,
					sources: 1,
				},
			],
		});

		const receipts = new Map<string, PaymentReceiptRecord>();
		const eventRecords = new Set<string>();
		const cursor = createCursorStore({
			provider: EVM_PROVIDER_ID,
			network: "base",
			account: recipient,
			stream: "base",
			order: 9n,
			updatedAt: T0,
		});
		const internalAdapter = partialFake<InternalAdapter>({
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: cursor.findProviderWatchCursor,
			advanceProviderWatchCursor: cursor.advanceProviderWatchCursor,
			failProviderWatchCursor: cursor.failProviderWatchCursor,
			findProviderEventRecord: async (_p, _a, eventId) =>
				eventRecords.has(eventId) ? partialFake({ id: eventId }) : null,
			createProviderEventRecord: async (data) => {
				eventRecords.add(data.event_id);
				return partialFake({ id: data.event_id });
			},
			createProviderCallback: async () => partialFake({ id: "cb_1" }),
			updateProviderCallback: async () => true,
			findHeldPaymentAttemptMatchKey: async () => null,
			findPaymentReceiptByProviderTransactionId: async (
				provider,
				network,
				txId,
			) =>
				[...receipts.values()].find(
					(r) =>
						r.provider === provider &&
						r.network === network &&
						r.provider_transaction_id === txId,
				) ?? null,
			createPaymentReceipt: async (data) => {
				const rec = partialFake<PaymentReceiptRecord>({
					id: `rcpt_${receipts.size + 1}`,
					provider: data.provider,
					network: data.network,
					asset_id: data.asset_id,
					asset_amount: data.asset_amount,
					provider_transaction_id: data.provider_transaction_id,
					payment_reference: data.payment_reference,
					amount: data.amount,
					status: data.status ?? "UNMATCHED",
					payment_intent_id: null,
					matched_invoice_id: null,
					review_reason: data.review_reason ?? null,
					raw: data.raw,
				});
				receipts.set(rec.id, rec);
				return rec;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: new ProviderRegistry().register(adapter),
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(T0), async () => {
			await handleObserve(
				{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
		});

		expect(receipts.size).toBe(2);
		expect(
			[...receipts.values()].map((r) => r.provider_transaction_id).sort(),
		).toEqual([`${txHash}:0`, `${txHash}:1`]);
	});

	it("writes no webhook event for a low_value receipt", async () => {
		const baseNet = baseRegistryNetwork();
		const asset = baseNet.assets[0]!;
		const recipient = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
		const txHash = `0x${"ee".repeat(32)}`;
		const blockHash = `0x${"ff".repeat(32)}`;
		const lowValueAmount = 500_000n;

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: {
				family: "evm",
				networks: () => [{ id: "base", sources: 1 }],
				canonicalAddress: (_n, v) => v.toLowerCase(),
				addressBody: (_n, v) => v,
				destinationProblem: () => null,
				canonicalTransaction: (_n, v) => v.toLowerCase(),
				simulatedAccount: () => recipient,
				describePayment: (p) => ({
					type: "send_transfer",
					network: p.network,
					assetId: p.asset,
					recipient: p.recipient,
					amount: p.amount,
					paymentUri: null,
					reference: null,
				}),
				finalHead: async () => ({
					position: "15",
					height: 15n,
					blockId: blockHash,
					blockTime: T0,
				}),
				scan: async () => ({
					transfers: [
						{
							network: "base",
							assetId: asset.id,
							txId: txHash,
							eventIndex: 0,
							from: "0x1111111111111111111111111111111111111111",
							to: recipient,
							amount: lowValueAmount,
							references: [],
							blockRef: 15n,
							blockId: blockHash,
							blockTime: T0,
						},
					],
					upToBlockId: blockHash,
					next: "15",
					nextHeight: 15n,
					nextTime: T0,
				}),
				lookup: async () => ({
					status: "final",
					transfers: [
						{
							network: "base",
							assetId: asset.id,
							txId: txHash,
							eventIndex: 0,
							from: "0x1111111111111111111111111111111111111111",
							to: recipient,
							amount: lowValueAmount,
							references: [],
							blockRef: 15n,
							blockId: blockHash,
							blockTime: T0,
						},
					],
				}),
				check: async () => [],
			},
			networks: [
				{
					network: baseNet,
					receivingAccount: recipient,
					assets: baseNet.assets,
					sources: 1,
				},
			],
		});

		const createdEvents: unknown[] = [];
		const receipts = new Map<string, PaymentReceiptRecord>();
		const cursor = createCursorStore({
			provider: EVM_PROVIDER_ID,
			network: "base",
			account: recipient,
			stream: "base",
			order: 14n,
			updatedAt: T0,
		});
		const internalAdapter = partialFake<InternalAdapter>({
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: cursor.findProviderWatchCursor,
			advanceProviderWatchCursor: cursor.advanceProviderWatchCursor,
			failProviderWatchCursor: cursor.failProviderWatchCursor,
			findProviderEventRecord: async () => null,
			createProviderEventRecord: async () => partialFake({ id: "per_lv" }),
			createProviderCallback: async () => partialFake({ id: "cb_lv" }),
			updateProviderCallback: async () => true,
			findHeldPaymentAttemptMatchKey: async () => null,
			findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
			findPaymentReceiptByProviderTransactionId: async (
				provider,
				network,
				txId,
			) =>
				[...receipts.values()].find(
					(r) =>
						r.provider === provider &&
						r.network === network &&
						r.provider_transaction_id === txId,
				) ?? null,
			createEvent: async (evt) => {
				createdEvents.push(evt);
				return partialFake({ id: `evt_${createdEvents.length}` });
			},
			createPaymentReceipt: async (data) => {
				const rec = partialFake<PaymentReceiptRecord>({
					id: `rcpt_lv_${receipts.size + 1}`,
					provider: data.provider,
					network: data.network,
					asset_id: data.asset_id,
					account: data.account,
					payer_identifier: data.payer_identifier,
					payer_removed_at: null,
					asset_amount: data.asset_amount,
					provider_transaction_id: data.provider_transaction_id,
					payment_reference: data.payment_reference,
					amount: data.amount,
					status: data.status ?? "UNMATCHED",
					payment_intent_id: null,
					matched_invoice_id: null,
					review_reason: data.review_reason ?? null,
					raw: data.raw,
				});
				receipts.set(rec.id, rec);
				return rec;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: new ProviderRegistry().register(adapter),
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(T0), async () => {
			await handleObserve(
				{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
		});

		const [stored] = [...receipts.values()];
		expect(stored?.status).toBe("IGNORED");
		expect(stored?.review_reason).toBe("low_value");
		expect(createdEvents).toHaveLength(0);

		receipts.set(stored!.id, {
			...stored!,
			status: "DETECTED",
			review_reason: null,
		});
		cursor.setOrder(14n);
		await runWithClock(fixedClock(T0), async () => {
			await handleObserve(
				{ provider: EVM_PROVIDER_ID, stream: "base", network: "base" },
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
		});
		expect(receipts.get(stored!.id)?.status).toBe("IGNORED");
		expect(receipts.get(stored!.id)?.review_reason).toBe("low_value");
		expect(createdEvents).toHaveLength(0);

		const verifyReceipt = partialFake<PaymentReceiptRecord>({
			id: "rcpt_lv_verify",
			account: recipient,
			payer_identifier: "0x1111111111111111111111111111111111111111",
			payer_removed_at: null,
			provider: EVM_PROVIDER_ID,
			network: "base",
			asset_id: asset.id,
			asset_amount: lowValueAmount.toString(),
			provider_transaction_id: `${txHash}:0`,
			payment_reference: `${txHash}:0`,
			amount: 50,
			status: "DETECTED",
			payment_intent_id: null,
			matched_invoice_id: null,
			review_reason: null,
			raw: { transaction: txHash, verification: { status: "pending" } },
		});
		receipts.set(verifyReceipt.id, verifyReceipt);

		await runWithClock(fixedClock(T0), async () => {
			await handleReceiptVerify(
				{
					receipt_id: verifyReceipt.id,
					attempt: 0,
					flow: "PAYER_TRANSFER",
					network: "base",
				},
				{
					context,
					adapter: dbAdapter,
					internalAdapter,
					apiVersion: "2026-11-26",
				},
			);
		});

		expect(receipts.get(verifyReceipt.id)?.status).toBe("IGNORED");
		expect(receipts.get(verifyReceipt.id)?.review_reason).toBe("low_value");
		expect(createdEvents).toHaveLength(0);
	});

	it("suppresses receipt webhook events in createPaymentReceiptsMethods for low_value and IGNORED rows while emitting HELD transitions", async () => {
		const restore = installCatalog({
			mode: "test",
			providers: {},
			transfers: [evm()],
		});
		try {
			const stored = new Map<string, { id: string }>();
			const statusChangesById = new Map<
				string,
				readonly { from: string; to: string }[]
			>();
			const emittedEvents: { type: string }[] = [];
			const onInternalEventCreated = vi.fn(async () => {});
			const dbAdapter: DBAdapter = partialFake<DBAdapter>({
				transaction: async (fn) => fn(dbAdapter),
				create: async ({ model, data }) => {
					if (model === "payment_receipts") {
						const id = `01900000-0000-7000-8000-${String(stored.size + 1).padStart(12, "0")}`;
						const row = { ...data, id };
						stored.set(id, row);
						return row;
					}
					return data;
				},
				findOne: async () => null,
				findMany: async ({ model, where }) => {
					if (model === "payment_receipts") {
						const id = where?.find((w) => w.field === "id")?.value;
						const row = stored.get(String(id));
						return row ? [row] : [];
					}
					return [];
				},
				update: async ({ model, where, update }) => {
					if (model === "payment_receipts") {
						const id = String(where.find((w) => w.field === "id")?.value ?? "");
						const cur = stored.get(id);
						if (!cur) return null;
						const next = { ...cur, ...update };
						stored.set(id, next);
						const changes = new Map(Object.entries(update)).get(
							"status_changes",
						);
						if (Array.isArray(changes)) {
							statusChangesById.set(id, changes);
						}
						return next;
					}
					return null;
				},
			});
			const mockInternal = partialFake<InternalAdapter>({
				createEvent: async (evt) => {
					emittedEvents.push({ type: evt.type });
					return partialFake({ id: `evt_${emittedEvents.length}` });
				},
			});
			const baseHelpers = createBaseHelpers(
				dbAdapter,
				{ apiVersion: "2026-11-26", onInternalEventCreated },
				mockInternal,
			);
			const methods = createPaymentReceiptsMethods(
				partialFake<AdapterContext>({
					...baseHelpers,
					guardPaymentInstanceMode: async () => {},
					checkPaymentInstanceMode: async () => {},
				}),
			);

			const baseInput = {
				provider: EVM_PROVIDER_ID,
				network: "base",
				asset_id:
					"eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
				asset_amount: "500000",
				provider_transaction_id: "0xlowvalue:0",
				payment_reference: "0xlowvalue:0",
				amount: 50,
				currency: Currency.USD,
				provider_transaction_time: T0.toISOString(),
				occurred_at: Math.floor(T0.getTime() / 1000),
				account: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
				payer_phone_number: "",
				payer_is_masked: false,
				raw: {},
				simulated: true,
			};

			const ignored = await methods.createPaymentReceipt({
				...baseInput,
				status: "IGNORED",
				review_reason: "low_value",
			});
			expect(ignored.status).toBe("IGNORED");
			expect(emittedEvents).toHaveLength(0);
			expect(onInternalEventCreated).not.toHaveBeenCalled();

			const unmatched = await methods.createPaymentReceipt({
				...baseInput,
				provider_transaction_id: "0xlowvalue:1",
				payment_reference: "0xlowvalue:1",
			});
			expect(unmatched.status).toBe("UNMATCHED");
			await methods.reviewPaymentReceipt(unmatched.id, "low_value");
			expect(emittedEvents).toHaveLength(0);
			expect(onInternalEventCreated).not.toHaveBeenCalled();

			const partReceipt = await methods.createPaymentReceipt({
				...baseInput,
				provider_transaction_id: "0xpart:0",
				payment_reference: "0xpart:0",
				amount: 500,
				asset_amount: "5000000",
			});
			const movedHeld = await methods.updatePaymentReceipt(partReceipt.id, {
				status: "HELD",
			});
			expect(movedHeld.status).toBe("HELD");
			expect(emittedEvents.map((e) => e.type)).toEqual([
				"payment_receipt.held",
			]);
			const settled = await methods.updatePaymentReceipt(partReceipt.id, {
				status: "SETTLED",
			});
			expect(settled.status).toBe("SETTLED");
			expect(emittedEvents.map((e) => e.type)).toEqual([
				"payment_receipt.held",
				"payment_receipt.settled",
			]);
			const transitions = statusChangesById.get(partReceipt.id);
			expect(transitions?.map((c) => `${c.from}->${c.to}`)).toEqual([
				"UNMATCHED->HELD",
				"HELD->SETTLED",
			]);
		} finally {
			restore();
		}
	});
});

describe("duplicate successes on a paid intent and provider auto-refunds with in-flight merchant refund", () => {
	it("refunds two providers sharing a receipt number once each without reducing the original payment", async () => {
		const paidIntent = partialFake<PaymentIntentResponse>({
			id: "pi_paid_real",
			customer_id: "cus_dup_1",
			amount: 100_000,
			currency: Currency.KES,
			status: PaymentIntentStatus.SUCCEEDED,
			test_clock_id: null,
		});
		const intents = new Map<string, PaymentIntentResponse>([
			[paidIntent.id, paidIntent],
		]);
		type StoredTestRefund = RefundResponse & { idempotency_key?: string };
		const refunds: StoredTestRefund[] = [
			partialFake<StoredTestRefund>({
				id: "re_merchant_in_flight",
				payment_intent_id: paidIntent.id,
				customer_id: paidIntent.customer_id,
				amount: 40_000,
				currency: Currency.KES,
				status: RefundStatus.PROCESSING,
				reason: RefundReason.REQUESTED_BY_CUSTOMER,
				idempotency_key: "merchant_refund_1",
			}),
		];
		const receipts = new Map<string, TestReceiptRow>([
			[
				"rcpt_dup_1",
				{
					id: "rcpt_dup_1",
					provider: "DARAJA",
					network: "mpesa",
					asset_id: "KES",
					asset_amount: "100000",
					provider_transaction_id: "DUPREC001",
					amount: 100_000,
					currency: Currency.KES,
					account: "174379",
					payment_intent_id: null,
					matched_invoice_id: null,
					raw: {},
					occurred_at: T0,
					settled_at: null,
					settled_amount: null,
				},
			],
			[
				"rcpt_dup_2",
				{
					id: "rcpt_dup_2",
					provider: "bank",
					network: "bank-transfer",
					asset_id: "KES",
					asset_amount: "100000",
					provider_transaction_id: "DUPREC001",
					amount: 100_000,
					currency: Currency.KES,
					account: "174379",
					payment_intent_id: null,
					matched_invoice_id: null,
					raw: {},
					occurred_at: T0,
					settled_at: null,
					settled_amount: null,
				},
			],
		]);
		const allocations: TestAllocationRow[] = [];
		const balanceRows = new Map<string, number>();
		interface TestBalanceTransactionRow {
			id: string;
			customer_id?: string;
			currency?: string;
			amount?: number;
			ending_balance?: number;
			idempotency_key?: string | null;
			created_at?: Date;
			[field: string]: string | number | boolean | Date | null | undefined;
		}
		const balanceTransactions: TestBalanceTransactionRow[] = [];

		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
			findMany: async ({ model, where }) => {
				if (model === "payment_receipts") {
					const id = where?.find((w) => w.field === "id")?.value;
					const found = receipts.get(String(id));
					return found ? [found] : [];
				}
				if (model === "customers") {
					return [{ id: "cus_dup_1", balance: 0 }];
				}
				if (model === "customer_balances") {
					const currency = String(
						where?.find((w) => w.field === "currency")?.value ?? Currency.KES,
					);
					const balance = balanceRows.get(currency);
					return balance === undefined
						? []
						: [
								{
									id: `cb_${currency}`,
									customer_id: "cus_dup_1",
									currency,
									balance,
								},
							];
				}
				if (model === "customer_balance_transactions") {
					const currency = where?.find((w) => w.field === "currency")?.value;
					const matches = balanceTransactions.filter(
						(tx) => currency === undefined || tx.currency === currency,
					);
					return [...matches].reverse();
				}
				return [];
			},
			findOne: async ({ model, where }) => {
				if (model === "payment_receipt_allocations") {
					return (
						allocations.find((row) =>
							where.every((w) => row[w.field] === w.value),
						) ?? null
					);
				}
				if (model === "payment_receipts") {
					const id = where.find((w) => w.field === "id")?.value;
					return receipts.get(String(id)) ?? null;
				}
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.KES,
					);
					const balance = balanceRows.get(currency);
					return balance === undefined
						? null
						: {
								id: `cb_${currency}`,
								customer_id: "cus_dup_1",
								currency,
								balance,
							};
				}
				if (model === "customer_balance_transactions") {
					return (
						balanceTransactions.find((row) =>
							where.every((w) => row[w.field] === w.value),
						) ?? null
					);
				}
				if (model === "ledger_entries") return null;
				return null;
			},
			create: async ({ model, data }) => {
				const fields = new Map(Object.entries(data));
				if (model === "payment_receipt_allocations") {
					const row: TestAllocationRow = {
						id: `alloc_${allocations.length + 1}`,
						receipt_id: String(fields.get("receipt_id") ?? ""),
						payment_intent_id: String(fields.get("payment_intent_id") ?? ""),
						amount: Number(fields.get("amount") ?? 0),
						currency: String(fields.get("currency") ?? ""),
					};
					allocations.push(row);
					return row;
				}
				if (model === "customer_balances") {
					const currency = String(fields.get("currency") ?? Currency.KES);
					const balance = Number(fields.get("balance") ?? 0);
					balanceRows.set(currency, balance);
					return { id: `cb_${currency}`, currency, balance };
				}
				if (model === "customer_balance_transactions") {
					const idemp = fields.get("idempotency_key");
					const row: TestBalanceTransactionRow = {
						id: `cbt_${balanceTransactions.length + 1}`,
						customer_id: String(fields.get("customer_id") ?? ""),
						currency: String(fields.get("currency") ?? Currency.KES),
						amount: Number(fields.get("amount") ?? 0),
						ending_balance: Number(fields.get("ending_balance") ?? 0),
						idempotency_key: idemp ? String(idemp) : null,
						created_at: T0,
					};
					balanceTransactions.push(row);
					return row;
				}
				return { id: `${model}_1`, ...data };
			},
			increment: async ({ model, where, by }) => {
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.KES,
					);
					const cur = balanceRows.get(currency);
					if (cur === undefined) return null;
					const next = cur + by;
					balanceRows.set(currency, next);
					return next;
				}
				return null;
			},
			update: async ({ model, where, update }) => {
				const fields = new Map(Object.entries(update));
				if (model === "customers") {
					return { id: "cus_dup_1", balance: 0, ...update };
				}
				if (model === "customer_balances") {
					const currency = String(
						where.find((w) => w.field === "currency")?.value ?? Currency.KES,
					);
					const balance = Number(fields.get("balance") ?? 0);
					balanceRows.set(currency, balance);
					return { id: `cb_${currency}`, currency, balance };
				}
				return update;
			},
		});

		const attempts = new Map<string, PaymentAttemptRecord>([
			[
				paidIntent.id,
				partialFake<PaymentAttemptRecord>({
					provider: "original",
					provider_reference: "DUPREC001",
					raw: { provider_receipt_number: "DUPREC001" },
				}),
			],
		]);
		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentIntentById: async (id) => intents.get(id) ?? null,
			findPaymentIntentPayer: async (id) => ({
				phone_number: "+254708374149",
				provider: attempts.get(id)?.provider ?? null,
			}),
			findLatestPaymentAttempts: async () => attempts,
			listPaymentAttemptsForIntent: async () => [],
			lockPaymentAttemptsForIntent: async () => [],
			findPaymentIntentLatestAttemptId: async () => null,
			findPaymentIntentByProviderTransactionId: async () => null,
			findTransactionByProviderReference: async () => null,
			findPaymentAttemptByProviderReference: async () => null,
			createPaymentIntent: async (data) => {
				const id = `pi_bf_${intents.size}`;
				const created = partialFake<PaymentIntentResponse>({
					id,
					customer_id: data.customer_id,
					amount: data.amount,
					currency: data.currency,
					status: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					metadata: data.metadata ?? {},
					test_clock_id: null,
				});
				intents.set(id, created);
				return created;
			},
			updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
				const cur = intents.get(id);
				if (!cur || !statuses.includes(cur.status)) return null;
				const next = { ...cur, status: data.status };
				intents.set(id, next);
				return next;
			},
			createPaymentAttempt: async (data) => {
				const attempt = partialFake<PaymentAttemptRecord>({
					id: `pat_bf_${intents.size}`,
					...data,
					status: data.status ?? "SUCCEEDED",
				});
				attempts.set(data.payment_intent_id, attempt);
				return attempt;
			},
			createTransaction: async (data) => ({
				id: `txn_bf_${intents.size}`,
				customer_id: data.customer_id,
				payment_intent_id: data.payment_intent_id,
				amount: data.amount,
				type: data.type,
				status: data.status,
				payment_provider: data.provider,
				provider_reference: data.provider_reference,
				description: data.description,
			}),
			claimPaymentReceipt: async (receiptId, paymentIntentId, settledAt) => {
				const row = receipts.get(receiptId);
				if (!row || row.payment_intent_id !== null) return null;
				row.payment_intent_id = paymentIntentId;
				row.settled_at = settledAt ?? T0;
				return partialFake<PaymentReceiptRecord>({
					id: receiptId,
					payment_intent_id: paymentIntentId,
					status: "SETTLED",
				});
			},
			createEvent: async (evt) =>
				partialFake({ id: `evt_${Math.random()}`, type: evt.type }),
			createAuditLog: async () => partialFake({}),
			createRefund: async (data) => {
				const dup = refunds.find(
					(r) => r.idempotency_key === data.idempotency_key,
				);
				if (dup) {
					throw new Error(`duplicate refund key ${data.idempotency_key}`);
				}
				const created = partialFake<StoredTestRefund>({
					id: `re_auto_${refunds.length}`,
					payment_intent_id: data.payment_intent_id,
					customer_id: data.customer_id,
					amount: data.amount,
					currency: data.currency,
					reason: RefundReason.DUPLICATE,
					provider: data.provider,
					status: RefundStatus.PENDING,
					idempotency_key: data.idempotency_key,
				});
				refunds.push(created);
				return created;
			},
			updateRefundStatusIfCurrent: async (id, _statuses, data) => {
				const found = refunds.find((r) => r.id === id);
				if (!found) return null;
				found.status = data.status;
				return found;
			},
		});

		const stores = { adapter: dbAdapter, internalAdapter };
		const writer = { apiVersion: "2026-11-26", requestId: "req_dup" };

		const first = await bookDuplicateSuccess(
			stores,
			{
				paymentIntentId: paidIntent.id,
				receipt: partialFake<PaymentReceiptRecord>({ id: "rcpt_dup_1" }),
				autoRefund: true,
			},
			writer,
		);
		const second = await bookDuplicateSuccess(
			stores,
			{
				paymentIntentId: paidIntent.id,
				receipt: partialFake<PaymentReceiptRecord>({ id: "rcpt_dup_2" }),
				autoRefund: true,
			},
			writer,
		);
		const replayFirst = await bookDuplicateSuccess(
			stores,
			{
				paymentIntentId: paidIntent.id,
				receipt: partialFake<PaymentReceiptRecord>({ id: "rcpt_dup_1" }),
				autoRefund: true,
			},
			writer,
		);

		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		expect(replayFirst).toBeNull();

		expect(first!.paymentIntent.id).not.toBe(second!.paymentIntent.id);
		expect(first!.paymentIntent.metadata).toMatchObject({
			kind: BALANCE_FUNDING_INTENT_KIND,
			duplicate_of: paidIntent.id,
		});
		expect(second!.paymentIntent.metadata).toMatchObject({
			kind: BALANCE_FUNDING_INTENT_KIND,
			duplicate_of: paidIntent.id,
		});

		const autoRefunds = refunds.filter((r) => r.id !== "re_merchant_in_flight");
		expect(autoRefunds.map((refund) => refund.provider)).toEqual([
			"DARAJA",
			"bank",
		]);
		expect(autoRefunds.map((r) => r.idempotency_key)).toEqual([
			"receipt_refund_rcpt_dup_1",
			"receipt_refund_rcpt_dup_2",
		]);
		expect(autoRefunds.map((r) => r.payment_intent_id)).toEqual([
			first!.paymentIntent.id,
			second!.paymentIntent.id,
		]);

		const refundsOnRealCapture = refunds.filter(
			(r) => r.payment_intent_id === paidIntent.id,
		);
		expect(refundsOnRealCapture).toHaveLength(1);
		const refundedOnReal = refundsOnRealCapture.reduce(
			(sum, r) => sum + Number(r.amount),
			0,
		);
		expect(computeRefundableAmount(paidIntent.amount, refundedOnReal)).toBe(
			60_000,
		);
		expect(computeRefundableAmount(paidIntent.amount, 0)).toBe(100_000);
		expect(allocations).toHaveLength(2);
	});
});

describe("wrong-token and wrong-network payments", () => {
	it("records an exact-amount transfer in the wrong token or on the wrong network as a receipt for review and leaves the attempt unpaid", async () => {
		const ethereum = findEvmNetworkById("ethereum");
		const base = findEvmNetworkById("base");
		if (!ethereum || !base) throw new Error("registry networks missing");
		const usdcOnEthereum = ethereum.assets.find((a) => a.symbol === "USDC")!;
		const usdtOnEthereum = ethereum.assets.find((a) => a.symbol === "USDT")!;
		const usdcOnBase = base.assets.find((a) => a.symbol === "USDC")!;
		const receivingAccount = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
		const exactAmount = 7_750_123n;
		const blockTime = new Date(T0.getTime() + 60_000);
		const blockId = `0x${"bb".repeat(32)}`;
		const transferOf = (
			network: string,
			assetId: string,
			fill: string,
		): ObservedTransfer => ({
			network,
			assetId,
			txId: `0x${fill.repeat(32)}`,
			eventIndex: 0,
			from: "0x1111111111111111111111111111111111111111",
			to: receivingAccount,
			amount: exactAmount,
			references: [],
			blockRef: 20n,
			blockId,
			blockTime,
		});
		const wrongToken = transferOf("ethereum", usdtOnEthereum.id, "a1");
		const wrongNetwork = transferOf("base", usdcOnBase.id, "a2");
		const onChain = [wrongToken, wrongNetwork];

		const adapter = createChainAdapter({
			id: EVM_PROVIDER_ID,
			family: {
				family: "evm",
				networks: () => [
					{ id: "ethereum", sources: 1 },
					{ id: "base", sources: 1 },
				],
				canonicalAddress: (_n, v) => v.toLowerCase(),
				addressBody: (_n, v) => v,
				destinationProblem: () => null,
				canonicalTransaction: (_n, v) => v.toLowerCase(),
				simulatedAccount: () => receivingAccount,
				describePayment: (p) => ({
					type: "send_transfer",
					network: p.network,
					assetId: p.asset,
					recipient: p.recipient,
					amount: p.amount,
					paymentUri: null,
					reference: p.reference ?? null,
				}),
				finalHead: async () => ({
					position: "20",
					height: 20n,
					blockId,
					blockTime,
				}),
				scan: async ({ network, asset }) => ({
					transfers: onChain.filter(
						(t) => t.network === network && t.assetId === asset,
					),
					upToBlockId: blockId,
					next: "20",
					nextHeight: 20n,
					nextTime: blockTime,
				}),
				lookup: async () => ({ status: "final", transfers: [] }),
				check: async () => [],
			},
			networks: [
				{
					network: ethereum,
					receivingAccount,
					assets: ethereum.assets,
					sources: 1,
				},
				{
					network: base,
					receivingAccount,
					assets: base.assets,
					sources: 1,
				},
			],
		});

		const heldKey: PaymentAttemptMatchKeyRecord = {
			id: "pamk_w1",
			attempt_id: "pat_w1",
			provider: EVM_PROVIDER_ID,
			network: "ethereum",
			match_key: amountMatchKey({
				recipient: receivingAccount,
				assetId: usdcOnEthereum.id,
				amount: exactAmount,
			}),
			group_id: "prg_w1",
			offset: 123n,
			active: true,
			reserved: true,
			released_at: null,
			quarantine_until: null,
			created_at: T0,
			updated_at: T0,
		};
		const attemptRecord = partialFake<PaymentAttemptRecord>({
			id: "pat_w1",
			payment_intent_id: "pi_w1",
			provider: EVM_PROVIDER_ID,
			network: "ethereum",
			account: receivingAccount,
			flow: "PAYER_TRANSFER",
			status: "STARTED",
			reference: "pi_w1",
			amount: 775,
			currency: Currency.USD,
			asset_id: usdcOnEthereum.id,
			asset_amount: exactAmount,
			asset_offset: 123n,
			asset_amount_received: 0n,
			raw: {},
			created_at: T0,
			expires_at: new Date(T0.getTime() + 900_000),
			watch_until: new Date(T0.getTime() + 1_500_000),
		});
		const attemptWrites = vi.fn();
		const intentWrites = vi.fn();
		const receipts = new Map<string, PaymentReceiptRecord>();
		const cursors = new Map(
			["ethereum", "base"].map((stream) => [
				stream,
				createCursorStore({
					provider: EVM_PROVIDER_ID,
					network: stream,
					account: receivingAccount,
					stream,
					order: 19n,
					updatedAt: T0,
				}),
			]),
		);

		const internalAdapter = partialFake<InternalAdapter>({
			findPaymentAttempt: async (id) =>
				id === attemptRecord.id ? attemptRecord : null,
			findPaymentIntentById: async (id) =>
				id === "pi_w1"
					? partialFake<PaymentIntentResponse>({
							id: "pi_w1",
							status: PaymentIntentStatus.PROCESSING,
							amount: 775,
							currency: Currency.USD,
							test_clock_id: null,
						})
					: null,
			listUnverifiedPaymentReceipts: async () => [],
			findProviderWatchCursor: async (key) =>
				cursors.get(key.stream)!.findProviderWatchCursor(),
			advanceProviderWatchCursor: async (key, next) =>
				cursors.get(key.stream)!.advanceProviderWatchCursor(key, next),
			failProviderWatchCursor: async (key, fallback) =>
				cursors.get(key.stream)!.failProviderWatchCursor(key, fallback),
			findPaymentReceiptsByReference: async () => [],
			updatePaymentAttemptStatusIfCurrent: async () => {
				attemptWrites();
				return null;
			},
			updatePaymentIntentStatusIfCurrent: async () => {
				intentWrites();
				return null;
			},
			findHeldPaymentAttemptMatchKey: async (provider, network, key) =>
				heldKey.provider === provider &&
				heldKey.network === network &&
				heldKey.match_key === key
					? heldKey
					: null,
			findProviderEventRecord: async () => null,
			createProviderEventRecord: async () => partialFake({ id: "per_1" }),
			createProviderCallback: async () => partialFake({ id: "cb_1" }),
			updateProviderCallback: async () => true,
			findPaymentReceiptByProviderTransactionId: async (
				provider,
				network,
				txId,
			) =>
				[...receipts.values()].find(
					(r) =>
						r.provider === provider &&
						r.network === network &&
						r.provider_transaction_id === txId,
				) ?? null,
			createPaymentReceipt: async (data) => {
				const rec = partialFake<PaymentReceiptRecord>({
					id: `rcpt_${receipts.size + 1}`,
					provider: data.provider,
					network: data.network,
					asset_id: data.asset_id,
					asset_amount: data.asset_amount,
					provider_transaction_id: data.provider_transaction_id,
					payment_reference: data.payment_reference,
					amount: data.amount,
					status:
						data.status ??
						paymentReceiptStatusOf({
							matched_invoice_id: data.matched_invoice_id ?? null,
							payment_intent_id: data.payment_intent_id ?? null,
							raw: data.raw,
						}),
					payment_intent_id: null,
					matched_invoice_id: null,
					review_reason: data.review_reason ?? null,
					raw: data.raw,
				});
				receipts.set(rec.id, rec);
				return rec;
			},
			updatePaymentReceipt: async (id, patch) => {
				const next = applyReceiptPatch(receipts.get(id)!, patch);
				receipts.set(id, next);
				return next;
			},
		});
		const dbAdapter: DBAdapter = partialFake<DBAdapter>({
			transaction: async (fn) => fn(dbAdapter),
		});
		const context = partialFake<PaymentContext>({
			paymentRegistry: new ProviderRegistry().register(adapter),
			internalAdapter,
			adapter: dbAdapter,
			logger: silentLogger,
		});

		await runWithClock(fixedClock(blockTime), async () => {
			for (const stream of ["ethereum", "base"]) {
				const observed = await handleObserve(
					{ provider: EVM_PROVIDER_ID, stream, network: stream },
					{
						context,
						adapter: dbAdapter,
						internalAdapter,
						apiVersion: "2026-11-26",
					},
				);
				expect(observed).toMatchObject({
					status: "advanced",
					summary: { recovered: 0, unmatched: 1 },
				});
			}
		});

		const stored = [...receipts.values()];
		expect(
			stored.map((r) => ({
				network: r.network,
				asset_id: r.asset_id,
				asset_amount: r.asset_amount,
				payment_intent_id: r.payment_intent_id,
				status: r.status,
			})),
		).toEqual([
			{
				network: "ethereum",
				asset_id: usdtOnEthereum.id,
				asset_amount: exactAmount.toString(),
				payment_intent_id: null,
				status: "UNMATCHED",
			},
			{
				network: "base",
				asset_id: usdcOnBase.id,
				asset_amount: exactAmount.toString(),
				payment_intent_id: null,
				status: "UNMATCHED",
			},
		]);
		expect(stored.every((r) => isReceiptReviewableStatus(r.status))).toBe(true);
		expect(attemptRecord.status).toBe("STARTED");
		expect(attemptRecord.asset_amount_received).toBe(0n);
		expect(attemptWrites).not.toHaveBeenCalled();
		expect(intentWrites).not.toHaveBeenCalled();
	});
});
