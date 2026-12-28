import { ProviderUnavailableError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { ProviderRequestStatus } from "@senly/machines";
import { PaymentIntentStatus, PayoutStatus, RefundStatus } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";
import * as z from "zod";

import type {
	PaymentProviderAdapter,
	PayoutStartInput,
	RefundStartInput,
	SendInput,
} from "@/core/payments/contract";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { handleAttemptSend } from "@/core/queue/workers/neutral-payment-jobs";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import { DEFAULT_VERSION } from "@/core/utils/version";

const createTestLogger = (): PaymentContext["logger"] => ({
	info: () => {},
	warn: () => {},
	error: () => {},
	set: () => {},
	logWarning: () => {},
	flush: async () => {},
});

const TEST_NETWORK = "mpesa";
const TEST_PROVIDER = "DARAJA";
const TEST_ASSET = "kes";

type StoredIntent = NonNullable<
	Awaited<ReturnType<InternalAdapter["updatePaymentIntentStatusIfCurrent"]>>
>;
type StoredRefund = NonNullable<
	Awaited<ReturnType<InternalAdapter["findRefundById"]>>
> & {
	reference: string;
	send_status: ProviderRequestStatus;
	sent_at: Date | null;
};
type StoredPayout = NonNullable<
	Awaited<ReturnType<InternalAdapter["findPayoutById"]>>
> & {
	send_status: ProviderRequestStatus;
	sent_at: Date | null;
};
type CreatedEventInput = Parameters<InternalAdapter["createEvent"]>[0];
type CreatedEventResult = Awaited<ReturnType<InternalAdapter["createEvent"]>>;

const verificationSchema = z.object({
	verification: z
		.object({
			trust: z.string().optional(),
			seen_transfers: z.array(z.looseObject({})).optional(),
		})
		.optional(),
});

const createTestAdapter = (
	overrides: Partial<PaymentProviderAdapter> = {},
): PaymentProviderAdapter => ({
	id: TEST_PROVIDER,
	describe: () => ({
		networks: [
			{
				id: TEST_NETWORK,
				slug: TEST_NETWORK,
				name: "M-PESA",
				family: "mpesa",
				methodType: "mobile_money",
				testnet: true,
				payer: { type: "phone", prefixes: ["254"] },
				accounts: ["174379"],
				acceptsUnsolicited: true,
				expectedWaitSeconds: { min: 10, max: 60 },
				explorerName: null,
				explorerTxTemplate: null,
				flow: "PUSH_PROMPT",
				assets: [
					{
						id: TEST_ASSET,
						symbol: "KES",
						decimals: 2,
						unit: "KES",
						step: 100n,
						min: 100n,
						max: null,
					},
				],
			},
		],
		refunds: "provider",
		partialRefunds: true,
		timing: {
			checksAfterMs: [30_000, 60_000, 120_000],
			checkEveryMs: 3_600_000,
			hintChecksAfterMs: [30_000, 120_000, 300_000, 900_000, 86_400_000],
			unknownOutcomeFailAfterMs: 300_000,
			silentQueryAfterMs: 1_800_000,
			promptExpiresAfterMs: 300_000,
			promptWatchAfterMs: 86_400_000,
			receiptChecksAfterMs: {
				PUSH_PROMPT: [0, 300_000, 1_800_000, 7_200_000, 21_600_000],
				UNSOLICITED: [
					0, 30_000, 150_000, 750_000, 1_350_000, 3_600_000, 21_600_000,
					72_000_000,
				],
			},
		},
	}),
	errors: {
		codes: {
			collect: new Map<string, string>(),
			refund: new Map<string, string>(),
			payout: new Map<string, string>(),
			balance: new Map<string, string>(),
		},
		fallback: "payment_initiation_failed",
	},
	check: async () => ({
		outcome: "passed",
		code: null,
		results: [],
		latestTime: null,
	}),
	collect: {
		normalizePayer: (_network, value) => value,
		prepare: () => ({
			kind: "prepared",
			amount: 10_000n,
			account: "174379",
			matchKeys: ["ref"],
			nextAction: { type: "approve_on_phone" },
		}),
		send: async () => ({ kind: "started", providerReference: "ws_CO_1" }),
		query: async () => ({ status: "pending", raw: {} }),
		lookup: async () => ({ status: "not_found" }),
	},
	inbound: {
		routes: {},
		verify: async () => "trusted",
	},
	refund: {
		start: async () => ({
			kind: "started",
			providerRefundReference: "rev_1",
		}),
		query: async () => ({ status: "pending", raw: {} }),
	},
	payout: {
		start: async () => ({
			kind: "started",
			providerPayoutReference: "b2c_1",
		}),
		query: async () => ({ status: "pending", raw: {} }),
	},
	...overrides,
});

const makeStoredIntent = (
	id: string,
	status: PaymentIntentStatus,
	_lastError: PaymentError | null = null,
): StoredIntent => {
	const partial: Partial<StoredIntent> = {
		id,
		status,
		currency: "KES",
		amount: 10000,
	};
	// SAFETY: test double only reads id and status on payment intent rows.
	return partial as StoredIntent;
};

const makeStoredRefund = (
	fields: Partial<StoredRefund> & {
		id: string;
		payment_intent_id: string;
		provider: string;
		amount: number;
		status: RefundStatus;
		reference: string;
		send_status: ProviderRequestStatus;
		sent_at: Date | null;
	},
): StoredRefund => {
	// SAFETY: test double supplies every field accessed by refund send handlers.
	return fields as StoredRefund;
};

const makeStoredPayout = (
	fields: Partial<StoredPayout> & {
		id: string;
		provider: string;
		amount: number;
		currency: StoredPayout["currency"];
		phone_number: string;
		status: PayoutStatus;
		originator_conversation_id: string;
		conversation_id: string | null;
		send_status: ProviderRequestStatus;
		sent_at: Date | null;
	},
): StoredPayout => {
	// SAFETY: test double supplies every field accessed by payout send handlers.
	return fields as StoredPayout;
};

const makeStoredReceipt = (
	fields: Partial<PaymentReceiptRecord>,
): PaymentReceiptRecord => {
	// SAFETY: test double supplies every field accessed by receipt verify handlers.
	return fields as PaymentReceiptRecord;
};

const createInMemoryHarness = (adapterInstance?: PaymentProviderAdapter) => {
	const registry = new ProviderRegistry();
	if (adapterInstance) {
		registry.register(adapterInstance);
	}
	const attempts = new Map<string, PaymentAttemptRecord>();
	const intents = new Map<string, StoredIntent>();
	const receipts = new Map<string, PaymentReceiptRecord>();
	const findReceipt: InternalAdapter["findPaymentReceiptByProviderTransactionId"] =
		async (provider, network, txId) =>
			[...receipts.values()].find(
				(row) =>
					row.provider === provider &&
					row.network === network &&
					row.provider_transaction_id === txId,
			) ?? null;
	const refunds = new Map<string, StoredRefund>();
	const payouts = new Map<string, StoredPayout>();
	const events: CreatedEventInput[] = [];

	const partialDbAdapter: Partial<DBAdapter> = {
		transaction: async <T>(fn: (tx: DBAdapter) => Promise<T>) => fn(dbAdapter),
	};
	// SAFETY: test double only invokes DBAdapter.transaction in neutral job handlers.
	const dbAdapter = partialDbAdapter as DBAdapter;

	const partialInternalAdapter: Partial<InternalAdapter> = {
		findPaymentIntentById: async (id) => intents.get(id) ?? null,
		findPaymentAttempt: async (id) => attempts.get(id) ?? null,
		listPaymentAttemptsForIntent: async (intentId) =>
			[...attempts.values()].filter(
				(row) => row.payment_intent_id === intentId,
			),
		lockPaymentAttemptsForIntent: async (intentId) =>
			[...attempts.values()].filter(
				(row) => row.payment_intent_id === intentId,
			),
		lockPaymentIntent: async () => {},
		findX402PaymentByAttempt: async () => null,
		updatePaymentAttemptStatusIfCurrent: async (id, statuses, data) => {
			const row = attempts.get(id);
			if (!row || !statuses.includes(row.status)) return null;
			const updated: PaymentAttemptRecord = { ...row, ...data };
			attempts.set(id, updated);
			return updated;
		},
		updatePaymentIntentStatusIfCurrent: async (id, statuses, data) => {
			const row = intents.get(id);
			if (!row || !statuses.includes(row.status)) return null;
			const updated: StoredIntent = {
				...row,
				status: data.status,
			};
			intents.set(id, updated);
			return updated;
		},
		createEvent: async (evt) => {
			events.push(evt);
			const partialEvent: Partial<CreatedEventResult> = {
				id: `evt_${events.length}`,
			};
			// SAFETY: callers only check event creation side effects in this harness.
			return partialEvent as CreatedEventResult;
		},
		findPaymentReceiptById: async (id) => receipts.get(id) ?? null,
		findSettledReceiptForPaymentIntent: async (intentId) =>
			[...receipts.values()].find(
				(row) => row.payment_intent_id === intentId && row.status === "SETTLED",
			) ?? null,
		findPaymentReceiptByProviderTransactionId: findReceipt,
		lockPaymentReceiptByProviderTransactionId: findReceipt,
		listUnverifiedPaymentReceipts: async (query) =>
			[...receipts.values()].filter(
				(row) =>
					row.provider === query.provider &&
					row.network === query.network &&
					row.status === "DETECTED",
			),
		createPaymentReceipt: async (data) => {
			const id = `rcpt_${receipts.size + 1}`;
			const parsedRaw = verificationSchema.safeParse(data.raw);
			const hasVerification =
				parsedRaw.success && parsedRaw.data.verification !== undefined;
			const record = makeStoredReceipt({
				id,
				status: hasVerification ? "DETECTED" : "UNMATCHED",
				payment_intent_id: null,
				matched_invoice_id: null,
				provider: data.provider,
				network: data.network,
				asset_id: data.asset_id,
				asset_amount: data.asset_amount,
				provider_transaction_id: data.provider_transaction_id,
				payment_reference: data.payment_reference,
				amount: data.amount,
				raw: data.raw,
			});
			receipts.set(id, record);
			return record;
		},
		updatePaymentReceipt: async (id, data) => {
			const row = receipts.get(id);
			if (!row) throw new Error(`Receipt ${id} not found`);
			const updated: PaymentReceiptRecord = {
				...row,
				raw: data.raw !== undefined ? data.raw : row.raw,
				payment_intent_id:
					data.payment_intent_id !== undefined
						? data.payment_intent_id
						: row.payment_intent_id,
				matched_invoice_id:
					data.matched_invoice_id !== undefined
						? data.matched_invoice_id
						: row.matched_invoice_id,
			};
			receipts.set(id, updated);
			return updated;
		},
		reviewPaymentReceipt: async (id, reason) => {
			const row = receipts.get(id);
			if (!row) return null;
			const updated: PaymentReceiptRecord = {
				...row,
				status: "NEEDS_REVIEW",
				review_reason: reason,
			};
			receipts.set(id, updated);
			return updated;
		},
		findRefundById: async (id) => refunds.get(id) ?? null,
		lockRefund: async (id) => refunds.get(id) ?? null,
		findRefundSendState: async (id) => {
			const row = refunds.get(id);
			if (!row) return null;
			return {
				id: row.id,
				reference: row.reference,
				send_status: row.send_status,
				sent_at: row.sent_at,
			};
		},
		updateRefund: async (id, data) => {
			const row = refunds.get(id);
			if (!row) throw new Error(`Refund ${id} not found`);
			const updated: StoredRefund = {
				...row,
				send_status: data.send_status ?? row.send_status,
				sent_at: data.sent_at !== undefined ? data.sent_at : row.sent_at,
				provider_reference:
					data.provider_reference !== undefined
						? data.provider_reference
						: row.provider_reference,
				provider_metadata:
					data.provider_metadata !== undefined
						? data.provider_metadata
						: row.provider_metadata,
				last_error:
					data.last_error !== undefined ? data.last_error : row.last_error,
			};
			refunds.set(id, updated);
			return updated;
		},
		updateRefundStatusIfCurrent: async (id, statuses, data) => {
			const row = refunds.get(id);
			if (!row || !statuses.includes(row.status)) return null;
			const updated: StoredRefund = {
				...row,
				status: data.status,
				send_status: data.send_status ?? row.send_status,
				sent_at: data.sent_at !== undefined ? data.sent_at : row.sent_at,
				provider_reference:
					data.provider_reference !== undefined
						? data.provider_reference
						: row.provider_reference,
				provider_metadata:
					data.provider_metadata !== undefined
						? data.provider_metadata
						: row.provider_metadata,
				last_error:
					data.last_error !== undefined ? data.last_error : row.last_error,
			};
			refunds.set(id, updated);
			return updated;
		},
		lockCustomer: async () => {},
		findPayoutById: async (id) => payouts.get(id) ?? null,
		lockPayout: async (id) => payouts.get(id) ?? null,
		findPayoutSendState: async (id) => {
			const row = payouts.get(id);
			if (!row) return null;
			return {
				id: row.id,
				reference: row.originator_conversation_id,
				send_status: row.send_status,
				sent_at: row.sent_at,
			};
		},
		updatePayout: async (id, data) => {
			const row = payouts.get(id);
			if (!row) throw new Error(`Payout ${id} not found`);
			const updated: StoredPayout = {
				...row,
				send_status: data.send_status ?? row.send_status,
				sent_at: data.sent_at !== undefined ? data.sent_at : row.sent_at,
				conversation_id:
					data.conversation_id !== undefined
						? data.conversation_id
						: row.conversation_id,
				provider_reference:
					data.provider_reference !== undefined
						? data.provider_reference
						: row.provider_reference,
				provider_metadata:
					data.provider_metadata !== undefined
						? data.provider_metadata
						: row.provider_metadata,
				last_error:
					data.last_error !== undefined ? data.last_error : row.last_error,
			};
			payouts.set(id, updated);
			return updated;
		},
		updatePayoutStatusIfCurrent: async (id, statuses, data) => {
			const row = payouts.get(id);
			if (!row || !statuses.includes(row.status)) return null;
			const updated: StoredPayout = {
				...row,
				status: data.status,
				send_status: data.send_status ?? row.send_status,
				sent_at: data.sent_at !== undefined ? data.sent_at : row.sent_at,
				conversation_id:
					data.conversation_id !== undefined
						? data.conversation_id
						: row.conversation_id,
				provider_reference:
					data.provider_reference !== undefined
						? data.provider_reference
						: row.provider_reference,
				provider_metadata:
					data.provider_metadata !== undefined
						? data.provider_metadata
						: row.provider_metadata,
				last_error:
					data.last_error !== undefined ? data.last_error : row.last_error,
			};
			payouts.set(id, updated);
			return updated;
		},
	};
	// SAFETY: test double implements every InternalAdapter method called by neutral payment job handlers.
	const internalAdapter = partialInternalAdapter as InternalAdapter;

	const partialContext: Partial<PaymentContext> = {
		adapter: dbAdapter,
		internalAdapter,
		paymentRegistry: registry,
		logger: createTestLogger(),
	};
	// SAFETY: test context provides every field read by neutral payment job handlers.
	const context = partialContext as PaymentContext;

	return {
		registry,
		attempts,
		intents,
		receipts,
		refunds,
		payouts,
		events,
		dbAdapter,
		internalAdapter,
		context,
	};
};

const sampleAttempt = (
	overrides: Partial<PaymentAttemptRecord> = {},
): PaymentAttemptRecord => ({
	id: "pa_1",
	payment_intent_id: "pi_1",
	provider: TEST_PROVIDER,
	network: TEST_NETWORK,
	account: "174379",
	flow: "PUSH_PROMPT",
	status: "STARTED",
	reference: "pi_1",
	provider_reference: null,
	link_reference: null,
	payer_type: "phone",
	payer_identifier: "254712345678",
	payer_hash: null,
	payer_removed_at: null,
	amount: 10_000,
	currency: "KES",
	asset_id: TEST_ASSET,
	asset_symbol: "KES",
	asset_decimals: 2,
	asset_unit: "KES",
	asset_amount: 10_000n,
	asset_offset: 0n,
	asset_amount_received: 0n,
	next_action: null,
	last_error: null,
	raw: {},
	receipt_id: null,
	hint_reference: null,
	hint_checked_at: null,
	dunning_attempt: null,
	sent_at: null,
	checked_at: null,
	reconciliation_required_at: null,
	expires_at: new Date("2026-11-26T10:05:00.000Z"),
	watch_until: new Date("2026-11-27T10:00:00.000Z"),
	next_check_at: null,
	created_at: new Date("2026-11-26T10:00:00.000Z"),
	updated_at: new Date("2026-11-26T10:00:00.000Z"),
	...overrides,
});

test("send, refund.start, and payout.start run exactly once; a throw is stored as outcome_unknown and never resent", async () => {
	const sendSpy = vi.fn(async (_input: SendInput, _signal: AbortSignal) => {
		throw new ProviderUnavailableError({ source: 503 });
	});
	const refundSpy = vi.fn(
		async (_input: RefundStartInput, _signal: AbortSignal) => {
			throw new ProviderUnavailableError({ source: 503 });
		},
	);
	const payoutSpy = vi.fn(
		async (_input: PayoutStartInput, _signal: AbortSignal) => {
			throw new ProviderUnavailableError({ source: 503 });
		},
	);

	const adapter = createTestAdapter({
		collect: {
			...createTestAdapter().collect!,
			send: sendSpy,
		},
		refund: {
			start: refundSpy,
			query: async () => ({ status: "pending", raw: {} }),
		},
		payout: {
			start: payoutSpy,
			query: async () => ({ status: "pending", raw: {} }),
		},
	});

	const harness = createInMemoryHarness(adapter);
	harness.intents.set(
		"pi_1",
		makeStoredIntent("pi_1", PaymentIntentStatus.PROCESSING),
	);
	harness.attempts.set("pa_1", sampleAttempt());
	harness.receipts.set(
		"rcpt_re_1",
		makeStoredReceipt({
			id: "rcpt_re_1",
			provider: TEST_PROVIDER,
			network: TEST_NETWORK,
			asset_id: TEST_ASSET,
			asset_amount: "10000",
			provider_transaction_id: "RE_1_RCPT_1",
			payment_reference: "pi_1",
			amount: 10_000,
			status: "SETTLED",
			payment_intent_id: "pi_1",
			matched_invoice_id: null,
			raw: {},
		}),
	);
	harness.refunds.set(
		"re_1",
		makeStoredRefund({
			id: "re_1",
			payment_intent_id: "pi_1",
			provider: TEST_PROVIDER,
			amount: 5_000,
			status: RefundStatus.PROCESSING,
			reference: "re_1",
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			provider_reference: null,
			last_error: null,
		}),
	);
	harness.payouts.set(
		"po_1",
		makeStoredPayout({
			id: "po_1",
			provider: TEST_PROVIDER,
			amount: 5_000,
			currency: "KES",
			phone_number: "254712345678",
			status: PayoutStatus.PROCESSING,
			originator_conversation_id: "po_ref_1",
			conversation_id: null,
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			last_error: null,
		}),
	);

	const deps = {
		context: harness.context,
		adapter: harness.dbAdapter,
		internalAdapter: harness.internalAdapter,
		apiVersion: DEFAULT_VERSION,
	};

	const attemptRes1 = await handleAttemptSend({ attempt_id: "pa_1" }, deps);
	const attemptRes2 = await handleAttemptSend({ attempt_id: "pa_1" }, deps);
	expect(attemptRes1.status).toBe("outcome_unknown");
	expect(attemptRes2.status).toBe("already_sent");
	expect(harness.attempts.get("pa_1")?.status).toBe("OUTCOME_UNKNOWN");
	expect(sendSpy).toHaveBeenCalledTimes(1);

	const refundRes1 = await handleRefundSend({ refund_id: "re_1" }, deps);
	const refundRes2 = await handleRefundSend({ refund_id: "re_1" }, deps);
	expect(refundRes1.status).toBe("outcome_unknown");
	expect(refundRes2.status).toBe("skipped");
	expect(harness.refunds.get("re_1")).toMatchObject({
		send_status: ProviderRequestStatus.OUTCOME_UNKNOWN,
		last_error: { code: "reversal_outcome_unknown" },
		provider_metadata: {
			reversal_requested_at_ms: expect.any(Number),
			reversal_attempts: 1,
			initiation_outcome: "unknown",
		},
	});
	expect(refundSpy).toHaveBeenCalledTimes(1);

	const payoutRes1 = await handlePayoutSend({ payout_id: "po_1" }, deps);
	const payoutRes2 = await handlePayoutSend({ payout_id: "po_1" }, deps);
	expect(payoutRes1.status).toBe("outcome_unknown");
	expect(payoutRes2.status).toBe("skipped");
	expect(harness.payouts.get("po_1")?.send_status).toBe(
		ProviderRequestStatus.OUTCOME_UNKNOWN,
	);
	expect(payoutSpy).toHaveBeenCalledTimes(1);
});

test("a retried refund or payout job passes the same reference and causes at most one effect", async () => {
	const refundReferences: string[] = [];
	const refundEffects = new Set<string>();
	let refundCalls = 0;

	const payoutReferences: string[] = [];
	const payoutEffects = new Set<string>();
	let payoutCalls = 0;

	const adapter = createTestAdapter({
		refund: {
			start: async (input) => {
				refundCalls += 1;
				refundReferences.push(input.reference);
				expect(input.idempotencyKey).toBe(input.reference);
				if (refundCalls === 1) {
					return { kind: "not_sent", reason: "request_not_sent" };
				}
				refundEffects.add(input.reference);
				return { kind: "started", providerRefundReference: "rev_ok_1" };
			},
			query: async () => ({ status: "pending", raw: {} }),
		},
		payout: {
			start: async (input) => {
				payoutCalls += 1;
				payoutReferences.push(input.reference);
				expect(input.idempotencyKey).toBe(input.reference);
				if (payoutCalls === 1) {
					return { kind: "not_sent", reason: "request_not_sent" };
				}
				payoutEffects.add(input.reference);
				return { kind: "started", providerPayoutReference: "b2c_ok_1" };
			},
			query: async () => ({ status: "pending", raw: {} }),
		},
	});

	const harness = createInMemoryHarness(adapter);
	harness.receipts.set(
		"rcpt_re_retry",
		makeStoredReceipt({
			id: "rcpt_re_retry",
			provider: TEST_PROVIDER,
			network: TEST_NETWORK,
			asset_id: TEST_ASSET,
			asset_amount: "5000",
			provider_transaction_id: "RE_RETRY_RCPT_1",
			payment_reference: "pi_1",
			amount: 5_000,
			status: "SETTLED",
			payment_intent_id: "pi_1",
			matched_invoice_id: null,
			raw: {},
		}),
	);
	harness.refunds.set(
		"re_retry",
		makeStoredRefund({
			id: "re_retry",
			payment_intent_id: "pi_1",
			provider: TEST_PROVIDER,
			amount: 5_000,
			status: RefundStatus.PROCESSING,
			reference: "re_stable_ref_1",
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			provider_reference: null,
			last_error: null,
		}),
	);
	harness.payouts.set(
		"po_retry",
		makeStoredPayout({
			id: "po_retry",
			provider: TEST_PROVIDER,
			amount: 5_000,
			currency: "KES",
			phone_number: "254712345678",
			status: PayoutStatus.PROCESSING,
			originator_conversation_id: "po_stable_ref_1",
			conversation_id: null,
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			last_error: null,
		}),
	);

	const deps = {
		context: harness.context,
		adapter: harness.dbAdapter,
		internalAdapter: harness.internalAdapter,
		apiVersion: DEFAULT_VERSION,
	};

	await expect(
		handleRefundSend({ refund_id: "re_retry" }, deps),
	).rejects.toThrow();
	const released = harness.refunds.get("re_retry");
	expect(released).toMatchObject({
		send_status: ProviderRequestStatus.NOT_SENT,
		sent_at: null,
		provider_metadata: { reversal_attempts: 1 },
	});
	expect(released?.provider_metadata).not.toMatchObject({
		reversal_requested_at_ms: expect.anything(),
	});
	const refundSecond = await handleRefundSend({ refund_id: "re_retry" }, deps);
	const refundThird = await handleRefundSend({ refund_id: "re_retry" }, deps);
	expect(refundSecond.status).toBe("started");
	expect(refundThird.status).toBe("skipped");
	expect(refundReferences).toEqual(["re_stable_ref_1", "re_stable_ref_1"]);
	expect(refundEffects.size).toBe(1);

	await expect(
		handlePayoutSend({ payout_id: "po_retry" }, deps),
	).rejects.toThrow();
	expect(harness.payouts.get("po_retry")?.send_status).toBe(
		ProviderRequestStatus.NOT_SENT,
	);
	const payoutSecond = await handlePayoutSend({ payout_id: "po_retry" }, deps);
	const payoutThird = await handlePayoutSend({ payout_id: "po_retry" }, deps);
	expect(payoutSecond.status).toBe("started");
	expect(payoutThird.status).toBe("skipped");
	expect(payoutReferences).toEqual(["po_stable_ref_1", "po_stable_ref_1"]);
	expect(payoutEffects.size).toBe(1);
});

test("handleRefundSend passes settled receipt provider_transaction_id rather than attempt CheckoutRequestID", async () => {
	const seenReceipts: string[] = [];
	const adapter = createTestAdapter({
		refund: {
			start: async (input) => {
				seenReceipts.push(input.receipt);
				return { kind: "started", providerRefundReference: "rev_orig_1" };
			},
			query: async () => ({ status: "pending", raw: {} }),
		},
	});
	const harness = createInMemoryHarness(adapter);
	harness.attempts.set(
		"pa_settled_1",
		sampleAttempt({
			id: "pa_settled_1",
			payment_intent_id: "pi_settled_1",
			status: "SUCCEEDED",
			provider_reference: "ws_CO_CHECKOUT_NOT_RECEIPT",
			receipt_id: "rcpt_settled_1",
		}),
	);
	harness.receipts.set(
		"rcpt_settled_1",
		makeStoredReceipt({
			id: "rcpt_settled_1",
			provider: TEST_PROVIDER,
			network: TEST_NETWORK,
			asset_id: TEST_ASSET,
			asset_amount: "10000",
			provider_transaction_id: "NLJ7RT61SV",
			payment_reference: "pi_settled_1",
			amount: 10_000,
			status: "SETTLED",
			payment_intent_id: "pi_settled_1",
			matched_invoice_id: null,
			raw: {},
		}),
	);
	harness.refunds.set(
		"re_receipt_test",
		makeStoredRefund({
			id: "re_receipt_test",
			payment_intent_id: "pi_settled_1",
			provider: TEST_PROVIDER,
			amount: 10_000,
			status: RefundStatus.PROCESSING,
			reference: "ref_receipt_test",
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			provider_reference: null,
			last_error: null,
		}),
	);

	const res = await handleRefundSend(
		{ refund_id: "re_receipt_test" },
		{
			context: harness.context,
			adapter: harness.dbAdapter,
			internalAdapter: harness.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		},
	);
	expect(res.status).toBe("started");
	expect(seenReceipts).toEqual(["NLJ7RT61SV"]);
});

test("handleRefundSend parks as awaiting_receipt instead of passing payment_intent_id when no settled receipt exists", async () => {
	const startFn = vi.fn(async () => ({
		kind: "started" as const,
		providerRefundReference: "rev_never",
	}));
	const adapter = createTestAdapter({
		refund: {
			start: startFn,
			query: async () => ({ status: "pending", raw: {} }),
		},
	});
	const harness = createInMemoryHarness(adapter);
	harness.refunds.set(
		"re_no_receipt",
		makeStoredRefund({
			id: "re_no_receipt",
			payment_intent_id: "pi_no_receipt",
			provider: TEST_PROVIDER,
			amount: 5_000,
			status: RefundStatus.PROCESSING,
			reference: "ref_no_receipt",
			send_status: ProviderRequestStatus.NOT_SENT,
			sent_at: null,
			provider_reference: null,
			provider_metadata: {},
			last_error: null,
		}),
	);

	const res = await handleRefundSend(
		{ refund_id: "re_no_receipt" },
		{
			context: harness.context,
			adapter: harness.dbAdapter,
			internalAdapter: harness.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		},
	);
	expect(res).toEqual({
		status: "awaiting_receipt",
		refundId: "re_no_receipt",
	});
	expect(startFn).not.toHaveBeenCalled();
	expect(harness.refunds.get("re_no_receipt")?.send_status).toBe(
		ProviderRequestStatus.NOT_SENT,
	);
	expect(harness.refunds.get("re_no_receipt")?.provider_metadata).toEqual({
		awaiting_receipt: true,
		awaiting_receipt_since_ms: expect.any(Number),
	});
});
