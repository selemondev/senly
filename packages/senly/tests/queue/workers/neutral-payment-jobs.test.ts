import { ProviderUnavailableError } from "@senly/errors";
import type { PaymentError } from "@senly/errors/types";
import { subscribeToLogs } from "@senly/logger";
import {
	ProviderEventRecordStatus,
	ProviderRequestStatus,
	ProviderWatchCursorStatus,
} from "@senly/machines";
import { PaymentIntentStatus, PayoutStatus, RefundStatus } from "@senly/shared";
import type { JobsOptions } from "bullmq";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import * as z from "zod";

import { runWithClock } from "@/core/context/clock";
import type {
	PaymentProviderAdapter,
	PayoutStartInput,
	RefundStartInput,
	SendInput,
} from "@/core/payments/contract";
import {
	paymentLineForAttempt,
	paymentLineOptionsFor,
} from "@/core/payments/payment-line";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import { createDarajaAdapter } from "@/core/providers/daraja";
import type { DarajaSettings } from "@/core/providers/daraja/settings";
import { findIssuedTransactionStatusQuery } from "@/core/providers/daraja/status-query";
import type { DarajaClient } from "@/core/providers/daraja/types";
import { loadBullmq } from "@/core/queue/bullmq";
import { UNRESOLVABLE_NETWORK_DELAY_MS } from "@/core/queue/constant";
import {
	attemptCheckJobId,
	attemptExpireJobId,
	enqueueAttemptCheckJob,
} from "@/core/queue/queues/jobs";
import {
	type DelayableJob,
	handleAttemptCheck,
	handleAttemptExpire,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import { handlePayoutSend } from "@/core/queue/workers/neutral-payouts";
import {
	handleNetworkCheck,
	handleObserve,
	handleReceiptVerify,
} from "@/core/queue/workers/neutral-receipts";
import { handleRefundSend } from "@/core/queue/workers/neutral-refunds";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	AttemptCheckJobData,
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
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

const heldNetworkAdapter = (): PaymentProviderAdapter => {
	const base = createTestAdapter();
	const [network] = base.describe().networks;
	return createTestAdapter({
		describe: () => ({
			...base.describe(),
			networks: [
				{
					...network!,
					flow: "PAYER_TRANSFER",
					window: {
						expiresAfterMs: 300_000,
						minExpiresAfterMs: 60_000,
						watchGraceMs: 3_600_000,
						minWatchGraceMs: 600_000,
					},
				},
			],
		}),
		collect: {
			...base.collect!,
			lookup: async () => ({
				status: "final",
				transfers: [
					{
						kind: "transfer",
						transaction: "TX_HELD_1",
						origin: null,
						network: TEST_NETWORK,
						assetId: TEST_ASSET,
						receipt: "TX_HELD_1",
						from: "254712345678",
						to: "174379",
						amount: 10_000n,
						matchKeys: ["INV-1"],
						occurredAt: new Date("2026-11-26T10:02:00.000Z"),
						trust: "final",
						facts: {},
					},
				],
			}),
		},
		observe: {
			streams: () => [],
			head: async (_stream, at) => ({
				position: { order: 0n, token: "" },
				headTime: at,
				latestTime: at,
			}),
			scan: async (input) => ({
				facts: [],
				dropped: [],
				next: input.upTo,
				nextTime: input.now,
			}),
		},
	});
};

const makeStoredIntent = (
	id: string,
	status: PaymentIntentStatus,
	_lastError: PaymentError | null = null,
): StoredIntent => {
	const partial: Partial<StoredIntent> = {
		id,
		status,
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

const recordingPaymentQueue = () => {
	const jobs = new Map<
		string,
		{ data: PaymentJobData; state: "waiting" | "delayed" }
	>();
	const payment = {
		add: async (_name: string, data: PaymentJobData, opts?: JobsOptions) => {
			const jobId = String(opts?.jobId);
			if (!jobs.has(jobId)) {
				jobs.set(jobId, {
					data,
					state: (opts?.delay ?? 0) > 0 ? "delayed" : "waiting",
				});
			}
			return {};
		},
		getJob: async (jobId: string) => jobs.get(jobId),
		getJobState: async (jobId: string) => jobs.get(jobId)?.state ?? "unknown",
		remove: async (jobId: string) => {
			jobs.delete(jobId);
			return 1;
		},
	};
	// SAFETY: neutral attempt handlers only call add, getJob, getJobState and remove on the payment queue.
	const queues: InternalQueues = { payment } as never;
	const checkData = (attemptId: string): AttemptCheckJobData => {
		const job = jobs.get(attemptCheckJobId(attemptId))?.data;
		if (job?.type !== "attempt_check") {
			throw new Error(`No attempt_check job queued for ${attemptId}`);
		}
		return job.data;
	};
	return { jobs, queues, checkData };
};

const failFirstReferenceWrite = (internalAdapter: InternalAdapter) => {
	let failed = false;
	const extended: InternalAdapter = {
		...internalAdapter,
		updatePaymentAttemptStatusIfCurrent: async (id, statuses, data) => {
			if (!failed && data.provider_reference) {
				failed = true;
				throw new Error("connection reset while saving provider_reference");
			}
			return internalAdapter.updatePaymentAttemptStatusIfCurrent(
				id,
				statuses,
				data,
			);
		},
	};
	return extended;
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("neutral payment job handlers", () => {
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

	test("an STK send aborted by core's signal is stored as OUTCOME_UNKNOWN, never resent, and fails after 300_000 ms", async () => {
		let receivedSignal: AbortSignal | undefined;
		const sendSpy = vi.fn(async (_input: SendInput, signal: AbortSignal) => {
			receivedSignal = signal;
			return new Promise<never>(() => {});
		});

		const adapter = createTestAdapter({
			collect: {
				...createTestAdapter().collect!,
				send: sendSpy,
			},
		});
		const harness = createInMemoryHarness(adapter);
		const t0 = new Date("2026-11-26T10:00:00.000Z");
		harness.intents.set(
			"pi_abort",
			makeStoredIntent("pi_abort", PaymentIntentStatus.PROCESSING),
		);
		harness.attempts.set(
			"pa_abort",
			sampleAttempt({
				id: "pa_abort",
				payment_intent_id: "pi_abort",
				reference: "pi_abort",
				created_at: t0,
				updated_at: t0,
			}),
		);

		const deps = {
			context: harness.context,
			adapter: harness.dbAdapter,
			internalAdapter: harness.internalAdapter,
			apiVersion: DEFAULT_VERSION,
			sendTimeoutMs: 20,
		};

		const sent = await runWithClock({ testClockId: null, now: () => t0 }, () =>
			handleAttemptSend({ attempt_id: "pa_abort" }, deps),
		);
		expect(sent.status).toBe("outcome_unknown");
		expect(receivedSignal?.aborted).toBe(true);
		expect(harness.attempts.get("pa_abort")?.status).toBe("OUTCOME_UNKNOWN");
		expect(sendSpy).toHaveBeenCalledTimes(1);

		const resent = await runWithClock(
			{ testClockId: null, now: () => new Date(t0.getTime() + 1_000) },
			() => handleAttemptSend({ attempt_id: "pa_abort" }, deps),
		);
		expect(resent.status).toBe("already_sent");
		expect(sendSpy).toHaveBeenCalledTimes(1);

		const beforeDeadline = await runWithClock(
			{ testClockId: null, now: () => new Date(t0.getTime() + 299_999) },
			() => handleAttemptCheck({ attempt_id: "pa_abort" }, deps),
		);
		expect(beforeDeadline.status).toBe("waiting_unknown_outcome");
		expect(harness.attempts.get("pa_abort")?.status).toBe("OUTCOME_UNKNOWN");
		expect(harness.intents.get("pi_abort")?.status).toBe(
			PaymentIntentStatus.PROCESSING,
		);

		const atDeadline = await runWithClock(
			{ testClockId: null, now: () => new Date(t0.getTime() + 300_000) },
			() => handleAttemptCheck({ attempt_id: "pa_abort" }, deps),
		);
		expect(atDeadline.status).toBe("failed_unknown_outcome");
		expect(harness.attempts.get("pa_abort")?.status).toBe("FAILED");
		expect(harness.intents.get("pi_abort")?.status).toBe(
			PaymentIntentStatus.REQUIRES_CONFIRMATION,
		);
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
		const refundSecond = await handleRefundSend(
			{ refund_id: "re_retry" },
			deps,
		);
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
		const payoutSecond = await handlePayoutSend(
			{ payout_id: "po_retry" },
			deps,
		);
		const payoutThird = await handlePayoutSend({ payout_id: "po_retry" }, deps);
		expect(payoutSecond.status).toBe("started");
		expect(payoutThird.status).toBe("skipped");
		expect(payoutReferences).toEqual(["po_stable_ref_1", "po_stable_ref_1"]);
		expect(payoutEffects.size).toBe(1);
	});

	test("a pending lookup with seen transfers keeps them on record and does not settle the attempt", async () => {
		const seenTime = new Date("2026-11-26T10:02:00.000Z");
		const adapter = createTestAdapter({
			collect: {
				...createTestAdapter().collect!,
				lookup: async () => ({
					status: "pending",
					transfers: [
						{
							kind: "transfer",
							transaction: "TX_SEEN_1",
							origin: null,
							network: TEST_NETWORK,
							assetId: TEST_ASSET,
							receipt: "TX_SEEN_1",
							from: "254712345678",
							to: "174379",
							amount: 10_000n,
							matchKeys: ["INV-1"],
							occurredAt: seenTime,
							trust: "seen",
							facts: { confirmations: 1 },
						},
					],
				}),
			},
		});

		const harness = createInMemoryHarness(adapter);
		harness.attempts.set(
			"pa_seen",
			sampleAttempt({
				id: "pa_seen",
				status: "PENDING",
				provider_reference: "ws_CO_seen",
			}),
		);
		harness.receipts.set(
			"rcpt_1",
			makeStoredReceipt({
				id: "rcpt_1",
				provider: TEST_PROVIDER,
				network: TEST_NETWORK,
				asset_id: TEST_ASSET,
				asset_amount: "10000",
				provider_transaction_id: "TX_SEEN_1",
				payment_reference: "INV-1",
				amount: 10_000,
				status: "DETECTED",
				payment_intent_id: null,
				matched_invoice_id: null,
				raw: { verification: { status: "pending" } },
			}),
		);

		const deps = {
			context: harness.context,
			adapter: harness.dbAdapter,
			internalAdapter: harness.internalAdapter,
			apiVersion: DEFAULT_VERSION,
		};

		const res = await handleReceiptVerify(
			{ receipt_id: "rcpt_1", attempt: 0, flow: "UNSOLICITED" },
			deps,
		);
		expect(res.status).toBe("pending");
		expect(res).toMatchObject({ seenTransfers: 1, settled: false });

		const savedReceipt = harness.receipts.get("rcpt_1");
		expect(savedReceipt?.status).toBe("DETECTED");
		expect(savedReceipt?.payment_intent_id).toBeNull();
		const parsedRaw = verificationSchema.safeParse(savedReceipt?.raw);
		expect(parsedRaw.success).toBe(true);
		const verification = parsedRaw.success
			? parsedRaw.data.verification
			: undefined;
		expect(verification?.trust).toBe("seen");
		expect(verification?.seen_transfers).toHaveLength(1);
		expect(harness.attempts.get("pa_seen")?.status).toBe("PENDING");
	});

	test("a final transfer on a network whose check holds settlement goes to review instead of settling", async () => {
		const adapter = heldNetworkAdapter();
		const harness = createInMemoryHarness(adapter);
		harness.receipts.set(
			"rcpt_held",
			makeStoredReceipt({
				id: "rcpt_held",
				provider: TEST_PROVIDER,
				network: TEST_NETWORK,
				asset_id: TEST_ASSET,
				asset_amount: "10000",
				provider_transaction_id: "TX_HELD_1",
				payment_reference: "INV-1",
				amount: 10_000,
				status: "DETECTED",
				payment_intent_id: null,
				matched_invoice_id: null,
				raw: {},
			}),
		);
		const checkedAt = new Date("2026-11-26T10:00:00.000Z");

		const res = await handleReceiptVerify(
			{ receipt_id: "rcpt_held", attempt: 0, flow: "PAYER_TRANSFER" },
			{
				context: harness.context,
				adapter: harness.dbAdapter,
				internalAdapter: {
					...harness.internalAdapter,
					findProviderNetworkHealth: async () => ({
						provider: TEST_PROVIDER,
						network: TEST_NETWORK,
						status: "unhealthy",
						code: "ASSET_HELD_BY_ISSUER",
						hold_settlement: true,
						checked_at: checkedAt,
						healthy_since: null,
						outage_started_at: checkedAt,
						updated_at: checkedAt,
					}),
				},
				apiVersion: DEFAULT_VERSION,
			},
		);

		expect(res).toMatchObject({ status: "final", matched: false });
		expect(harness.receipts.get("rcpt_held")).toMatchObject({
			status: "NEEDS_REVIEW",
			review_reason: "settlement_held",
			payment_intent_id: null,
		});
	});

	test("a network recovering from a settlement hold settles held receipts whose attempts are live and leaves the rest in review", async () => {
		const harness = createInMemoryHarness(heldNetworkAdapter());
		const recoveredAt = new Date("2026-11-26T11:00:00.000Z");
		harness.intents.set("pi_held", {
			...makeStoredIntent("pi_held", PaymentIntentStatus.REQUIRES_ACTION),
			amount: 10_000,
			currency: "KES",
		});
		harness.attempts.set(
			"pa_held",
			sampleAttempt({
				id: "pa_held",
				payment_intent_id: "pi_held",
				reference: "pi_held",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
			}),
		);
		const heldReceipt = (id: string, reference: string) =>
			makeStoredReceipt({
				id,
				provider: TEST_PROVIDER,
				network: TEST_NETWORK,
				asset_id: TEST_ASSET,
				asset_amount: "10000",
				provider_transaction_id: `TX_${id}`,
				payment_reference: reference,
				amount: 10_000,
				status: "NEEDS_REVIEW",
				review_reason: "settlement_held",
				payment_intent_id: null,
				matched_invoice_id: null,
				raw: { transaction: `TX_${id}` },
			});
		harness.receipts.set("rcpt_live", heldReceipt("rcpt_live", "pi_held"));
		harness.receipts.set("rcpt_orphan", heldReceipt("rcpt_orphan", "nobody"));
		const internalAdapter: InternalAdapter = {
			...harness.internalAdapter,
			findPaymentIntentById: async (id) => harness.intents.get(id) ?? null,
			setPaymentIntentLatestAttempt: async () => {},
			findProviderNetworkHealth: async () => null,
			extendLivePayerTransferAttemptsForNetwork: async () => [],
			recordProviderNetworkHealth: async () => ({
				record: {
					provider: TEST_PROVIDER,
					network: TEST_NETWORK,
					status: "healthy",
					code: null,
					hold_settlement: false,
					checked_at: recoveredAt,
					healthy_since: recoveredAt,
					outage_started_at: null,
					updated_at: recoveredAt,
				},
				previousStatus: "unhealthy",
				previousOutageStartedAt: new Date("2026-11-26T10:00:00.000Z"),
				transition: "recovered",
				outageDurationMs: 3_600_000,
			}),
			listPaymentReceiptsInReview: async (query) =>
				[...harness.receipts.values()].filter(
					(row) =>
						row.provider === query.provider &&
						row.network === query.network &&
						row.status === "NEEDS_REVIEW" &&
						row.review_reason === query.review_reason,
				),
		};

		const res = await runWithClock(
			{ testClockId: null, now: () => recoveredAt },
			() =>
				handleNetworkCheck(
					{
						provider: TEST_PROVIDER,
						network: TEST_NETWORK,
						slug: TEST_NETWORK,
					},
					{
						context: { ...harness.context, internalAdapter },
						adapter: harness.dbAdapter,
						internalAdapter,
						apiVersion: DEFAULT_VERSION,
					},
				),
		);

		expect(res).toMatchObject({
			transition: "recovered",
			heldReleased: { released: 2, settled: 1 },
		});
		expect(harness.receipts.get("rcpt_live")?.payment_intent_id).toBe(
			"pi_held",
		);
		expect(harness.attempts.get("pa_held")?.status).toBe("SUCCEEDED");
		expect(harness.receipts.get("rcpt_orphan")).toMatchObject({
			status: "NEEDS_REVIEW",
			review_reason: "settlement_held",
		});
	});

	test("a job for an unresolvable network is delayed by 60 s without consuming a retry and logs at error", async () => {
		await loadBullmq();
		const harness = createInMemoryHarness();
		harness.attempts.set(
			"pa_unknown_net",
			sampleAttempt({ id: "pa_unknown_net", network: "solana:mainnet" }),
		);
		const moveToDelayed = vi.fn<DelayableJob["moveToDelayed"]>(async () => {});
		const job: DelayableJob = {
			queueName: "senly-payment-process",
			id: "attempt-send-pa_unknown_net",
			name: "payment:attempt_send",
			moveToDelayed,
		};
		const logged: Array<{ level: string; serialized: string }> = [];
		const unsubscribe = subscribeToLogs((entry) => {
			logged.push({
				level: String(entry.level ?? ""),
				serialized: JSON.stringify(entry),
			});
		});

		try {
			const before = Date.now();
			const error = await handleAttemptSend(
				{ attempt_id: "pa_unknown_net", network: "solana:mainnet" },
				{
					context: harness.context,
					adapter: harness.dbAdapter,
					internalAdapter: harness.internalAdapter,
					apiVersion: DEFAULT_VERSION,
					job,
					token: "tok-net",
				},
			).catch((caught: Error) => caught);

			expect(error).toBeInstanceOf(Error);
			expect(error instanceof Error ? error.name : "").toBe("DelayedError");
			expect(moveToDelayed).toHaveBeenCalledTimes(1);
			const [delayedUntil, token] = moveToDelayed.mock.calls[0] ?? [];
			expect(token).toBe("tok-net");
			expect(delayedUntil).toBeGreaterThanOrEqual(
				before + UNRESOLVABLE_NETWORK_DELAY_MS - 10,
			);
			expect(delayedUntil).toBeLessThanOrEqual(
				Date.now() + UNRESOLVABLE_NETWORK_DELAY_MS + 1_000,
			);
			expect(
				logged.some(
					(entry) =>
						entry.level === "error" &&
						entry.serialized.includes("solana:mainnet"),
				),
			).toBe(true);
		} finally {
			unsubscribe();
		}
	});

	test("handleAttemptExpire compares wall-clock cursor updated_at so block-numbered streams expire cleanly", async () => {
		const watchUntil = new Date("2026-11-26T10:10:00.000Z");
		const observedAfterLag = new Date(watchUntil.getTime() + 180_000);
		const adapter = createTestAdapter({
			observe: {
				streams: () => [
					{
						id: "blocks",
						network: TEST_NETWORK,
						activeEveryMs: 10_000,
						idleEveryMs: 60_000,
						historyMs: 3_600_000,
					},
				],
				head: async () => ({
					position: { order: 21_500_000n, token: "0xabc" },
					headTime: observedAfterLag,
					latestTime: observedAfterLag,
				}),
				scan: async () => ({
					facts: [],
					dropped: [],
					next: { order: 21_500_000n, token: "0xabc" },
					nextTime: observedAfterLag,
					done: true,
				}),
			},
		});
		const harness = createInMemoryHarness(adapter);
		let released = false;
		const extendedInternal: Partial<InternalAdapter> = {
			...harness.internalAdapter,
			findProviderWatchCursor: async () => ({
				id: "cur_1",
				provider: TEST_PROVIDER,
				network: TEST_NETWORK,
				account: "174379",
				stream: "blocks",
				status: "ACTIVE",
				position: { order: 21_500_000n, token: "0xabc" },
				created_at: watchUntil,
				updated_at: observedAfterLag,
			}),
			findPaymentReceiptsByReference: async () => [],
			releasePaymentAttemptMatchKeys: async () => {
				released = true;
				return 1;
			},
		};
		// SAFETY: extends harness internalAdapter with watch cursor and match key methods for expire test.
		const internalAdapter = extendedInternal as InternalAdapter;
		harness.intents.set(
			"pi_block_exp",
			makeStoredIntent("pi_block_exp", PaymentIntentStatus.PROCESSING),
		);
		harness.attempts.set(
			"pa_block_exp",
			sampleAttempt({
				id: "pa_block_exp",
				payment_intent_id: "pi_block_exp",
				flow: "PAYER_TRANSFER",
				status: "PENDING",
				watch_until: watchUntil,
			}),
		);

		const res = await runWithClock(
			{ testClockId: null, now: () => observedAfterLag },
			() =>
				handleAttemptExpire(
					{ attempt_id: "pa_block_exp", network: TEST_NETWORK },
					{
						context: harness.context,
						adapter: harness.dbAdapter,
						internalAdapter,
						apiVersion: DEFAULT_VERSION,
					},
				),
		);
		expect(res.status).toBe("expired");
		expect(released).toBe(true);
		expect(harness.attempts.get("pa_block_exp")?.status).toBe("FAILED");
	});

	test("an expire job whose attempt network recovery extended mid-run is delayed to the new hold time, then expires it", async () => {
		await loadBullmq();
		const oldHold = new Date("2026-11-26T10:00:00.000Z");
		const newHold = new Date("2026-11-26T10:10:00.000Z");
		const harness = createInMemoryHarness(createTestAdapter());
		harness.intents.set(
			"pi_extended",
			makeStoredIntent("pi_extended", PaymentIntentStatus.PROCESSING),
		);
		const stale = sampleAttempt({
			id: "pa_extended",
			payment_intent_id: "pi_extended",
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			expires_at: oldHold,
			watch_until: oldHold,
		});
		harness.attempts.set("pa_extended", {
			...stale,
			expires_at: newHold,
			watch_until: newHold,
		});
		const base: Partial<InternalAdapter> = {
			...harness.internalAdapter,
			findPaymentReceiptsByReference: async () => [],
			releasePaymentAttemptMatchKeys: async () => 0,
		};
		let reads = 0;
		const extendedMidRun: Partial<InternalAdapter> = {
			...base,
			findPaymentAttempt: async (id) => {
				reads += 1;
				return reads === 1 ? stale : (harness.attempts.get(id) ?? null);
			},
		};
		const moveToDelayed = vi.fn<DelayableJob["moveToDelayed"]>(async () => {});
		const job: DelayableJob = {
			queueName: "senly-payment-process",
			id: attemptExpireJobId("pa_extended"),
			name: "payment:attempt_expire",
			moveToDelayed,
		};
		const deps = (internalAdapter: Partial<InternalAdapter>) => ({
			context: harness.context,
			adapter: harness.dbAdapter,
			// SAFETY: extends the harness internalAdapter with the reads attempt expiry makes.
			internalAdapter: internalAdapter as InternalAdapter,
			apiVersion: DEFAULT_VERSION,
			job,
			token: "tok-extended",
		});

		const error = await runWithClock(
			{ testClockId: null, now: () => new Date(oldHold.getTime() + 60_000) },
			() =>
				handleAttemptExpire(
					{ attempt_id: "pa_extended", network: TEST_NETWORK },
					deps(extendedMidRun),
				),
		).catch((caught: Error) => caught);

		expect(error instanceof Error ? error.name : "").toBe("DelayedError");
		expect(moveToDelayed).toHaveBeenCalledWith(
			newHold.getTime(),
			"tok-extended",
		);
		expect(harness.attempts.get("pa_extended")?.status).toBe("PENDING");

		const res = await runWithClock(
			{ testClockId: null, now: () => new Date(newHold.getTime() + 60_000) },
			() =>
				handleAttemptExpire(
					{ attempt_id: "pa_extended", network: TEST_NETWORK },
					deps(base),
				),
		);
		expect(res.status).toBe("expired");
		expect(harness.attempts.get("pa_extended")?.status).toBe("FAILED");
	});

	test("a backfilled prompt attempt that outlives its give-up time gets an expire job and is expired", async () => {
		const createdAt = new Date("2026-11-25T08:00:00.000Z");
		const giveUpAt = new Date(createdAt.getTime() + 86_400_000);
		const checkedAt = new Date(giveUpAt.getTime() + 3_600_000);
		const adapter = createTestAdapter({
			collect: {
				...createTestAdapter().collect!,
				query: async () => ({ status: "pending", raw: {} }),
			},
		});
		const harness = createInMemoryHarness(adapter);
		harness.intents.set(
			"pi_backfilled",
			makeStoredIntent("pi_backfilled", PaymentIntentStatus.PROCESSING),
		);
		harness.attempts.set(
			"pa_backfilled",
			sampleAttempt({
				id: "pa_backfilled",
				payment_intent_id: "pi_backfilled",
				flow: "PUSH_PROMPT",
				status: "PENDING",
				provider_reference: "ws_CO_backfilled",
				created_at: createdAt,
				expires_at: new Date(createdAt.getTime() + 300_000),
				watch_until: giveUpAt,
			}),
		);
		const extendedInternal: Partial<InternalAdapter> = {
			...harness.internalAdapter,
			listProviderCallbackFacts: async () => [],
			findPaymentReceiptsByReference: async () => [],
			releasePaymentAttemptMatchKeys: async () => 0,
		};
		// SAFETY: extends the harness internalAdapter with the reads attempt check and expiry make.
		const internalAdapter = extendedInternal as InternalAdapter;
		const { jobs, queues } = recordingPaymentQueue();
		const deps = {
			context: harness.context,
			adapter: harness.dbAdapter,
			internalAdapter,
			queues,
			apiVersion: DEFAULT_VERSION,
		};

		await runWithClock({ testClockId: null, now: () => checkedAt }, () =>
			handleAttemptCheck(
				{ attempt_id: "pa_backfilled", attempt: 4, network: TEST_NETWORK },
				deps,
			),
		);

		expect(jobs.get(attemptCheckJobId("pa_backfilled"))).toBeUndefined();
		const expireJob = jobs.get(attemptExpireJobId("pa_backfilled"))?.data;
		expect(expireJob).toEqual({
			type: "attempt_expire",
			data: { attempt_id: "pa_backfilled", network: TEST_NETWORK },
		});

		const res = await runWithClock(
			{ testClockId: null, now: () => checkedAt },
			() =>
				handleAttemptExpire(
					{ attempt_id: "pa_backfilled", network: TEST_NETWORK },
					deps,
				),
		);
		expect(res.status).toBe("expired");
		expect(harness.attempts.get("pa_backfilled")?.status).toBe("FAILED");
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

	test("handleAttemptSend records next_check_at during the pre-send claim transaction", async () => {
		const start = new Date("2026-11-26T12:00:00.000Z");
		let observedNextCheckAt: Date | null | undefined;
		const harness = createInMemoryHarness();
		const adapter = createTestAdapter({
			collect: {
				...createTestAdapter().collect!,
				send: async () => {
					observedNextCheckAt = harness.attempts.get("pa_claim")?.next_check_at;
					return { kind: "started", providerReference: "ws_CO_claim" };
				},
			},
		});
		harness.registry.register(adapter);
		harness.attempts.set("pa_claim", sampleAttempt({ id: "pa_claim" }));
		harness.intents.set(
			"pi_1",
			makeStoredIntent("pi_1", PaymentIntentStatus.PROCESSING),
		);

		await runWithClock({ testClockId: null, now: () => start }, () =>
			handleAttemptSend(
				{ attempt_id: "pa_claim", network: TEST_NETWORK },
				{
					context: harness.context,
					adapter: harness.dbAdapter,
					internalAdapter: harness.internalAdapter,
					apiVersion: DEFAULT_VERSION,
				},
			),
		);

		expect(observedNextCheckAt).toEqual(new Date(start.getTime() + 30_000));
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

	test("handleAttemptCheck scopes stored callback facts to the current attempt provider_reference", async () => {
		const observedQueries: Array<{
			providerReference: string | null;
			eventCount: number;
		}> = [];
		const adapter = createTestAdapter({
			collect: {
				...createTestAdapter().collect!,
				query: async (input) => {
					observedQueries.push({
						providerReference: input.providerReference,
						eventCount: input.events.length,
					});
					return { status: "pending", raw: {} };
				},
			},
		});
		const harness = createInMemoryHarness(adapter);
		const storedCallbackFacts = [
			{
				payment_intent_id: "pi_retry_attempt",
				provider_reference: "ws_CO_attempt_1",
				route: "/providers/daraja/stk/callback",
				receivedAt: new Date("2026-11-26T10:00:00.000Z"),
				facts: {
					callback_kind: "stk",
					provider_code: "1032",
				},
			},
		];
		const extendedInternal: Partial<InternalAdapter> = {
			...harness.internalAdapter,
			listProviderCallbackFacts: async (where) =>
				storedCallbackFacts.flatMap((entry) =>
					(!where.payment_intent_id ||
						entry.payment_intent_id === where.payment_intent_id) &&
					(!where.provider_reference ||
						entry.provider_reference === where.provider_reference)
						? [
								{
									route: entry.route,
									receivedAt: entry.receivedAt,
									facts: entry.facts,
								},
							]
						: [],
				),
		};
		// SAFETY: extends test harness with filtered callback facts lookup.
		const internalAdapter = extendedInternal as InternalAdapter;
		harness.intents.set(
			"pi_retry_attempt",
			makeStoredIntent("pi_retry_attempt", PaymentIntentStatus.PROCESSING),
		);
		harness.attempts.set(
			"pa_attempt_2",
			sampleAttempt({
				id: "pa_attempt_2",
				payment_intent_id: "pi_retry_attempt",
				status: "PENDING",
				provider_reference: "ws_CO_attempt_2",
			}),
		);

		const res = await handleAttemptCheck(
			{ attempt_id: "pa_attempt_2", attempt: 0, network: TEST_NETWORK },
			{
				context: harness.context,
				adapter: harness.dbAdapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
			},
		);

		expect(res.status).toBe("pending");
		expect(harness.attempts.get("pa_attempt_2")?.status).toBe("PENDING");
		expect(observedQueries).toEqual([
			{ providerReference: "ws_CO_attempt_2", eventCount: 0 },
		]);
	});

	test("Daraja collect.lookup records issued TSQ in Redis and ignores unverified STK callbacks", async () => {
		const redisStore = new Map<string, string>();
		const fakeRedis = {
			get: async <T>(key: string): Promise<T | null> => {
				const raw = redisStore.get(key);
				if (raw === undefined) return null;
				// SAFETY: fakeRedis stores JSON written by set<T> under the same key.
				return JSON.parse(raw) as T;
			},
			set: async <T>(key: string, value: T): Promise<void> => {
				redisStore.set(key, JSON.stringify(value));
			},
		};
		const tsqCalls: string[] = [];
		const partialClient: Partial<DarajaClient> = {
			transactionStatusQuery: async (request) => {
				tsqCalls.push(request.transaction_id ?? "");
				return {
					OriginatorConversationID: "orig_tsq_lookup_1",
					ConversationID: "AG_tsq_lookup_1",
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				};
			},
		};
		// SAFETY: collect.lookup only calls transactionStatusQuery on DarajaClient.
		const client = partialClient as DarajaClient;
		const settings: DarajaSettings = {
			environment: "sandbox",
			stkTarget: { transactionType: "paybill" },
			callbackSourceIps: ["196.201.214.200"],
			callbackTokenSecret: "test-secret",
			collect: {
				consumerKey: "ck",
				consumerSecret: "cs",
				businessShortCode: "174379",
				passKey: "pk",
			},
			refund: {
				initiator: {
					name: "init",
					securityCredential: "sc",
					password: undefined,
				},
			},
		};
		const daraja = createDarajaAdapter({ client, settings, redis: fakeRedis });
		const at = new Date("2026-11-26T10:00:00.000Z");

		const unverifiedRes = await daraja.collect!.lookup!(
			{
				network: "mpesa",
				transaction: "STK_RCPT_UNVERIFIED",
				purpose: "settle",
				prior: null,
				events: [
					{
						route: "/providers/daraja/stk/callback",
						receivedAt: at,
						facts: {
							callback_kind: "stk",
							provider_code: "0",
							receipt: "STK_RCPT_UNVERIFIED",
							amount: 10_000,
						},
					},
				],
				now: at,
			},
			new AbortController().signal,
		);
		expect(unverifiedRes.status).toBe("pending");
		expect(tsqCalls).toEqual(["STK_RCPT_UNVERIFIED"]);
		expect(
			await findIssuedTransactionStatusQuery(fakeRedis, "orig_tsq_lookup_1"),
		).toEqual({ original_conversation_id: null });

		const verifiedRes = await daraja.collect!.lookup!(
			{
				network: "mpesa",
				transaction: "STK_RCPT_UNVERIFIED",
				purpose: "settle",
				prior: null,
				events: [
					{
						route: "/providers/daraja/callback",
						receivedAt: at,
						facts: {
							callback_kind: "transaction_status",
							provider_code: "0",
							receipt: "STK_RCPT_UNVERIFIED",
							amount: 10_000,
						},
					},
				],
				now: at,
			},
			new AbortController().signal,
		);
		expect(verifiedRes.status).toBe("final");
		expect(tsqCalls).toEqual(["STK_RCPT_UNVERIFIED"]);
	});

	test("neutral collect.query and observe/PAYER_TRANSFER settlements persist receipt and transaction in attempt.raw for payment_line and explorer_url", async () => {
		const baseAdapter = createTestAdapter({
			id: "CHAIN",
			describe: () => ({
				networks: [
					{
						id: "base",
						slug: "base",
						name: "Base USDC",
						family: "evm",
						methodType: "stablecoin",
						testnet: true,
						payer: { type: "address" },
						accounts: ["0xmerchant"],
						acceptsUnsolicited: true,
						expectedWaitSeconds: { min: 5, max: 30 },
						explorerName: "Basescan",
						explorerTxTemplate: "https://basescan.org/tx/{tx}",
						flow: "PAYER_TRANSFER",
						window: {
							expiresAfterMs: 300_000,
							minExpiresAfterMs: 60_000,
							watchGraceMs: 3_600_000,
							minWatchGraceMs: 600_000,
						},
						assets: [
							{
								id: "usdc",
								symbol: "USDC",
								decimals: 6,
								unit: "USD",
								step: 10_000n,
								min: 10_000n,
								max: null,
							},
						],
					},
				],
				refunds: "none",
				partialRefunds: false,
				timing: createTestAdapter().describe().timing,
			}),
			collect: {
				normalizePayer: (_network, value) => value,
				prepare: () => ({
					kind: "prepared",
					amount: 50_000_000n,
					account: "0xmerchant",
					matchKeys: ["ref_chain"],
					nextAction: {
						type: "send_transfer",
						network: "base",
						assetId: "usdc",
						recipient: "0xmerchant",
						amount: 50_000_000n,
						paymentUri: null,
						reference: "ref_chain",
					},
				}),
				query: async () => ({
					status: "succeeded",
					amount: 50_000_000n,
					receipt: "0xquerytx:0",
					payer: "0xpayer",
					raw: { transaction: "0xquerytx" },
				}),
				lookup: async () => ({ status: "not_found" }),
			},
			observe: {
				streams: () => [
					{
						id: "base-usdc",
						network: "base",
						activeEveryMs: 5_000,
						idleEveryMs: 30_000,
						historyMs: 60_000,
					},
				],
				head: async (_stream, at) => ({
					position: {
						order: BigInt(at.getTime()),
						token: at.toISOString(),
					},
					headTime: at,
					latestTime: at,
				}),
				scan: async (input) => ({
					facts: [
						{
							kind: "transfer",
							transaction: "0xobservetx",
							origin: null,
							network: "base",
							assetId: "usdc",
							receipt: "0xobservetx:1",
							from: "0xpayer2",
							to: "0xmerchant",
							amount: 50_000_000n,
							matchKeys: ["pi_obs_1"],
							occurredAt: input.now,
							trust: "final",
							facts: {},
						},
					],
					dropped: [],
					next: input.upTo,
					nextTime: input.now,
				}),
			},
		});
		const harness = createInMemoryHarness(baseAdapter);
		const nowTime = new Date("2026-11-26T10:00:00Z");

		harness.intents.set(
			"pi_query_1",
			makeStoredIntent("pi_query_1", PaymentIntentStatus.PROCESSING),
		);
		harness.attempts.set("pa_query_1", {
			id: "pa_query_1",
			payment_intent_id: "pi_query_1",
			provider: "CHAIN",
			network: "base",
			account: "0xmerchant",
			flow: "PUSH_PROMPT",
			status: "PENDING",
			reference: "ref_query",
			provider_reference: "req_query_1",
			link_reference: null,
			payer_type: "address",
			payer_identifier: "0xpayer",
			payer_hash: null,
			payer_removed_at: null,
			amount: 5_000,
			currency: "USD",
			asset_id: "usdc",
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_unit: "USD",
			asset_amount: 50_000_000n,
			asset_offset: 0n,
			asset_amount_received: 0n,
			next_action: null,
			last_error: null,
			raw: {},
			receipt_id: null,
			dunning_attempt: null,
			hint_reference: null,
			hint_checked_at: null,
			sent_at: nowTime,
			checked_at: null,
			next_check_at: nowTime,
			expires_at: null,
			watch_until: null,
			reconciliation_required_at: null,
			created_at: nowTime,
			updated_at: nowTime,
		});

		const queryRes = await handleAttemptCheck(
			{ attempt_id: "pa_query_1", attempt: 0, network: "base" },
			{
				context: harness.context,
				adapter: harness.dbAdapter,
				internalAdapter: harness.internalAdapter,
				apiVersion: DEFAULT_VERSION,
			},
		);
		expect(queryRes.status).toBe("succeeded");
		const settledQueryAttempt = harness.attempts.get("pa_query_1");
		expect(
			paymentLineForAttempt(
				settledQueryAttempt!,
				paymentLineOptionsFor(harness.registry),
			),
		).toEqual({
			text: "Base USDC 0xquerytx:0",
			explorer_url: "https://basescan.org/tx/0xquerytx",
		});

		harness.intents.set("pi_obs_1", {
			...makeStoredIntent("pi_obs_1", PaymentIntentStatus.REQUIRES_ACTION),
			amount: 5_000,
			currency: "USD",
		});
		harness.attempts.set("pa_obs_1", {
			id: "pa_obs_1",
			payment_intent_id: "pi_obs_1",
			provider: "CHAIN",
			network: "base",
			account: "0xmerchant",
			flow: "PAYER_TRANSFER",
			status: "PENDING",
			reference: "pi_obs_1",
			provider_reference: null,
			link_reference: null,
			payer_type: "address",
			payer_identifier: "0xpayer2",
			payer_hash: null,
			payer_removed_at: null,
			amount: 5_000,
			currency: "USD",
			asset_id: "usdc",
			asset_symbol: "USDC",
			asset_decimals: 6,
			asset_unit: "USD",
			asset_amount: 50_000_000n,
			asset_offset: 0n,
			asset_amount_received: 0n,
			next_action: null,
			last_error: null,
			raw: {},
			receipt_id: null,
			dunning_attempt: null,
			hint_reference: null,
			hint_checked_at: null,
			sent_at: nowTime,
			checked_at: null,
			next_check_at: nowTime,
			expires_at: null,
			watch_until: null,
			reconciliation_required_at: null,
			created_at: nowTime,
			updated_at: nowTime,
		});

		const observeAdapter: InternalAdapter = {
			...harness.internalAdapter,
			findPaymentIntentById: async (id) => harness.intents.get(id) ?? null,
			setPaymentIntentLatestAttempt: async () => {},
			findProviderEventRecord: async () => null,
			createProviderEventRecord: async () => ({
				id: "per_obs_1",
				provider: "CHAIN",
				provider_account_id: "default",
				event_id: "evt_obs_1",
				event_type: "transfer.observed",
				raw_payload: "{}",
				payload_hash: "hash",
				status: ProviderEventRecordStatus.PROCESSED,
				payment_intent_id: "pi_obs_1",
				checkout_session_id: null,
				processed_at: Math.floor(nowTime.getTime() / 1000),
				created_at: Math.floor(nowTime.getTime() / 1000),
				updated_at: Math.floor(nowTime.getTime() / 1000),
			}),
			createProviderCallback: async () => ({
				id: "pcb_obs_1",
				provider: "CHAIN",
				kind: "base-usdc",
				outcome: "PROCESSED",
				provider_code: null,
				provider_reference: null,
				receipt_number: "0xobservetx:1",
				payment_intent_id: "pi_obs_1",
				invoice_id: null,
				refund_id: null,
				payout_id: null,
				redacted_body: {},
				raw_payload: {},
				created_at: nowTime,
			}),
			findProviderWatchCursor: async () => null,
			advanceProviderWatchCursor: async (_key, next) => ({
				id: "pwc_1",
				provider: "CHAIN",
				network: "base",
				account: "0xmerchant",
				stream: "base-usdc",
				status: ProviderWatchCursorStatus.ACTIVE,
				position: next,
				updated_at: nowTime,
				created_at: nowTime,
			}),
			failProviderWatchCursor: async (_key, at) => ({
				id: "pwc_1",
				provider: "CHAIN",
				network: "base",
				account: "0xmerchant",
				stream: "base-usdc",
				status: ProviderWatchCursorStatus.FAILING,
				position: at,
				updated_at: nowTime,
				created_at: nowTime,
			}),
		};
		await handleObserve(
			{ provider: "CHAIN", stream: "base-usdc", network: "base" },
			{
				context: {
					...harness.context,
					adapter: harness.dbAdapter,
					internalAdapter: observeAdapter,
				},
				adapter: harness.dbAdapter,
				internalAdapter: observeAdapter,
				apiVersion: DEFAULT_VERSION,
			},
		);
		const settledObserveAttempt = harness.attempts.get("pa_obs_1");
		expect(settledObserveAttempt?.status).toBe("SUCCEEDED");
		expect(
			paymentLineForAttempt(
				settledObserveAttempt!,
				paymentLineOptionsFor(harness.registry),
			),
		).toEqual({
			text: "Base USDC 0xobservetx:1",
			explorer_url: "https://basescan.org/tx/0xobservetx",
		});
	});

	describe("a prompt whose provider reference failed to save", () => {
		const sentAt = new Date("2026-11-26T10:00:00.000Z");
		const paid = {
			status: "succeeded" as const,
			amount: 10_000n,
			receipt: "RCPT_LOST_1",
			payer: "254712345678",
			raw: { transaction: "RCPT_LOST_1" },
		};

		const sendWithFailedReferenceWrite = async (
			query: NonNullable<PaymentProviderAdapter["collect"]>["query"],
			callbackFacts: { provider_reference: string; result_code: number }[],
		) => {
			const adapter = createTestAdapter({
				collect: {
					...createTestAdapter().collect!,
					send: async () => ({
						kind: "started",
						providerReference: "ws_CO_lost",
					}),
					query,
				},
			});
			const harness = createInMemoryHarness(adapter);
			harness.intents.set(
				"pi_1",
				makeStoredIntent("pi_1", PaymentIntentStatus.PROCESSING),
			);
			harness.attempts.set("pa_1", sampleAttempt());
			const internalAdapter: InternalAdapter = {
				...failFirstReferenceWrite(harness.internalAdapter),
				listProviderCallbackFacts: async (where) =>
					callbackFacts.flatMap((entry) =>
						entry.provider_reference === where.provider_reference
							? [
									{
										route: "/providers/daraja/stk/callback",
										receivedAt: sentAt,
										facts: { result_code: entry.result_code },
									},
								]
							: [],
					),
			};
			const recorded = recordingPaymentQueue();
			const deps = {
				context: { ...harness.context, internalAdapter },
				adapter: harness.dbAdapter,
				internalAdapter,
				apiVersion: DEFAULT_VERSION,
				queues: recorded.queues,
			};
			const sent = await runWithClock(
				{ testClockId: null, now: () => sentAt },
				() => handleAttemptSend({ attempt_id: "pa_1" }, deps),
			);
			return { harness, deps, recorded, sent };
		};

		const checkAt = (
			deps: Parameters<typeof handleAttemptCheck>[1],
			data: AttemptCheckJobData,
		) =>
			runWithClock(
				{ testClockId: null, now: () => new Date(sentAt.getTime() + 1_000) },
				() => handleAttemptCheck(data, deps),
			);

		test("settles once from its stored callback", async () => {
			const queried: (string | null)[] = [];
			const { harness, deps, recorded, sent } =
				await sendWithFailedReferenceWrite(
					async (input) => {
						queried.push(input.providerReference);
						return input.events.some((event) => event.facts.result_code === 0)
							? paid
							: { status: "pending", raw: {} };
					},
					[{ provider_reference: "ws_CO_lost", result_code: 0 }],
				);

			expect(sent.status).toBe("reference_unsaved");
			expect(harness.attempts.get("pa_1")?.provider_reference).toBeNull();
			const data = recorded.checkData("pa_1");
			expect(data.provider_reference).toBe("ws_CO_lost");
			expect(recorded.jobs.get(attemptCheckJobId("pa_1"))?.state).toBe(
				"waiting",
			);

			const first = await checkAt(deps, data);
			const second = await checkAt(deps, data);

			expect(first.status).toBe("succeeded");
			expect(second.status).toBe("closed");
			expect(queried).toEqual(["ws_CO_lost"]);
			expect(harness.attempts.get("pa_1")).toMatchObject({
				status: "SUCCEEDED",
				provider_reference: "ws_CO_lost",
			});
			expect(harness.receipts.size).toBe(1);
		});

		test("settles once from its status check, and a sweep keeps the reference on the queued check", async () => {
			const queried: (string | null)[] = [];
			const { harness, deps, recorded, sent } =
				await sendWithFailedReferenceWrite(async (input) => {
					queried.push(input.providerReference);
					return input.providerReference === "ws_CO_lost"
						? paid
						: { status: "pending", raw: {} };
				}, []);

			expect(sent.status).toBe("reference_unsaved");
			const queued = recorded.jobs.get(attemptCheckJobId("pa_1"));
			if (queued) queued.state = "delayed";
			await enqueueAttemptCheckJob(recorded.queues, {
				attempt_id: "pa_1",
				network: TEST_NETWORK,
			});
			const data = recorded.checkData("pa_1");
			expect(data.provider_reference).toBe("ws_CO_lost");

			const first = await checkAt(deps, data);
			const second = await checkAt(deps, data);

			expect(first.status).toBe("succeeded");
			expect(second.status).toBe("closed");
			expect(queried).toEqual(["ws_CO_lost"]);
			expect(harness.attempts.get("pa_1")).toMatchObject({
				status: "SUCCEEDED",
				provider_reference: "ws_CO_lost",
			});
			expect(harness.receipts.size).toBe(1);
		});
	});
});
