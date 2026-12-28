import { isAuthorizationMatchKey } from "@senly/provider";
import { EventsEnum, PaymentIntentStatus } from "@senly/shared";
import * as z from "zod";

import { enqueueWebhookDeliveriesForEvent } from "@/core/api/utils/dispatch-webhooks";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { runWithTransaction } from "@/core/context";
import { now } from "@/core/context/clock";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import { runInvoicePaymentEffects } from "@/core/invoices/settle-invoice";
import { fromBaseUnits } from "@/core/payments/asset-amount";
import { isLivePaymentAttempt } from "@/core/payments/attempts/attempt-rounds";
import { movePaymentAttempt } from "@/core/payments/attempts/status";
import {
	type AttemptFlow,
	networkCurrency,
	type PaymentProviderAdapter,
	type TransferFact,
	transferReceiptKey,
} from "@/core/payments/contract";
import {
	bookDuplicateSuccess,
	runDuplicateSuccessEffects,
} from "@/core/payments/duplicate-success";
import { ingestObservedTransfers } from "@/core/payments/inbound/observed-transfer";
import { verifyIncomingTransfer } from "@/core/payments/inbound/verify-transfer";
import {
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import {
	DROPPED_RECEIPT_WATCH_GRACE_MS,
	NETWORK_CHECK_HEALTHY_EVERY_MS,
	NETWORK_CHECK_UNHEALTHY_EVERY_MS,
	PENDING_SEEN_RECEIPTS_LIMIT,
} from "@/core/payments/observe/thresholds";
import { readWindowStream } from "@/core/payments/observe/window-stream";
import {
	getOptionalRedis,
	hasWorkerHeartbeat,
} from "@/core/payments/observe/worker-heartbeat";
import type { NetworkOwner } from "@/core/payments/payment-method-router";
import {
	findOutstandingRelocatedTransferConflict,
	type RelocatedTransferConflict,
	lockReceiptWithTransactionSiblings,
	RELOCATED_TRANSFER_REVIEW_REASON,
} from "@/core/payments/relocated-transfer";
import {
	assertConfirmedSettleCheck,
	countSettleCheck,
	foldSettleChecks,
	UNAVAILABLE_CHECK_RETRY_MS,
} from "@/core/payments/settle-check";
import {
	lockReceiptPaymentOwners,
	settleReceipt,
} from "@/core/payments/settle-receipt";
import {
	checkX402Facilitator,
	X402_CHECK_TIMEOUT_MS,
	X402_HEALTH_PROVIDER,
} from "@/core/payments/x402/network-health";
import type { PaymentIntentResponse } from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type {
	NetworkCheckJobData,
	ObserveJobData,
	ReceiptRecheckJobData,
	ReceiptVerifyJobData,
} from "@/core/types/queues.interface";

import {
	enqueueAttemptRemainderJob,
	enqueueReceiptVerifyJob,
	receiptRecheckJobId,
	receiptVerifyJobId,
	scheduleAttemptExpireJob,
	scheduleReceiptRecheckJob,
	scheduleReceiptVerifyJob,
	upsertNetworkCheckScheduler,
} from "../queues/jobs";
import {
	type NeutralJobDependencies,
	assetForNetwork,
	compactTimestamp,
	delayUnresolvableNetwork,
	extractTransactionId,
	finishSettledPayment,
	handleAttemptRemainder,
	heldReceiptIdsSchema,
	isLateSettleableAttempt,
	loadStoredFacts,
	onTestClock,
	rawPayloadSchema,
	receiptPayerFields,
	rescheduleActiveOrEnqueue,
	resolveNetworkOrDelay,
	runWithOptionalRowClock,
	settledAttemptRaw,
} from "./neutral-payment-jobs";
import { PAYMENT_SUCCEEDED_SOURCES } from "./shared";

const rawMatchKeysSchema = z
	.looseObject({
		match_keys: z.array(z.string().min(1)).catch([]),
	})
	.catch({ match_keys: [] });

const isSettledPaymentAttempt = (
	attempt: Pick<PaymentAttemptRecord, "status">,
): boolean =>
	attempt.status === "SUCCEEDED" || attempt.status === "SUCCEEDED_LATE";

const allocateCaptureAcrossReceipts = (
	receipts: readonly Pick<PaymentReceiptRecord, "id" | "amount">[],
	totalMinorAmount: number,
): { receiptId: string; amount: number }[] => {
	if (receipts.length === 0 || totalMinorAmount <= 0) return [];
	const allocations: { receiptId: string; amount: number }[] = [];
	let remaining = totalMinorAmount;
	for (const receipt of receipts) {
		if (remaining <= 0) break;
		const share = Math.min(Number(receipt.amount), remaining);
		if (share <= 0) continue;
		allocations.push({ receiptId: receipt.id, amount: share });
		remaining -= share;
	}
	if (remaining > 0 && allocations.length > 0) {
		allocations[allocations.length - 1]!.amount += remaining;
	}
	return allocations;
};

const SETTLEMENT_HELD_REVIEW_REASON = "settlement_held";
const SETTLEMENT_HELD_RELEASE_LIMIT = 500;

type StoredTransferOrigin = {
	source: number;
	sources: number;
	blockId: string;
	eventIndex?: number;
	id?: string;
};

type ReceiptMatchOutcome = { matched: boolean; paymentIntentId: string | null };

type ReceiptMatch = {
	deps: NeutralJobDependencies;
	receipt: PaymentReceiptRecord;
	owner: NetworkOwner;
	currentTime: Date;
	requestId: string;
	existingRaw: UnknownRecord;
	settledTransaction: string | null;
	targetIntentId: string;
	matchedInvoiceId: string | null;
	onChainReceiptKeys?: ReadonlySet<string>;
};

type ReceiptSettlementState = {
	matchedAttempt: PaymentAttemptRecord | null;
	alreadySucceeded: boolean;
	claimedElsewhere: boolean;
	retryIntent: PaymentIntentResponse | null;
	invalidIncomingReceipt: boolean;
	relocatedConflict: RelocatedTransferConflict | null;
	heldAttempt: PaymentAttemptRecord | null;
	capturedReceipts: Pick<PaymentReceiptRecord, "id" | "amount" | "network">[];
	settledAllocations: { receiptId: string; amount: number }[];
};

const parkRelocatedTransferReceipt = async (
	deps: Pick<NeutralJobDependencies, "context" | "internalAdapter">,
	receipt: PaymentReceiptRecord,
	conflict: RelocatedTransferConflict,
	raw?: UnknownRecord,
): Promise<void> => {
	const { context, internalAdapter } = deps;
	if (
		receipt.status === "DETECTED" &&
		(raw === undefined || !internalAdapter.updatePaymentReceipt)
	) {
		await internalAdapter.reviewPaymentReceipt(
			receipt.id,
			RELOCATED_TRANSFER_REVIEW_REASON,
		);
	} else if (
		receipt.status !== "NEEDS_REVIEW" ||
		receipt.review_reason !== RELOCATED_TRANSFER_REVIEW_REASON ||
		raw !== undefined
	) {
		const patch: Parameters<InternalAdapter["updatePaymentReceipt"]>[1] = {
			status: "NEEDS_REVIEW",
			review_reason: RELOCATED_TRANSFER_REVIEW_REASON,
		};
		if (raw !== undefined) patch.raw = raw;
		await internalAdapter.updatePaymentReceipt(receipt.id, patch);
	}
	context.logger.warn(
		"Held relocated transfer receipt for review while prior settlement remains outstanding",
		{
			domain: "payment",
			action: "receipt.relocated_transfer_held",
			outcome: "degraded",
			provider: { provider: receipt.provider },
			details: {
				receipt_id: receipt.id,
				conflicting_receipt_id: conflict.sibling.id,
				network: receipt.network,
				transaction: conflict.transaction,
				review_reason: RELOCATED_TRANSFER_REVIEW_REASON,
			},
		},
	);
};

const holdSettlementOnUnhealthyNetwork = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	owner: NetworkOwner,
): Promise<boolean> => {
	if (
		owner.network.flow !== "PAYER_TRANSFER" ||
		receipt.status === "SETTLED" ||
		onTestClock() ||
		!internalAdapter.findProviderNetworkHealth
	) {
		return false;
	}
	const health = await internalAdapter.findProviderNetworkHealth(
		receipt.provider,
		receipt.network,
	);
	if (health?.status !== "unhealthy" || health.hold_settlement !== true) {
		return false;
	}
	await internalAdapter.reviewPaymentReceipt(
		receipt.id,
		SETTLEMENT_HELD_REVIEW_REASON,
	);
	return true;
};

const parsePositiveBaseUnits = (value: string): bigint =>
	/^\d+$/.test(value) ? BigInt(value) : 0n;

const hasLiveOrFullHeldMatch = async (
	internalAdapter: InternalAdapter,
	provider: string,
	network: string,
	assetId: string,
	amount: bigint,
	matchKeys: readonly string[],
): Promise<boolean> => {
	if (!internalAdapter.findHeldPaymentAttemptMatchKey) return false;
	for (const key of matchKeys) {
		const held = await internalAdapter.findHeldPaymentAttemptMatchKey(
			provider,
			network,
			key,
		);
		if (!held) continue;
		const attempt = await internalAdapter.findPaymentAttempt(held.attempt_id);
		if (!attempt) continue;
		if (isLivePaymentAttempt(attempt)) return true;
		if (
			attempt.flow === "PAYER_TRANSFER" &&
			attempt.network === network &&
			attempt.asset_id === assetId
		) {
			const expectedBase =
				attempt.asset_amount > attempt.asset_offset
					? attempt.asset_amount - attempt.asset_offset
					: attempt.asset_amount;
			if (expectedBase > 0n && amount >= expectedBase) return true;
		}
	}
	return false;
};

const payerTransferMeetsAttemptAmount = (
	receipt: PaymentReceiptRecord,
	attempt: PaymentAttemptRecord,
): boolean => {
	if (
		receipt.asset_id !== attempt.asset_id ||
		receipt.network !== attempt.network
	) {
		return false;
	}
	const incomingBase = parsePositiveBaseUnits(receipt.asset_amount);
	const expectedBase =
		attempt.asset_amount > attempt.asset_offset
			? attempt.asset_amount - attempt.asset_offset
			: attempt.asset_amount;
	return incomingBase > 0n && expectedBase > 0n && incomingBase >= expectedBase;
};

const findAttemptByMatchKey = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	matchKeys: readonly string[] | undefined,
): Promise<PaymentAttemptRecord | null> => {
	if (!internalAdapter.findHeldPaymentAttemptMatchKey) return null;
	const candidateKeys = [
		...new Set(
			[
				...(matchKeys ?? []),
				...rawMatchKeysSchema.parse(receipt.raw).match_keys,
				receipt.payment_reference,
			].filter((key) => key.trim() !== ""),
		),
	];
	for (const key of candidateKeys) {
		const heldKey = await internalAdapter.findHeldPaymentAttemptMatchKey(
			receipt.provider,
			receipt.network,
			key,
		);
		if (!heldKey) continue;
		const candidateAttempt = await internalAdapter.findPaymentAttempt(
			heldKey.attempt_id,
		);
		if (!candidateAttempt) continue;
		if (
			isAuthorizationMatchKey(key) &&
			receipt.asset_amount !== candidateAttempt.asset_amount.toString()
		) {
			continue;
		}
		if (candidateAttempt.flow === "PAYER_TRANSFER") {
			if (
				receipt.asset_id !== candidateAttempt.asset_id ||
				receipt.network !== candidateAttempt.network
			) {
				continue;
			}
			if (
				!isLivePaymentAttempt(candidateAttempt) &&
				!payerTransferMeetsAttemptAmount(receipt, candidateAttempt)
			) {
				continue;
			}
		}
		if (
			isLivePaymentAttempt(candidateAttempt) ||
			isLateSettleableAttempt(candidateAttempt) ||
			isSettledPaymentAttempt(candidateAttempt)
		) {
			return candidateAttempt;
		}
	}
	return null;
};

const findSucceedableIntentByReference = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
): Promise<string | null> => {
	if (!internalAdapter.findPaymentIntentById) return null;
	const byRef = await internalAdapter
		.findPaymentIntentById(receipt.payment_reference)
		.catch(() => null);
	return byRef &&
		(PAYMENT_SUCCEEDED_SOURCES.includes(byRef.status) ||
			byRef.status === PaymentIntentStatus.SUCCEEDED)
		? byRef.id
		: null;
};

const findInvoiceByReference = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
): Promise<{ invoiceId: string; paymentIntentId: string | null } | null> => {
	if (!internalAdapter.findInvoiceByNumber) return null;
	const invoice = await internalAdapter
		.findInvoiceByNumber(receipt.payment_reference)
		.catch(() => null);
	if (!invoice) return null;
	if (!internalAdapter.findPaymentIntentsByInvoice) {
		return { invoiceId: invoice.id, paymentIntentId: null };
	}
	const intents = await internalAdapter.findPaymentIntentsByInvoice(invoice.id);
	const liveIntent = intents.find((candidate) =>
		PAYMENT_SUCCEEDED_SOURCES.includes(candidate.status),
	);
	return { invoiceId: invoice.id, paymentIntentId: liveIntent?.id ?? null };
};

const parkUnmatchedReceipt = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	owner: NetworkOwner,
	existingRaw: UnknownRecord,
	matchedInvoiceId: string | null,
) => {
	const asset = assetForNetwork(owner.network, receipt.asset_id);
	const receiptBaseUnits = /^\d+$/.test(receipt.asset_amount)
		? BigInt(receipt.asset_amount)
		: null;
	const isLowValue =
		receipt.review_reason === "low_value" ||
		(owner.network.flow === "PAYER_TRANSFER" &&
			asset !== null &&
			receiptBaseUnits !== null &&
			receiptBaseUnits < asset.min);
	if (isLowValue) {
		await internalAdapter.updatePaymentReceipt(receipt.id, {
			raw: existingRaw,
			status: "IGNORED",
			review_reason: "low_value",
		});
		return;
	}
	await internalAdapter.updatePaymentReceipt(receipt.id, {
		raw: existingRaw,
		matched_invoice_id: matchedInvoiceId,
	});
};

const bookMatchedReceiptDuplicate = async (
	match: ReceiptMatch,
	matchedAttempt: PaymentAttemptRecord | null,
): Promise<ReceiptMatchOutcome> => {
	const { deps, receipt, owner, requestId, existingRaw, targetIntentId } =
		match;
	const { context, adapter, internalAdapter, apiVersion } = deps;
	const cleanedReceipt = await internalAdapter.updatePaymentReceipt(
		receipt.id,
		{ raw: existingRaw },
	);
	const booking = await bookDuplicateSuccess(
		{
			adapter,
			internalAdapter,
			internalQueues: deps.queues ?? context.internalQueues,
			paymentRegistry: context.paymentRegistry,
		},
		{
			paymentIntentId: targetIntentId,
			receipt: cleanedReceipt,
			autoRefund: owner.adapter.describe().refunds === "provider",
			checkoutRequestId: matchedAttempt?.provider_reference ?? null,
			attemptId: matchedAttempt?.id ?? null,
		},
		{ apiVersion, requestId },
	);
	if (!booking) {
		const relocatedConflict = await findOutstandingRelocatedTransferConflict(
			adapter,
			cleanedReceipt,
			{
				paymentRegistry: context.paymentRegistry,
				onChainReceiptKeys: match.onChainReceiptKeys,
			},
		);
		if (relocatedConflict) {
			await parkRelocatedTransferReceipt(
				deps,
				cleanedReceipt,
				relocatedConflict,
				existingRaw,
			);
			return { matched: false, paymentIntentId: null };
		}
	}
	if (booking && context.version && context.options) {
		await runDuplicateSuccessEffects(context, booking, receipt.account);
	}
	return { matched: true, paymentIntentId: targetIntentId };
};

const intentCaptureAmount = (
	match: ReceiptMatch,
	lockedIntent: PaymentIntentResponse,
) =>
	quantizeToAmountStep(
		lockedIntent.amount,
		providerAmountStep(
			match.deps.context.paymentRegistry?.router(),
			match.receipt.provider,
			lockedIntent.currency,
		),
	);

const settlePayerTransferReceipt = async (
	match: ReceiptMatch,
	state: ReceiptSettlementState,
	targetAttempt: PaymentAttemptRecord,
	lockedIntent: PaymentIntentResponse | null,
) => {
	const {
		deps,
		receipt,
		currentTime,
		existingRaw,
		settledTransaction,
		targetIntentId,
		matchedInvoiceId,
	} = match;
	const { adapter, internalAdapter } = deps;
	const attemptRaw = rawPayloadSchema.parse(targetAttempt.raw);
	const prevHeldIds = heldReceiptIdsSchema.parse(attemptRaw).held_receipt_ids;
	if (prevHeldIds.includes(receipt.id)) {
		state.heldAttempt = targetAttempt;
		return null;
	}
	const incomingBase = /^\d+$/.test(receipt.asset_amount)
		? BigInt(receipt.asset_amount)
		: 0n;
	if (incomingBase <= 0n) {
		state.invalidIncomingReceipt = true;
		return null;
	}
	const newReceivedBase = targetAttempt.asset_amount_received + incomingBase;
	const expectedBase = targetAttempt.asset_amount - targetAttempt.asset_offset;
	if (newReceivedBase < expectedBase) {
		const updatedAttempt =
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				targetAttempt.id,
				[targetAttempt.status],
				{
					status: targetAttempt.status,
					asset_amount_received: newReceivedBase,
					checked_at: currentTime,
					raw: {
						...attemptRaw,
						held_receipt_ids: [...prevHeldIds, receipt.id],
					},
				},
			);
		await internalAdapter.updatePaymentReceipt(receipt.id, {
			status: "HELD",
			raw: {
				...existingRaw,
				held_for_attempt_id: targetAttempt.id,
				held_for_payment_intent_id: targetIntentId,
			},
		});
		state.heldAttempt = updatedAttempt ?? targetAttempt;
		return null;
	}

	const heldRows: PaymentReceiptRecord[] = [];
	for (const heldId of prevHeldIds) {
		const heldRow = await internalAdapter.findPaymentReceiptById(heldId);
		if (!heldRow || heldRow.status !== "HELD") continue;
		heldRows.push(heldRow);
	}
	state.capturedReceipts = [...heldRows, receipt];
	const captureTargetAmount = lockedIntent
		? intentCaptureAmount(match, lockedIntent)
		: state.capturedReceipts.reduce(
				(sum, item) => sum + Number(item.amount),
				0,
			);
	state.settledAllocations = allocateCaptureAcrossReceipts(
		state.capturedReceipts,
		captureTargetAmount,
	);
	const allocationByReceiptId = new Map(
		state.settledAllocations.map((entry) => [entry.receiptId, entry.amount]),
	);
	for (const heldRow of heldRows) {
		await internalAdapter.updatePaymentReceipt(heldRow.id, {
			payment_intent_id: targetIntentId,
			matched_invoice_id: matchedInvoiceId,
			settled_at: currentTime,
			settled_amount: allocationByReceiptId.get(heldRow.id),
			status: "SETTLED",
		});
	}
	await internalAdapter.updatePaymentReceipt(receipt.id, {
		raw: existingRaw,
		payment_intent_id: targetIntentId,
		matched_invoice_id: matchedInvoiceId,
		settled_at: currentTime,
		settled_amount: allocationByReceiptId.get(receipt.id),
	});
	state.matchedAttempt = targetAttempt;
	await movePaymentAttempt(
		{ adapter, internalAdapter },
		targetAttempt,
		{ type: "SETTLE" },
		{
			receipt_id: receipt.id,
			asset_amount_received: newReceivedBase,
			checked_at: currentTime,
			next_check_at: null,
			raw: settledAttemptRaw(targetAttempt.raw, {
				receipt: receipt.provider_transaction_id,
				transaction: settledTransaction,
			}),
		},
	);
	if (internalAdapter.setPaymentIntentLatestAttempt) {
		await internalAdapter.setPaymentIntentLatestAttempt(
			targetIntentId,
			targetAttempt.id,
		);
	}
	return internalAdapter.updatePaymentIntentStatusIfCurrent(
		targetIntentId,
		PAYMENT_SUCCEEDED_SOURCES,
		{
			status: PaymentIntentStatus.SUCCEEDED,
			completed_at: currentTime,
		},
	);
};

const settleSingleReceipt = async (
	match: ReceiptMatch,
	state: ReceiptSettlementState,
	targetAttempt: PaymentAttemptRecord | null,
	lockedIntent: PaymentIntentResponse | null,
) => {
	const {
		deps,
		receipt,
		owner,
		currentTime,
		existingRaw,
		settledTransaction,
		targetIntentId,
		matchedInvoiceId,
	} = match;
	const { adapter, internalAdapter } = deps;
	if (
		owner.network.flow === "PAYER_TRANSFER" &&
		lockedIntent &&
		Number(receipt.amount) < intentCaptureAmount(match, lockedIntent)
	) {
		state.invalidIncomingReceipt = true;
		return null;
	}
	await internalAdapter.updatePaymentReceipt(receipt.id, {
		raw: existingRaw,
		payment_intent_id: targetIntentId,
		matched_invoice_id: matchedInvoiceId,
		settled_at: currentTime,
		settled_amount: lockedIntent
			? intentCaptureAmount(match, lockedIntent)
			: undefined,
	});
	if (
		targetAttempt &&
		(isLivePaymentAttempt(targetAttempt) ||
			isLateSettleableAttempt(targetAttempt))
	) {
		state.matchedAttempt = targetAttempt;
		await movePaymentAttempt(
			{ adapter, internalAdapter },
			targetAttempt,
			isLivePaymentAttempt(targetAttempt)
				? { type: "SETTLE" }
				: { type: "SETTLE_LATE" },
			{
				receipt_id: receipt.id,
				checked_at: currentTime,
				next_check_at: null,
				raw: settledAttemptRaw(targetAttempt.raw, {
					receipt: receipt.provider_transaction_id,
					transaction: settledTransaction,
				}),
			},
		);
		if (internalAdapter.setPaymentIntentLatestAttempt) {
			await internalAdapter.setPaymentIntentLatestAttempt(
				targetIntentId,
				targetAttempt.id,
			);
		}
	}
	return internalAdapter.updatePaymentIntentStatusIfCurrent(
		targetIntentId,
		PAYMENT_SUCCEEDED_SOURCES,
		{
			status: PaymentIntentStatus.SUCCEEDED,
			completed_at: currentTime,
		},
	);
};

const settleMatchedReceipt = async (
	match: ReceiptMatch,
	state: ReceiptSettlementState,
	target: PaymentIntentResponse | null,
) => {
	const { adapter, context, internalAdapter } = match.deps;
	const { targetIntentId } = match;
	const { receipt: lockedReceipt, siblings } =
		await lockReceiptWithTransactionSiblings(
			adapter,
			stripPrefix(match.receipt.id),
			context.paymentRegistry,
		);
	if (
		lockedReceipt?.payment_intent_id &&
		stripPrefix(lockedReceipt.payment_intent_id) !== stripPrefix(targetIntentId)
	) {
		state.claimedElsewhere = true;
		return null;
	}
	const lockedCandidate = lockedReceipt
		? {
				...lockedReceipt,
				raw: {
					...rawPayloadSchema.parse(lockedReceipt.raw),
					...match.existingRaw,
				},
			}
		: match.receipt;
	const relocatedConflict = await findOutstandingRelocatedTransferConflict(
		adapter,
		lockedCandidate,
		{
			paymentRegistry: context.paymentRegistry,
			lockedSiblings: siblings,
			onChainReceiptKeys: match.onChainReceiptKeys,
		},
	);
	if (relocatedConflict) {
		state.relocatedConflict = relocatedConflict;
		return null;
	}
	await lockReceiptPaymentOwners(internalAdapter, target);
	await internalAdapter.lockPaymentIntent(targetIntentId);
	const lockedIntent = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(targetIntentId)
		: null;
	if (lockedIntent?.status === PaymentIntentStatus.SUCCEEDED) {
		if (lockedReceipt?.payment_intent_id) {
			state.retryIntent = lockedIntent;
		} else {
			state.alreadySucceeded = true;
		}
		return null;
	}
	const attempts =
		await internalAdapter.lockPaymentAttemptsForIntent(targetIntentId);
	const targetAttempt =
		(state.matchedAttempt
			? attempts.find((row) => row.id === state.matchedAttempt?.id)
			: attempts.find((row) => isLivePaymentAttempt(row))) ?? null;
	if (targetAttempt && targetAttempt.flow === "PAYER_TRANSFER") {
		if (isLivePaymentAttempt(targetAttempt)) {
			return settlePayerTransferReceipt(
				match,
				state,
				targetAttempt,
				lockedIntent,
			);
		}
		if (!payerTransferMeetsAttemptAmount(match.receipt, targetAttempt)) {
			state.invalidIncomingReceipt = true;
			return null;
		}
	}
	return settleSingleReceipt(match, state, targetAttempt, lockedIntent);
};

const continueHeldAttempt = async (
	deps: NeutralJobDependencies,
	heldAttempt: PaymentAttemptRecord,
) => {
	if (deps.queues) {
		await enqueueAttemptRemainderJob(deps.queues, {
			attempt_id: heldAttempt.id,
			network: heldAttempt.network,
		});
		return;
	}
	await handleAttemptRemainder(
		{
			attempt_id: heldAttempt.id,
			network: heldAttempt.network,
		},
		deps,
	);
};

const captureMatchedReceipt = async (
	match: ReceiptMatch,
	state: ReceiptSettlementState,
	paymentIntent: PaymentIntentResponse,
) => {
	const { deps, receipt, requestId } = match;
	const { context } = deps;
	const check = foldSettleChecks([{ source: "lookup", outcome: "confirmed" }]);
	assertConfirmedSettleCheck(check);
	const step = providerAmountStep(
		context.paymentRegistry?.router(),
		receipt.provider,
		paymentIntent.currency,
	);
	const clearingAmount = quantizeToAmountStep(paymentIntent.amount, step);
	const receiptAllocations =
		state.settledAllocations.length > 0
			? state.settledAllocations
			: allocateCaptureAcrossReceipts(state.capturedReceipts, clearingAmount);
	return settleReceipt(context, {
		check,
		paymentIntent,
		captured: true,
		requestId,
		receiptId: receipt.id,
		attemptId: state.matchedAttempt?.id ?? null,
		receiptAllocations,
	});
};

const matchAndSettleVerifiedReceipt = async (
	deps: NeutralJobDependencies,
	receipt: PaymentReceiptRecord,
	owner: NetworkOwner,
	currentTime: Date,
	requestId: string,
	transaction?: string | null,
	matchKeys?: readonly string[],
	onChainReceiptKeys?: ReadonlySet<string>,
): Promise<ReceiptMatchOutcome> => {
	const { context, adapter, internalAdapter, apiVersion } = deps;
	if (await holdSettlementOnUnhealthyNetwork(internalAdapter, receipt, owner)) {
		return { matched: false, paymentIntentId: null };
	}
	const existingRaw: UnknownRecord = { ...receipt.raw };
	delete existingRaw.verification;
	const relocatedConflict = await findOutstandingRelocatedTransferConflict(
		adapter,
		{ ...receipt, raw: existingRaw },
		{
			paymentRegistry: context.paymentRegistry,
			onChainReceiptKeys,
		},
	);
	if (relocatedConflict) {
		await parkRelocatedTransferReceipt(
			deps,
			receipt,
			relocatedConflict,
			existingRaw,
		);
		return { matched: false, paymentIntentId: null };
	}
	const settledTransaction =
		transaction?.trim() || extractTransactionId(receipt.raw);

	let targetIntentId: string | null = receipt.payment_intent_id;
	let matchedAttempt: PaymentAttemptRecord | null = null;
	let matchedInvoiceId: string | null = receipt.matched_invoice_id;
	if (!targetIntentId) {
		matchedAttempt = await findAttemptByMatchKey(
			internalAdapter,
			receipt,
			matchKeys,
		);
		targetIntentId = matchedAttempt?.payment_intent_id ?? null;
	}
	if (!targetIntentId) {
		targetIntentId = await findSucceedableIntentByReference(
			internalAdapter,
			receipt,
		);
	}
	if (!targetIntentId && !matchedInvoiceId) {
		const invoiceMatch = await findInvoiceByReference(internalAdapter, receipt);
		if (invoiceMatch) {
			matchedInvoiceId = invoiceMatch.invoiceId;
			targetIntentId = invoiceMatch.paymentIntentId;
		}
	}
	if (!targetIntentId) {
		await parkUnmatchedReceipt(
			internalAdapter,
			receipt,
			owner,
			existingRaw,
			matchedInvoiceId,
		);
		return { matched: false, paymentIntentId: null };
	}

	const match: ReceiptMatch = {
		deps,
		receipt,
		owner,
		currentTime,
		requestId,
		existingRaw,
		settledTransaction,
		targetIntentId,
		matchedInvoiceId,
		onChainReceiptKeys,
	};

	const existingTarget = internalAdapter.findPaymentIntentById
		? await internalAdapter.findPaymentIntentById(targetIntentId)
		: null;
	if (existingTarget?.status === PaymentIntentStatus.SUCCEEDED) {
		if (
			receipt.payment_intent_id !== null &&
			stripPrefix(receipt.payment_intent_id) === stripPrefix(existingTarget.id)
		) {
			if (context.version && context.options) {
				await finishSettledPayment(
					deps,
					owner,
					existingTarget,
					receipt.account,
					requestId,
				);
			}
			return { matched: true, paymentIntentId: targetIntentId };
		}
		return bookMatchedReceiptDuplicate(match, matchedAttempt);
	}

	const change = await atomicStateChange(adapter, internalAdapter, {
		requireTransaction: true,
		execute: async () => {
			const state: ReceiptSettlementState = {
				matchedAttempt,
				alreadySucceeded: false,
				claimedElsewhere: false,
				retryIntent: null,
				invalidIncomingReceipt: false,
				relocatedConflict: null,
				heldAttempt: null,
				capturedReceipts: [receipt],
				settledAllocations: [],
			};
			const paymentIntent = await settleMatchedReceipt(
				match,
				state,
				existingTarget,
			);
			return { state, paymentIntent };
		},
		event: ({ paymentIntent }) =>
			paymentIntent
				? {
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					}
				: null,
		afterEvent: async ({ result: { state, paymentIntent } }) =>
			paymentIntent && context.version && context.options
				? captureMatchedReceipt(match, state, paymentIntent)
				: null,
	});

	const { state, paymentIntent } = change.result;
	if (state.claimedElsewhere) return { matched: false, paymentIntentId: null };
	if (state.relocatedConflict) {
		await parkRelocatedTransferReceipt(
			deps,
			receipt,
			state.relocatedConflict,
			existingRaw,
		);
		return { matched: false, paymentIntentId: null };
	}
	if (state.invalidIncomingReceipt) {
		if (internalAdapter.reviewPaymentReceipt) {
			await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
		}
		return { matched: false, paymentIntentId: null };
	}
	if (state.heldAttempt) {
		await continueHeldAttempt(deps, state.heldAttempt);
		return { matched: true, paymentIntentId: targetIntentId };
	}
	if (state.alreadySucceeded) {
		return bookMatchedReceiptDuplicate(match, state.matchedAttempt);
	}
	const settled = paymentIntent ?? state.retryIntent;
	if (settled && context.version && context.options) {
		await runInvoicePaymentEffects(
			context,
			change.afterEvent ?? null,
			receipt.account,
		);
		await finishSettledPayment(
			deps,
			owner,
			settled,
			receipt.account,
			requestId,
			state.capturedReceipts.map((item) => item.id),
		);
	}
	return { matched: true, paymentIntentId: targetIntentId };
};

const recordSeenTransferOnReceipt = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	seenTransfers: readonly (TransferFact & { trust: "seen" })[],
	checkedAt: Date,
	owner: NetworkOwner,
): Promise<number> => {
	const existingRaw = rawPayloadSchema.parse(receipt.raw);
	const serializedSeen = seenTransfers.map((transfer) => ({
		transaction: transfer.transaction,
		receipt: transfer.receipt,
		network: transfer.network,
		asset_id: transfer.assetId,
		from: transfer.from,
		to: transfer.to,
		amount: transfer.amount.toString(),
		occurred_at: transfer.occurredAt.toISOString(),
		trust: transfer.trust,
	}));
	await internalAdapter.updatePaymentReceipt(receipt.id, {
		raw: {
			...existingRaw,
			verification: {
				status: "pending",
				trust: "seen",
				checked_at: checkedAt.toISOString(),
				seen_transfers: serializedSeen,
			},
		},
	});

	let stored = seenTransfers.length;
	const currency = networkCurrency(owner.network);
	for (const transfer of seenTransfers) {
		const receiptKey = transferReceiptKey(transfer);
		if (receiptKey === receipt.provider_transaction_id) continue;
		const existingOther =
			await internalAdapter.findPaymentReceiptByProviderTransactionId(
				receipt.provider,
				transfer.network,
				receiptKey,
			);
		if (existingOther) continue;
		const asset = assetForNetwork(owner.network, transfer.assetId);
		if (!asset || currency === null) continue;
		const minorAmount = fromBaseUnits(transfer.amount, asset).value.amount;
		if (minorAmount <= 0) continue;
		const hasHeldMatch = await hasLiveOrFullHeldMatch(
			internalAdapter,
			receipt.provider,
			transfer.network,
			transfer.assetId,
			transfer.amount,
			transfer.matchKeys,
		);
		const isLowValue =
			transfer.reviewReason === "low_value" ||
			(owner.network.flow === "PAYER_TRANSFER" &&
				transfer.amount < asset.min &&
				!hasHeldMatch);
		if (isLowValue) {
			type LowValueSeenPayload = {
				transaction: string;
				origin?: StoredTransferOrigin;
				match_keys?: string[];
				transfer_facts: TransferFact["facts"];
			};
			const lowValuePayload: LowValueSeenPayload = {
				transaction: transfer.transaction,
				transfer_facts: transfer.facts,
			};
			if (transfer.origin !== null) {
				lowValuePayload.origin = { ...transfer.origin };
			}
			if (transfer.matchKeys.length > 0) {
				lowValuePayload.match_keys = [...transfer.matchKeys];
			}
			await internalAdapter.createPaymentReceipt({
				provider: receipt.provider,
				network: transfer.network,
				asset_id: transfer.assetId,
				asset_amount: transfer.amount.toString(),
				provider_transaction_id: receiptKey,
				payment_reference: transfer.matchKeys[0] ?? receiptKey,
				amount: minorAmount,
				currency,
				provider_transaction_time: compactTimestamp(transfer.occurredAt),
				occurred_at: Math.floor(transfer.occurredAt.getTime() / 1000),
				account: transfer.to,
				...receiptPayerFields(owner.network, transfer.from),
				payer_is_masked: false,
				status: "IGNORED",
				review_reason: "low_value",
				raw: lowValuePayload,
			});
			stored += 1;
			continue;
		}
		const baseRawPayload = {
			transaction: transfer.transaction,
			verification: {
				status: "pending",
				trust: "seen",
				checked_at: checkedAt.toISOString(),
			},
			transfer_facts: transfer.facts,
		};
		const rawPayload =
			transfer.origin !== undefined
				? {
						...baseRawPayload,
						origin: transfer.origin ? { ...transfer.origin } : null,
					}
				: baseRawPayload;
		await internalAdapter.createPaymentReceipt({
			provider: receipt.provider,
			network: transfer.network,
			asset_id: transfer.assetId,
			asset_amount: transfer.amount.toString(),
			provider_transaction_id: receiptKey,
			payment_reference: transfer.matchKeys[0] ?? receipt.payment_reference,
			amount: minorAmount,
			currency,
			provider_transaction_time: compactTimestamp(transfer.occurredAt),
			occurred_at: Math.floor(transfer.occurredAt.getTime() / 1000),
			account: transfer.to,
			...receiptPayerFields(owner.network, transfer.from),
			payer_is_masked: false,
			raw: rawPayload,
		});
		stored += 1;
	}
	return stored;
};

const matchesReceipt = (
	receipt: PaymentReceiptRecord,
	transfer: TransferFact,
	owner: NetworkOwner,
) => {
	if (
		transfer.trust !== "final" ||
		transfer.network !== receipt.network ||
		transferReceiptKey(transfer) !== receipt.provider_transaction_id ||
		transfer.assetId !== receipt.asset_id ||
		transfer.amount.toString() !== receipt.asset_amount
	)
		return false;

	if (owner.network.payer.type !== "address") return true;
	const asset = owner.network.assets.find(({ id }) => id === receipt.asset_id);
	if (
		!asset ||
		fromBaseUnits(transfer.amount, asset).value.amount !== receipt.amount
	) {
		return false;
	}
	const sameAddress = (stored: string, observed: string) => {
		if (stored === observed) return true;
		const collect = owner.adapter.collect;
		if (!collect) return false;
		const address = collect.normalizePayer(receipt.network, stored);
		return (
			address !== null &&
			address === collect.normalizePayer(receipt.network, observed)
		);
	};
	if (!sameAddress(receipt.account, transfer.to)) return false;
	if (receipt.payer_removed_at) return true;
	if (!receipt.payer_identifier || !transfer.from) {
		return receipt.payer_identifier === transfer.from;
	}
	return sameAddress(receipt.payer_identifier, transfer.from);
};

const flagMissingTransfer = async (
	internalAdapter: InternalAdapter,
	receipt: PaymentReceiptRecord,
	currentTime: Date,
) => {
	await internalAdapter.flagSettledPaymentReceiptNeedsReview(
		receipt.id,
		"settled_transfer_missing",
	);
	if (receipt.payment_intent_id) {
		const attempts = await internalAdapter.listPaymentAttemptsForIntent(
			receipt.payment_intent_id,
		);
		const matched = attempts.find((row) => row.receipt_id === receipt.id);
		if (matched) {
			await internalAdapter.updatePaymentAttemptStatusIfCurrent(
				matched.id,
				[matched.status],
				{
					status: matched.status,
					reconciliation_required_at: currentTime,
				},
			);
		}
	}
};

export const handleReceiptVerify = async (
	data: ReceiptVerifyJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter } = deps;
	const receipt = await internalAdapter.findPaymentReceiptById(data.receipt_id);
	if (receipt?.raw.verifiedIncoming) return { status: "unchanged" as const };
	if (receipt?.raw.incoming) {
		const credited = await verifyIncomingTransfer(
			context,
			receipt,
			deps.signal,
		);
		return {
			status: credited ? ("credited" as const) : ("unchanged" as const),
		};
	}
	if (!receipt) {
		if (data.callback && deps.verifyReceiptCallback) {
			const verifyCallback = deps.verifyReceiptCallback;
			const callbackData = data.callback;
			const intent = internalAdapter.findPaymentIntentById
				? await internalAdapter.findPaymentIntentById(
						callbackData.payment_intent_id,
					)
				: null;
			const testClockId = intent?.test_clock_id ?? null;
			return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
				const outcome = await verifyCallback(
					{
						attempt: data.attempt ?? 0,
						callback: callbackData,
					},
					async (nextData, delayMs) => {
						await rescheduleActiveOrEnqueue(
							deps,
							receiptVerifyJobId(nextData.receipt_id),
							{ type: "receipt_verify", data: nextData },
							delayMs,
							async (queues, delay) => {
								await scheduleReceiptVerifyJob(queues, nextData, delay);
							},
						);
					},
				);
				return { status: "callback_verified" as const, outcome };
			});
		}
		return { status: "missing" as const };
	}

	const intent =
		receipt.payment_intent_id && internalAdapter.findPaymentIntentById
			? await internalAdapter.findPaymentIntentById(receipt.payment_intent_id)
			: null;
	const testClockId = intent?.test_clock_id ?? null;
	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? receipt.network,
			receipt.provider,
			testClockId,
		);
		const timing = owner.adapter.describe().timing;
		const flow: AttemptFlow = data.flow ?? "UNSOLICITED";
		const schedule = timing.receiptChecksAfterMs[flow] ?? [];
		const step = data.attempt ?? 0;
		const currentTime = now();

		const storedRaw = rawPayloadSchema.parse(receipt.raw);
		const storedTransaction = z
			.string()
			.min(1)
			.safeParse(storedRaw.transaction);
		const lookupTransaction = storedTransaction.success
			? storedTransaction.data
			: receipt.provider_transaction_id;
		const storedOrigin = z
			.object({
				source: z.number(),
				blockId: z.string(),
			})
			.safeParse(storedRaw.origin);
		const storedEvents = await loadStoredFacts(internalAdapter, {
			receipt_number: receipt.provider_transaction_id,
		});
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const outcome = await calls.lookup(
			{
				network: receipt.network,
				transaction: lookupTransaction,
				flow,
				purpose: receipt.status === "SETTLED" ? "recheck" : "settle",
				prior: storedOrigin.success ? storedOrigin.data : null,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (!outcome.ok) {
			const { counts, alert } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "lookup", outcome: "unavailable" }]),
				currentTime.getTime(),
			);
			const unavailableSince =
				counts.unavailable_since ?? counts.first_checked_at;
			const unavailableDurationMs = Math.max(
				0,
				currentTime.getTime() - unavailableSince,
			);
			if (alert) {
				context.logger.error(
					"Settle checks for this receipt could not run for 30 minutes; the payment network is unreachable",
					{
						domain: "payment",
						action: "receipt.verify_unavailable_alert",
						outcome: "failed",
						provider: { provider: receipt.provider },
						details: {
							code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
							receipt_id: receipt.id,
							network: receipt.network,
							unavailable_checks: counts.unavailable_checks,
							failed_checks: counts.failed_checks,
							unavailable_since: new Date(unavailableSince).toISOString(),
							unavailable_duration_ms: unavailableDurationMs,
							failure_kind: outcome.failure.kind,
						},
					},
				);
			}
			const nextData: ReceiptVerifyJobData = {
				receipt_id: receipt.id,
				attempt: step,
				flow,
				network: receipt.network,
				checks: counts,
				retry: true,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptVerifyJobId(receipt.id),
				{ type: "receipt_verify", data: nextData },
				UNAVAILABLE_CHECK_RETRY_MS,
				async (queues, delay) => {
					await scheduleReceiptVerifyJob(queues, nextData, delay);
				},
			);
			return {
				status: "unavailable_retry_scheduled" as const,
				receiptId: receipt.id,
				counts,
				alert,
				nextDelayMs: UNAVAILABLE_CHECK_RETRY_MS,
			};
		}

		if (outcome.value.status === "final") {
			const matchedTransfer = outcome.value.transfers.find((transfer) =>
				matchesReceipt(receipt, transfer, owner),
			);
			if (receipt.status === "SETTLED") {
				if (!matchedTransfer) {
					await flagMissingTransfer(internalAdapter, receipt, currentTime);
				} else if (intent?.status === PaymentIntentStatus.SUCCEEDED) {
					await finishSettledPayment(
						deps,
						owner,
						intent,
						receipt.account,
						`receipt-verify:${receipt.id}`,
					);
				}
				return {
					status: matchedTransfer
						? ("verified" as const)
						: ("contradicted" as const),
					receiptId: receipt.id,
				};
			}

			if (!matchedTransfer) {
				await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
				return {
					status: "needs_review" as const,
					receiptId: receipt.id,
					seenTransfers: 0,
					settled: false,
				};
			}
			const verifiedRaw: UnknownRecord = {
				...receipt.raw,
				transaction: matchedTransfer.transaction,
			};
			if (matchedTransfer.origin !== null) {
				verifiedRaw.origin = { ...matchedTransfer.origin };
			}
			const verifiedReceipt: PaymentReceiptRecord = {
				...receipt,
				raw: verifiedRaw,
			};
			if (matchedTransfer.reviewReason === "low_value") {
				verifiedReceipt.review_reason = "low_value";
			}
			const settlement = await matchAndSettleVerifiedReceipt(
				deps,
				verifiedReceipt,
				owner,
				currentTime,
				`receipt-verify:${receipt.id}`,
				matchedTransfer.transaction,
				matchedTransfer.matchKeys,
				new Set(outcome.value.transfers.map(transferReceiptKey)),
			);
			return {
				status: "final" as const,
				receiptId: receipt.id,
				transfers: outcome.value.transfers.length,
				matched: settlement.matched,
				paymentIntentId: settlement.paymentIntentId,
			};
		}

		if (outcome.value.status === "pending") {
			const { counts } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "lookup", outcome: "inconclusive" }]),
				currentTime.getTime(),
			);
			const seenTransfers = outcome.value.transfers.filter(
				(transfer) => transfer.trust === "seen",
			);
			if (seenTransfers.length > 0) {
				await recordSeenTransferOnReceipt(
					internalAdapter,
					receipt,
					seenTransfers,
					currentTime,
					owner,
				);
			}
			if (step + 1 < schedule.length) {
				const nextDelayMs = schedule[step + 1]!;
				const nextData: ReceiptVerifyJobData = {
					receipt_id: receipt.id,
					attempt: step + 1,
					flow,
					network: receipt.network,
					checks: counts,
					retry: false,
				};
				await rescheduleActiveOrEnqueue(
					deps,
					receiptVerifyJobId(receipt.id),
					{ type: "receipt_verify", data: nextData },
					nextDelayMs,
					async (queues, delay) => {
						await scheduleReceiptVerifyJob(queues, nextData, delay);
					},
				);
				return {
					status: "pending" as const,
					receiptId: receipt.id,
					seenTransfers: seenTransfers.length,
					settled: false,
					counts,
					nextDelayMs,
				};
			}
			await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
			return {
				status: "needs_review" as const,
				receiptId: receipt.id,
				seenTransfers: seenTransfers.length,
				settled: false,
				counts,
			};
		}

		if (
			owner.network.flow === "PAYER_TRANSFER" &&
			receipt.status === "DETECTED"
		) {
			await applyDroppedReceiptGrace(
				deps,
				receipt.provider,
				receipt.network,
				[receipt.provider_transaction_id],
				currentTime,
			);
		}

		const { counts } = countSettleCheck(
			data.checks,
			foldSettleChecks([{ source: "lookup", outcome: "failed" }]),
			currentTime.getTime(),
		);
		if (step + 1 < schedule.length) {
			const nextDelayMs = schedule[step + 1]!;
			const nextData: ReceiptVerifyJobData = {
				receipt_id: receipt.id,
				attempt: step + 1,
				flow,
				network: receipt.network,
				checks: counts,
				retry: false,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptVerifyJobId(receipt.id),
				{ type: "receipt_verify", data: nextData },
				nextDelayMs,
				async (queues, delay) => {
					await scheduleReceiptVerifyJob(queues, nextData, delay);
				},
			);
			return {
				status: "retry_scheduled" as const,
				receiptId: receipt.id,
				counts,
				nextDelayMs,
			};
		}

		await internalAdapter.reviewPaymentReceipt(receipt.id, "unverified");
		return { status: "needs_review" as const, receiptId: receipt.id, counts };
	});
};

export const handleReceiptRecheck = async (
	data: ReceiptRecheckJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter } = deps;
	const receipt = await internalAdapter.findPaymentReceiptById(data.receipt_id);
	if (!receipt) return { status: "missing" as const };
	if (receipt.status !== "SETTLED") {
		return { status: "skipped" as const, receiptId: receipt.id };
	}

	const intent =
		receipt.payment_intent_id && internalAdapter.findPaymentIntentById
			? await internalAdapter.findPaymentIntentById(receipt.payment_intent_id)
			: null;
	const testClockId = intent?.test_clock_id ?? null;

	return runWithOptionalRowClock(internalAdapter, testClockId, async () => {
		const owner = await resolveNetworkOrDelay(
			deps,
			data.network ?? receipt.network,
			receipt.provider,
			testClockId,
		);
		const currentTime = now();
		const storedRaw = rawPayloadSchema.parse(receipt.raw);
		const storedTransaction = z
			.string()
			.min(1)
			.safeParse(storedRaw.transaction);
		const lookupTransaction = storedTransaction.success
			? storedTransaction.data
			: receipt.provider_transaction_id;
		const storedOrigin = z
			.object({
				source: z.number(),
				blockId: z.string(),
			})
			.safeParse(storedRaw.origin);
		const storedEvents = await loadStoredFacts(internalAdapter, {
			receipt_number: receipt.provider_transaction_id,
		});
		const calls = context.paymentRegistry.callsFor(owner.adapter);
		const outcome = await calls.lookup(
			{
				network: receipt.network,
				transaction: lookupTransaction,
				purpose: "recheck",
				prior: storedOrigin.success ? storedOrigin.data : null,
				events: storedEvents,
				now: currentTime,
			},
			deps.signal,
		);

		if (!outcome.ok) {
			const { counts, alert } = countSettleCheck(
				data.checks,
				foldSettleChecks([{ source: "recheck", outcome: "unavailable" }]),
				currentTime.getTime(),
			);
			const unavailableSince =
				counts.unavailable_since ?? counts.first_checked_at;
			const unavailableDurationMs = Math.max(
				0,
				currentTime.getTime() - unavailableSince,
			);
			if (alert) {
				context.logger.error(
					"Post-settle receipt rechecks could not run for 30 minutes; the payment network is unreachable",
					{
						domain: "payment",
						action: "receipt.recheck_unavailable_alert",
						outcome: "failed",
						provider: { provider: receipt.provider },
						details: {
							code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
							receipt_id: receipt.id,
							network: receipt.network,
							unavailable_checks: counts.unavailable_checks,
							failed_checks: counts.failed_checks,
							unavailable_since: new Date(unavailableSince).toISOString(),
							unavailable_duration_ms: unavailableDurationMs,
							failure_kind: outcome.failure.kind,
						},
					},
				);
			}
			const nextData: ReceiptRecheckJobData = {
				receipt_id: receipt.id,
				network: receipt.network,
				checks: counts,
			};
			await rescheduleActiveOrEnqueue(
				deps,
				receiptRecheckJobId(receipt.id),
				{ type: "receipt_recheck", data: nextData },
				UNAVAILABLE_CHECK_RETRY_MS,
				async (queues, delay) => {
					await scheduleReceiptRecheckJob(queues, nextData, delay);
				},
			);
			return {
				status: "unavailable" as const,
				receiptId: receipt.id,
				counts,
				alert,
			};
		}

		const verified =
			outcome.value.status === "final" &&
			outcome.value.transfers.some((transfer) =>
				matchesReceipt(receipt, transfer, owner),
			);

		if (verified) {
			context.logger.info("Post-settle 24-hour receipt recheck verified", {
				domain: "payment",
				action: "receipt.recheck",
				outcome: "success",
				provider: { provider: receipt.provider },
				details: {
					receipt_id: receipt.id,
					network: receipt.network,
					recheck_status: "verified",
					prior_source: storedOrigin.success ? storedOrigin.data.source : null,
				},
			});
			return { status: "verified" as const, receiptId: receipt.id };
		}

		await flagMissingTransfer(internalAdapter, receipt, currentTime);

		context.logger.error(
			"Post-settle 24-hour recheck did not find the settled transfer on chain; flagged for review without writing a ledger entry",
			{
				domain: "payment",
				action: "receipt.recheck_missing",
				outcome: "failed",
				provider: { provider: receipt.provider },
				details: {
					receipt_id: receipt.id,
					network: receipt.network,
					review_reason: "settled_transfer_missing",
					lookup_status: outcome.value.status,
					prior_source: storedOrigin.success ? storedOrigin.data.source : null,
				},
			},
		);

		return {
			status: "flagged_missing" as const,
			receiptId: receipt.id,
			reviewReason: "settled_transfer_missing" as const,
		};
	});
};

const checkX402Network = async (
	adapter: PaymentProviderAdapter,
	data: NetworkCheckJobData,
	deps: NeutralJobDependencies,
	currentTime: Date,
) => {
	const facilitator = deps.context.x402Facilitator ?? null;
	if (adapter.x402Check === undefined || facilitator === null) return null;
	const timeout = AbortSignal.timeout(X402_CHECK_TIMEOUT_MS);
	const signal =
		deps.signal === undefined
			? timeout
			: AbortSignal.any([deps.signal, timeout]);
	const checked = await adapter.x402Check({ network: data.network }, signal);
	if (checked === null) return null;
	const { network } = checked;
	const check =
		checked.check.outcome === "passed"
			? await checkX402Facilitator(
					facilitator,
					network,
					data.x402_origin ?? null,
					deps.signal,
				)
			: checked.check;
	const transition = await deps.internalAdapter.recordProviderNetworkHealth({
		provider: X402_HEALTH_PROVIDER,
		network,
		outcome: check.outcome,
		code: check.code,
		holdSettlement: checked.check.holdSettlement,
		checkedAt: currentTime,
	});
	const { counts, alert } = countSettleCheck(
		data.x402_checks,
		foldSettleChecks([
			{
				source: "x402",
				outcome:
					check.outcome === "passed"
						? "confirmed"
						: check.outcome === "failed"
							? "failed"
							: "unavailable",
			},
		]),
		currentTime.getTime(),
	);
	if (alert) {
		const unavailableSince = counts.unavailable_since ?? currentTime.getTime();
		deps.context.logger.error(
			"x402 token checks could not run for 30 minutes; no source answered",
			{
				domain: "payment",
				action: "x402.network_check_unavailable_alert",
				outcome: "failed",
				provider: { provider: data.provider },
				details: {
					code: "PAYMENT_NETWORK_CHECKS_UNAVAILABLE",
					network,
					unavailable_checks: counts.unavailable_checks,
					failed_checks: counts.failed_checks,
					unavailable_since: new Date(unavailableSince).toISOString(),
					unavailable_duration_ms: currentTime.getTime() - unavailableSince,
				},
			},
		);
	}
	return {
		network,
		outcome: check.outcome,
		code: check.code,
		status: transition.record?.status ?? ("unchecked" as const),
		counts,
		alert,
		origin:
			check.outcome === "passed"
				? facilitator.origin
				: (data.x402_origin ?? null),
	};
};

const releaseSettlementHeldReceipts = async (
	deps: NeutralJobDependencies,
	owner: NetworkOwner,
	currentTime: Date,
): Promise<{ released: number; settled: number }> => {
	const held = await deps.internalAdapter.listPaymentReceiptsInReview({
		provider: owner.adapter.id,
		network: owner.network.id,
		review_reason: SETTLEMENT_HELD_REVIEW_REASON,
		limit: SETTLEMENT_HELD_RELEASE_LIMIT,
	});
	let settled = 0;
	for (const receipt of held) {
		const result = await matchAndSettleVerifiedReceipt(
			deps,
			receipt,
			owner,
			currentTime,
			`settlement-hold-released:${receipt.id}`,
		).catch((error) => {
			deps.context.logger.warn(
				"Could not match a receipt held for settlement after its network recovered",
				{
					domain: "payment",
					action: "receipt.settlement_hold_release",
					outcome: "failed",
					provider: { provider: receipt.provider },
					details: { receipt_id: receipt.id, network: receipt.network },
					error,
				},
			);
			return null;
		});
		if (result?.matched === true) settled += 1;
	}
	return { released: held.length, settled };
};

export const handleNetworkCheck = async (
	data: NetworkCheckJobData,
	deps: NeutralJobDependencies,
) => {
	const {
		context,
		adapter: dbAdapter,
		internalAdapter,
		queues,
		apiVersion,
	} = deps;
	const hasProvider = context.paymentRegistry.has(data.provider);
	const adapter = hasProvider
		? context.paymentRegistry.adapter(data.provider)
		: null;
	const network =
		adapter
			?.describe()
			.networks.find((candidate) => candidate.id === data.network) ?? null;
	if (!adapter || !network) {
		const redis = deps.redis !== undefined ? deps.redis : getOptionalRedis();
		if (await hasWorkerHeartbeat(redis, data.provider, data.slug)) {
			return delayUnresolvableNetwork(
				deps.job,
				deps.token,
				data.network,
				context,
			);
		}
		return {
			status: "skipped" as const,
			reason: hasProvider
				? ("network_inactive" as const)
				: ("provider_inactive" as const),
		};
	}

	const currentTime = now();
	const calls = context.paymentRegistry.callsFor(adapter);
	const checkOutcome = await calls.check(
		{ network: data.network },
		deps.signal,
	);
	const outcome = checkOutcome.ok ? checkOutcome.value.outcome : "inconclusive";
	const code = checkOutcome.ok
		? checkOutcome.value.code
		: checkOutcome.failure.kind;
	const results = checkOutcome.ok ? checkOutcome.value.results : [];
	const latestTime = checkOutcome.ok ? checkOutcome.value.latestTime : null;
	const holdSettlement = checkOutcome.ok
		? checkOutcome.value.holdSettlement
		: undefined;

	const recordAndExtend = async () => {
		const transition = await internalAdapter.recordProviderNetworkHealth({
			provider: data.provider,
			network: data.network,
			outcome,
			code,
			holdSettlement,
			checkedAt: currentTime,
		});
		const extended =
			transition.transition === "recovered" &&
			transition.record &&
			transition.outageDurationMs > 0
				? await internalAdapter.extendLivePayerTransferAttemptsForNetwork(
						data.provider,
						data.network,
						transition.outageDurationMs,
						currentTime,
					)
				: [];
		return { transition, extended };
	};
	const { transition, extended } = await runWithTransaction(
		dbAdapter,
		recordAndExtend,
	);

	const targetQueues = queues ?? context.internalQueues;
	const dispatchContext =
		targetQueues && !context.internalQueues
			? { ...context, internalQueues: targetQueues }
			: context;

	const extendedAttempts = extended.length;
	let heldReleased = { released: 0, settled: 0 };
	if (transition.transition === "became_unhealthy" && transition.record) {
		const outageStartedAt = transition.record.outage_started_at ?? currentTime;
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PROVIDER_NETWORK_UNHEALTHY,
			data: {
				provider: data.provider,
				network: data.network,
				code: transition.record.code,
				checked_at: Math.floor(currentTime.getTime() / 1000),
				outage_started_at: Math.floor(outageStartedAt.getTime() / 1000),
			},
			object_type: "provider_network",
			object_id: `${data.provider}:${data.network}`,
			api_version: apiVersion,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PROVIDER_NETWORK_UNHEALTHY,
				`${data.provider}:${data.network}:${outageStartedAt.getTime()}`,
			),
		});
		if (targetQueues) {
			await enqueueWebhookDeliveriesForEvent(event, dispatchContext).catch(
				(error) => {
					context.logger.warn(
						"Could not enqueue webhook deliveries for provider.network_unhealthy",
						{
							event: { id: event.id, type: event.type },
							error,
						},
					);
				},
			);
		}
	} else if (transition.transition === "recovered" && transition.record) {
		if (network.flow === "PAYER_TRANSFER") {
			heldReleased = await releaseSettlementHeldReceipts(
				deps,
				{ adapter, network },
				currentTime,
			);
		}
		const healthySince = transition.record.healthy_since ?? currentTime;
		if (targetQueues) {
			for (const attempt of extended) {
				const expireAt = attempt.watch_until ?? attempt.expires_at;
				if (expireAt !== null) {
					await scheduleAttemptExpireJob(
						targetQueues,
						{ attempt_id: attempt.id, network: attempt.network },
						expireAt,
					);
				}
			}
		}
		const event = await internalAdapter.createEvent({
			type: EventsEnum.PROVIDER_NETWORK_RECOVERED,
			data: {
				provider: data.provider,
				network: data.network,
				checked_at: Math.floor(currentTime.getTime() / 1000),
				healthy_since: Math.floor(healthySince.getTime() / 1000),
				outage_started_at: transition.previousOutageStartedAt
					? Math.floor(transition.previousOutageStartedAt.getTime() / 1000)
					: null,
				outage_duration_ms: transition.outageDurationMs,
			},
			object_type: "provider_network",
			object_id: `${data.provider}:${data.network}`,
			api_version: apiVersion,
			idempotency_key: generateEventIdempotencyKey(
				EventsEnum.PROVIDER_NETWORK_RECOVERED,
				`${data.provider}:${data.network}:${healthySince.getTime()}`,
			),
		});
		if (targetQueues) {
			await enqueueWebhookDeliveriesForEvent(event, dispatchContext).catch(
				(error) => {
					context.logger.warn(
						"Could not enqueue webhook deliveries for provider.network_recovered",
						{
							event: { id: event.id, type: event.type },
							error,
						},
					);
				},
			);
		}
	}

	const x402 = await checkX402Network(adapter, data, deps, currentTime);

	const nextEveryMs =
		transition.record?.status === "healthy"
			? NETWORK_CHECK_HEALTHY_EVERY_MS
			: NETWORK_CHECK_UNHEALTHY_EVERY_MS;
	if (targetQueues) {
		await upsertNetworkCheckScheduler(
			targetQueues,
			x402 === null
				? data
				: { ...data, x402_checks: x402.counts, x402_origin: x402.origin },
			nextEveryMs,
		).catch(() => null);
	}

	const failedChecks = results.filter(
		(entry) => entry.status === "fail",
	).length;
	const warnedChecks = results.filter(
		(entry) => entry.status === "warn",
	).length;
	const latestBlockAgeSeconds =
		latestTime !== null
			? Math.floor((currentTime.getTime() - latestTime.getTime()) / 1000)
			: null;
	context.logger.info("Completed provider network health check", {
		domain: "payment",
		action: "provider.network_check",
		outcome: outcome === "passed" ? "success" : "degraded",
		provider: { provider: data.provider },
		details: {
			network: data.network,
			slug: data.slug,
			check_outcome: outcome,
			health_status: transition.record?.status ?? "unchecked",
			health_code: transition.record?.code ?? code,
			transition: transition.transition,
			outage_duration_ms: transition.outageDurationMs,
			extended_attempts: extendedAttempts,
			held_receipts_released: heldReleased.released,
			held_receipts_settled: heldReleased.settled,
			checks_total: results.length,
			checks_failed: failedChecks,
			checks_warned: warnedChecks,
			latest_block_time: latestTime?.toISOString() ?? null,
			latest_block_age_seconds: latestBlockAgeSeconds,
			next_check_every_ms: nextEveryMs,
		},
	});

	return {
		status: transition.record?.status ?? ("unchecked" as const),
		outcome,
		code: transition.record?.code ?? code,
		transition: transition.transition,
		outageDurationMs: transition.outageDurationMs,
		extendedAttempts,
		heldReleased,
		nextEveryMs,
		results,
		x402,
	};
};

export const applyDroppedReceiptGrace = async (
	deps: Pick<NeutralJobDependencies, "internalAdapter" | "queues" | "context">,
	provider: string,
	network: string,
	droppedReceipts: readonly string[],
	currentTime: Date,
): Promise<number> => {
	if (droppedReceipts.length === 0) return 0;
	const { internalAdapter, context } = deps;
	const queues = deps.queues ?? context.internalQueues;
	const minWatchUntil = new Date(
		currentTime.getTime() + DROPPED_RECEIPT_WATCH_GRACE_MS,
	);
	let extendedCount = 0;

	for (const droppedId of droppedReceipts) {
		const receipt =
			(await internalAdapter.findPaymentReceiptByProviderTransactionId(
				provider,
				network,
				droppedId,
			)) ?? (await internalAdapter.findPaymentReceiptById(droppedId));
		if (!receipt) continue;

		const candidateAttempts: PaymentAttemptRecord[] = [];
		if (receipt.payment_intent_id) {
			const attempts = await internalAdapter.listPaymentAttemptsForIntent(
				receipt.payment_intent_id,
			);
			for (const attempt of attempts) {
				if (
					attempt.flow === "PAYER_TRANSFER" &&
					attempt.network === receipt.network &&
					isLivePaymentAttempt(attempt)
				) {
					candidateAttempts.push(attempt);
				}
			}
		} else if (internalAdapter.findHeldPaymentAttemptMatchKey) {
			const heldKey = await internalAdapter.findHeldPaymentAttemptMatchKey(
				receipt.provider,
				receipt.network,
				receipt.payment_reference,
			);
			if (heldKey) {
				const attempt = await internalAdapter.findPaymentAttempt(
					heldKey.attempt_id,
				);
				if (
					attempt &&
					attempt.flow === "PAYER_TRANSFER" &&
					attempt.network === receipt.network &&
					isLivePaymentAttempt(attempt)
				) {
					candidateAttempts.push(attempt);
				}
			}
		}

		for (const attempt of candidateAttempts) {
			const previousWatchUntilMs = attempt.watch_until?.getTime() ?? null;
			const updated = await internalAdapter.extendAttemptWatchUntil(
				attempt.id,
				minWatchUntil,
			);
			const actuallyExtended =
				updated !== null &&
				updated.watch_until !== null &&
				(previousWatchUntilMs === null ||
					updated.watch_until.getTime() > previousWatchUntilMs);
			if (actuallyExtended && updated.watch_until !== null) {
				extendedCount += 1;
				if (queues) {
					await scheduleAttemptExpireJob(
						queues,
						{ attempt_id: updated.id, network: updated.network },
						updated.watch_until,
					);
				}
			}
		}
	}

	return extendedCount;
};

export const handleObserve = async (
	data: ObserveJobData,
	deps: NeutralJobDependencies,
) => {
	const { context, internalAdapter, queues } = deps;
	const adapter = context.paymentRegistry
		.router()
		.byStream(data.provider, data.stream);
	if (!adapter || !adapter.observe) {
		return delayUnresolvableNetwork(
			deps.job,
			deps.token,
			data.network ?? `${data.provider}:${data.stream}`,
			context,
		);
	}
	const stream = adapter.observe
		.streams()
		.find((candidate) => candidate.id === data.stream);
	if (!stream) {
		return delayUnresolvableNetwork(
			deps.job,
			deps.token,
			data.network ?? `${data.provider}:${data.stream}`,
			context,
		);
	}
	const adapterNetwork = adapter
		.describe()
		.networks.find((candidate) => candidate.id === stream.network);
	const owner = adapterNetwork
		? { adapter, network: adapterNetwork }
		: await resolveNetworkOrDelay(deps, stream.network);
	const asset = owner.network.assets[0];
	const account = owner.network.accounts[0];
	const currency = networkCurrency(owner.network);
	if (!asset || !account || currency === null) {
		return { status: "skipped" as const, reason: "network_incomplete" };
	}
	const calls = context.paymentRegistry.callsFor(adapter);
	const currentTime = now();
	return readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: currentTime,
		head: (streamId, asOf) => calls.head(streamId, asOf, deps.signal),
		scan: (input) => calls.scan(input, deps.signal),
		pending: async () =>
			(
				await internalAdapter.listUnverifiedPaymentReceipts({
					provider: adapter.id,
					network: owner.network.id,
					limit: PENDING_SEEN_RECEIPTS_LIMIT,
				})
			).map((receipt) => ({ receipt: receipt.provider_transaction_id })),
		storeFacts: (facts) =>
			ingestObservedTransfers({
				context,
				provider: adapter.id,
				kind: stream.id,
				asset,
				assetFor: (assetId) => assetForNetwork(owner.network, assetId),
				currency,
				now: currentTime,
				facts,
				apply: async (fact) => {
					const receiptKey = transferReceiptKey(fact);
					const existing =
						await internalAdapter.findPaymentReceiptByProviderTransactionId(
							adapter.id,
							fact.network,
							receiptKey,
						);
					if (
						existing?.status === "SETTLED" &&
						existing.payment_intent_id &&
						fact.trust !== "seen" &&
						matchesReceipt(existing, fact, owner)
					) {
						const intent = await internalAdapter.findPaymentIntentById(
							existing.payment_intent_id,
						);
						if (intent?.status === PaymentIntentStatus.SUCCEEDED) {
							await finishSettledPayment(
								deps,
								owner,
								intent,
								existing.account,
								`observe:${adapter.id}:${stream.id}:${receiptKey}`,
							);
						}
						return "duplicate";
					}
					if (
						existing &&
						(existing.status === "SETTLED" ||
							existing.status === "HELD" ||
							existing.status === "IGNORED" ||
							fact.trust === "seen")
					) {
						return "duplicate";
					}
					if (existing && !matchesReceipt(existing, fact, owner)) {
						await internalAdapter.reviewPaymentReceipt(
							existing.id,
							"unverified",
						);
						return "unmatched";
					}
					const factAsset =
						assetForNetwork(owner.network, fact.assetId) ?? asset;
					const minorAmount = fromBaseUnits(fact.amount, factAsset).value
						.amount;
					if (minorAmount <= 0) return "duplicate";
					const hasHeldMatch = await hasLiveOrFullHeldMatch(
						internalAdapter,
						adapter.id,
						fact.network,
						fact.assetId,
						fact.amount,
						fact.matchKeys,
					);
					const isLowValue =
						fact.reviewReason === "low_value" ||
						(owner.network.flow === "PAYER_TRANSFER" &&
							fact.amount < factAsset.min &&
							!hasHeldMatch);
					type ObservedTransferRawPayload = {
						transaction: string;
						origin?: StoredTransferOrigin;
						match_keys?: string[];
					};
					const observeBase: ObservedTransferRawPayload = {
						transaction: fact.transaction,
					};
					if (fact.origin !== null) {
						observeBase.origin = { ...fact.origin };
					}
					if (fact.matchKeys.length > 0) {
						observeBase.match_keys = [...fact.matchKeys];
					}
					if (isLowValue) {
						if (!existing) {
							await internalAdapter.createPaymentReceipt({
								provider: adapter.id,
								network: fact.network,
								asset_id: fact.assetId,
								asset_amount: fact.amount.toString(),
								provider_transaction_id: receiptKey,
								payment_reference: fact.matchKeys[0] ?? receiptKey,
								amount: minorAmount,
								currency,
								provider_transaction_time: compactTimestamp(fact.occurredAt),
								occurred_at: Math.floor(fact.occurredAt.getTime() / 1000),
								account: fact.to,
								...receiptPayerFields(owner.network, fact.from),
								payer_is_masked: false,
								status: "IGNORED",
								review_reason: "low_value",
								raw: observeBase,
							});
						} else if (existing.status === "DETECTED") {
							await internalAdapter.updatePaymentReceipt(existing.id, {
								status: "IGNORED",
								review_reason: "low_value",
								raw: observeBase,
							});
						}
						return "unmatched";
					}
					if (fact.trust === "final") {
						const payerFields = receiptPayerFields(owner.network, fact.from);
						const relocatedCandidate = existing
							? { ...existing, raw: observeBase }
							: {
									id: "",
									provider: adapter.id,
									network: fact.network,
									asset_id: fact.assetId,
									asset_amount: fact.amount.toString(),
									amount: minorAmount,
									currency,
									account: fact.to,
									payer_type: payerFields.payer_type,
									payer_identifier: payerFields.payer_identifier,
									payer_hash: null,
									payer_removed_at: null,
									provider_transaction_id: receiptKey,
									status: "UNMATCHED",
									review_reason: null,
									raw: observeBase,
								};
						const relocatedConflict =
							await findOutstandingRelocatedTransferConflict(
								deps.adapter,
								relocatedCandidate,
								{ paymentRegistry: context.paymentRegistry },
							);
						if (relocatedConflict) {
							if (!existing) {
								const held = await internalAdapter.createPaymentReceipt({
									provider: adapter.id,
									network: fact.network,
									asset_id: fact.assetId,
									asset_amount: fact.amount.toString(),
									provider_transaction_id: receiptKey,
									payment_reference: fact.matchKeys[0] ?? receiptKey,
									amount: minorAmount,
									currency,
									provider_transaction_time: compactTimestamp(fact.occurredAt),
									occurred_at: Math.floor(fact.occurredAt.getTime() / 1000),
									account: fact.to,
									...payerFields,
									payer_is_masked: false,
									status: "NEEDS_REVIEW",
									review_reason: RELOCATED_TRANSFER_REVIEW_REASON,
									raw: observeBase,
								});
								context.logger.warn(
									"Held relocated transfer receipt for review while prior settlement remains outstanding",
									{
										domain: "payment",
										action: "receipt.relocated_transfer_held",
										outcome: "degraded",
										provider: { provider: held.provider },
										details: {
											receipt_id: held.id,
											conflicting_receipt_id: relocatedConflict.sibling.id,
											network: held.network,
											transaction: relocatedConflict.transaction,
											review_reason: RELOCATED_TRANSFER_REVIEW_REASON,
										},
									},
								);
							} else {
								await parkRelocatedTransferReceipt(
									deps,
									existing,
									relocatedConflict,
									observeBase,
								);
							}
							return "unmatched";
						}
					}
					const observeRawPayload =
						fact.trust === "seen"
							? {
									...observeBase,
									verification: {
										status: "pending",
										trust: "seen",
										checked_at: currentTime.toISOString(),
									},
								}
							: observeBase;
					const receipt =
						existing ??
						(await internalAdapter.createPaymentReceipt({
							provider: adapter.id,
							network: fact.network,
							asset_id: fact.assetId,
							asset_amount: fact.amount.toString(),
							provider_transaction_id: receiptKey,
							payment_reference: fact.matchKeys[0] ?? receiptKey,
							amount: minorAmount,
							currency,
							provider_transaction_time: compactTimestamp(fact.occurredAt),
							occurred_at: Math.floor(fact.occurredAt.getTime() / 1000),
							account: fact.to,
							...receiptPayerFields(owner.network, fact.from),
							payer_is_masked: false,
							raw: observeRawPayload,
						}));
					if (fact.trust === "seen") {
						const targetQueues = queues ?? context.internalQueues;
						if (targetQueues) {
							await enqueueReceiptVerifyJob(targetQueues, {
								receipt_id: receipt.id,
								attempt: 0,
								flow: owner.network.flow,
								network: fact.network,
							});
						}
						return "unmatched";
					}
					const settled = await matchAndSettleVerifiedReceipt(
						deps,
						existing
							? { ...existing, raw: { ...existing.raw, ...observeBase } }
							: receipt,
						owner,
						currentTime,
						`observe:${adapter.id}:${stream.id}:${receiptKey}`,
						fact.transaction,
						fact.matchKeys,
					);
					return settled.matched ? "recovered" : "unmatched";
				},
			}),
		onDropped: async (dropped) => {
			await applyDroppedReceiptGrace(
				deps,
				adapter.id,
				owner.network.id,
				dropped,
				currentTime,
			);
		},
		cursors: internalAdapter,
		logger: context.logger,
	});
};
