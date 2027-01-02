import { createHash } from "node:crypto";

import { ApiError } from "@senly/errors";
import { ProviderEventRecordStatus } from "@senly/machines";
import type {
	CallbackSource,
	PaymentBinding,
	PaymentStatus,
} from "@senly/provider";
import {
	CheckoutSessionMode,
	CheckoutSessionStatus,
	EventsEnum,
	PaymentIntentStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { lateCheckoutCreditTotal } from "@/core/checkout/late-payment-credit";
import { settleCheckoutForPaidIntent } from "@/core/checkout/settle-paid-checkout";
import { realClock } from "@/core/context/clock";
import {
	completePaymentMethodConfirmation,
	PAYMENT_METHOD_CONFIRMATION_KIND,
} from "@/core/customer-portal/payment-method-confirmation";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { violatesConstraint } from "@/core/idempotency";
import {
	automaticRefundIdempotencyKey,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import { sealSecret } from "@/core/security/secret-box";
import type {
	PaymentAttemptRecord,
	PaymentContext,
} from "@/core/types/context";

import { isLivePaymentAttempt } from "./attempts/attempt-rounds";
import { movePaymentAttempt } from "./attempts/status";
import { createConfiguredReceipt } from "./receipt-identity";
import { assertConfirmedSettleCheck, foldSettleChecks } from "./settle-check";
import { lockReceiptPaymentOwners, settleReceipt } from "./settle-receipt";

type Success = Extract<PaymentStatus, { status: "succeeded" }>;

const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");

export function verifiedAccount({
	account,
	mode,
	merchant,
	testClock,
}: CallbackSource) {
	return digest(
		JSON.stringify(["verified", account, mode, merchant, testClock]),
	);
}
export async function claimProof(
	context: PaymentContext,
	binding: CallbackSource,
	proof: Success,
	intentId: string,
	sessionId: string | null,
) {
	const { providerId } = binding;
	const payload = JSON.stringify(proof);
	await context.internalAdapter.createProviderEventRecord({
		provider: providerId,
		provider_account_id: verifiedAccount(binding),
		event_id: digest(proof.transactionId),
		event_type: "provider.payment",
		payment_intent_id: intentId,
		checkout_session_id: sessionId,
		payload_hash: digest(payload),
		raw_payload: sealSecret(payload, context.secret, "field-encryption"),
		status: ProviderEventRecordStatus.PROCESSED,
		processed_at: realClock.now(),
	});
}

class SettlementConflict extends ApiError {
	constructor() {
		super(
			"The verified payment conflicts with the saved checkout or receipt.",
			"INVALID_STATUS_TRANSITION",
			409,
		);
	}
}

type ChargeOrigin =
	| { sessionId: string; invoiceId?: never }
	| { sessionId: null; invoiceId?: string };

export async function settleConfiguredPayment(
	context: PaymentContext,
	processEvents: (intentId: string) => Promise<void>,
	attempt: PaymentAttemptRecord,
	proof: Success,
	binding: PaymentBinding,
	origin: ChargeOrigin,
): Promise<void> {
	try {
		await capture(context, processEvents, attempt, proof, binding, origin);
	} catch (error) {
		if (
			!(error instanceof SettlementConflict) &&
			!violatesConstraint(error, "provider_event_records_provider_event_idx") &&
			!violatesConstraint(
				error,
				"payment_receipts_provider_network_receipt_idx",
			) &&
			!violatesConstraint(error, "payment_attempt_provider_reference_idx")
		)
			throw error;
		const live = await context.internalAdapter.findPaymentAttempt(attempt.id);
		if (live && isLivePaymentAttempt(live)) {
			const now = realClock.now();
			await context.internalAdapter.updatePaymentAttemptStatusIfCurrent(
				live.id,
				[live.status],
				{
					status: live.status,
					checked_at: now,
					reconciliation_required_at: live.reconciliation_required_at ?? now,
					next_check_at: null,
				},
			);
		}
		throw new SettlementConflict();
	}
}

export async function resolveChargeSessionId(
	store: Pick<
		PaymentContext["internalAdapter"],
		"findCheckoutSessionByPaymentIntentId"
	>,
	intentId: string,
	chargeSessionId: string | null,
) {
	if (chargeSessionId !== null) return chargeSessionId;
	const linked = await store.findCheckoutSessionByPaymentIntentId(
		stripPrefix(intentId),
	);
	return linked?.id ?? null;
}

async function capture(
	context: PaymentContext,
	processEvents: (intentId: string) => Promise<void>,
	attempt: PaymentAttemptRecord,
	proof: Success,
	binding: PaymentBinding,
	origin: ChargeOrigin,
): Promise<void> {
	const { sessionId: chargeSessionId, invoiceId: chargeInvoiceId } = origin;
	const { adapter, internalAdapter: store, version: apiVersion } = context;
	const { provider, network, payment_intent_id: intentId } = attempt;
	const requestId = "checkout-settle:" + attempt.id;
	const owner = await store.findPaymentIntentById(intentId);
	if (
		!owner ||
		(chargeSessionId !== null &&
			chargeSessionId !== owner.metadata?.checkout_session_id) ||
		(chargeInvoiceId
			? !!owner.metadata?.checkout_session_id ||
				owner.invoice_id !== chargeInvoiceId ||
				(attempt.flow !== "HOSTED" && attempt.flow !== "POPUP")
			: chargeSessionId === null && attempt.flow !== "PUSH_PROMPT") ||
		binding.registration !== provider ||
		binding.account !== proof.account ||
		binding.operation !== "collect" ||
		(chargeSessionId !== null && (owner.invoice_id || owner.subscription_id)) ||
		owner.test_clock_id
	)
		throw new SettlementConflict();

	const sessionId = await resolveChargeSessionId(
		store,
		intentId,
		chargeSessionId,
	);
	if (chargeInvoiceId && sessionId) throw new SettlementConflict();
	const refundable =
		proof.refundable !== false &&
		context.paymentRegistry.configured?.refundSources.some(
			(source) =>
				source.registration === provider &&
				source.account === binding.account &&
				source.providerId === binding.providerId,
		);
	const change = await atomicStateChange(adapter, store, {
		requireTransaction: true,
		execute: async () => {
			const receipt = await store.lockPaymentReceiptByProviderTransactionId(
				provider,
				network,
				proof.transactionId,
			);
			await lockReceiptPaymentOwners(store, owner);
			const [session] = sessionId
				? await getAdapterOperations(adapter).findMany(
						"checkout_sessions",
						[{ field: "id", value: stripPrefix(sessionId) }],
						{ limit: 1, lock: "update" },
					)
				: [];
			if (
				sessionId &&
				(!session ||
					(chargeSessionId !== null &&
						session.mode !== CheckoutSessionMode.PAYMENT) ||
					session.test_clock_id ||
					session.customer_id !== stripPrefix(owner.customer_id))
			)
				throw new SettlementConflict();
			await store.lockPaymentIntent(intentId);
			const attempts = await store.lockPaymentAttemptsForIntent(intentId);
			const target = attempts.find((item) => item.id === attempt.id);
			const intent = await store.findPaymentIntentById(intentId);
			if (
				!intent ||
				!target ||
				intent.invoice_id !== owner.invoice_id ||
				intent.subscription_id !== owner.subscription_id ||
				intent.test_clock_id ||
				intent.customer_id !== owner.customer_id ||
				(chargeSessionId !== null &&
					intent.metadata?.checkout_session_id !== chargeSessionId) ||
				intent.currency !== proof.money.currency ||
				intent.amount !== proof.money.amount ||
				target.provider !== provider ||
				target.network !== network ||
				target.account !== proof.account ||
				target.reference !== proof.reference ||
				(target.provider_reference !== null &&
					target.provider_reference !== proof.providerReference) ||
				target.currency !== intent.currency ||
				target.asset_unit !== intent.currency ||
				target.amount !== intent.amount ||
				target.asset_amount !== BigInt(intent.amount)
			)
				throw new SettlementConflict();

			const linked =
				intent.latest_attempt?.id === target.id &&
				(!session ||
					(session.payment_intent_id === stripPrefix(intentId) &&
						session.currency === intent.currency));
			await processEvents(intent.id);
			if (target.receipt_id) {
				const saved =
					receipt ??
					(await store.findPaymentReceiptByProviderTransactionId(
						provider,
						network,
						proof.transactionId,
					));
				if (
					!saved ||
					stripPrefix(target.receipt_id) !== stripPrefix(saved.id) ||
					!saved.payment_intent_id ||
					stripPrefix(saved.payment_intent_id) !== stripPrefix(intent.id) ||
					saved.account !== proof.account ||
					saved.payment_reference !== proof.reference ||
					saved.amount !== intent.amount ||
					saved.currency !== intent.currency
				)
					throw new SettlementConflict();
				if (saved.status === "NEEDS_REVIEW") return { intent, receiptId: null };
				if (
					!linked ||
					(session &&
						session.status !== CheckoutSessionStatus.COMPLETE &&
						!(
							session.status === CheckoutSessionStatus.EXPIRED &&
							(await store.findRefundByIdempotencyKey(
								automaticRefundIdempotencyKey(intent.id),
							))
						)) ||
					intent.status !== PaymentIntentStatus.SUCCEEDED ||
					intent.amount_received !== intent.amount ||
					saved.status !== "SETTLED" ||
					(target.status !== "SUCCEEDED" && target.status !== "SUCCEEDED_LATE")
				)
					throw new SettlementConflict();
				return { intent, receiptId: null };
			}
			if (
				receipt ||
				target.status === "SUCCEEDED" ||
				target.status === "SUCCEEDED_LATE"
			)
				throw new SettlementConflict();
			const live = isLivePaymentAttempt(target);
			const expired =
				refundable &&
				session?.status === CheckoutSessionStatus.EXPIRED &&
				session.mode === CheckoutSessionMode.PAYMENT &&
				(live ||
					target.status === "FAILED" ||
					target.status === "SUPERSEDED") &&
				(intent.status === PaymentIntentStatus.PROCESSING ||
					intent.status === PaymentIntentStatus.CANCELED ||
					intent.status === PaymentIntentStatus.FAILED ||
					intent.status === PaymentIntentStatus.REQUIRES_CONFIRMATION);
			const payable =
				live &&
				intent.status === PaymentIntentStatus.PROCESSING &&
				(!session || session.status === CheckoutSessionStatus.OPEN);
			const review =
				!linked || intent.amount_received !== 0 || (!payable && !expired);
			await claimProof(context, binding, proof, intentId, sessionId);
			const phone =
				target.payer_type === "phone" ? target.payer_identifier : null;
			const created = await createConfiguredReceipt(context, binding, {
				network,
				asset_id: target.asset_id,
				asset_amount: target.asset_amount.toString(),
				provider_transaction_id: proof.transactionId,
				payment_reference: proof.reference,
				provider_transaction_time: proof.occurredAt
					.toISOString()
					.replace(/\D/g, "")
					.slice(0, 14),
				occurred_at: Math.floor(proof.occurredAt.getTime() / 1000),
				payment_intent_id: intent.id,
				amount: proof.money.amount,
				currency: proof.money.currency,
				payer_phone_number: phone ?? "",
				normalized_payer_phone_number: phone ?? undefined,
				payer_is_masked: false,
				status: review ? "NEEDS_REVIEW" : "SETTLED",
				raw: {},
			});
			if (!created) throw new SettlementConflict();
			const now = realClock.now();
			if (review) {
				const held = await store.updatePaymentAttemptStatusIfCurrent(
					target.id,
					[target.status],
					{
						status: target.status,
						receipt_id: created.id,
						provider_reference: proof.providerReference,
						checked_at: now,
						next_check_at: null,
						reconciliation_required_at:
							target.reconciliation_required_at ?? now,
					},
				);
				if (!held) throw new SettlementConflict();
				return { intent, receiptId: null };
			}
			await movePaymentAttempt(
				context,
				target,
				live ? { type: "SETTLE" } : { type: "SETTLE_LATE" },
				{
					provider_reference: proof.providerReference,
					asset_amount_received: target.asset_amount,
					receipt_id: created.id,
					checked_at: now,
					next_check_at: null,
					reconciliation_required_at: null,
					next_action: null,
					last_error: null,
				},
			);
			await store.addPaymentIntentAmountReceived(intent.id, intent.amount);
			const paid = await store.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[intent.status],
				{
					status: PaymentIntentStatus.SUCCEEDED,
					completed_at: now,
				},
			);
			if (!paid) throw new SettlementConflict();
			return { intent: paid, receiptId: created.id };
		},
		event: ({ intent, receiptId }) =>
			receiptId
				? {
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: intent },
						object_type: "payment_intent",
						object_id: intent.id,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							intent.id,
						),
					}
				: null,
		afterEvent: async ({ result }) => {
			const check = foldSettleChecks([
				{ source: "query", outcome: "confirmed" },
			]);
			assertConfirmedSettleCheck(check);
			const paymentIntent = { ...result.intent, provider };
			const transaction = await store.createTransaction({
				customer_id: paymentIntent.customer_id,
				payment_intent_id: paymentIntent.id,
				amount: proof.money.amount,
				currency: proof.money.currency,
				type: Transaction.PAYMENT,
				status: TransactionStatus.COMPLETED,
				provider,
				provider_reference: proof.transactionId,
				provider_metadata: { payment_receipt_id: result.receiptId },
			});
			const transactionEvent = await store.createEvent({
				type: EventsEnum.TRANSACTION_CREATED,
				data: { transaction },
				object_type: "transaction",
				object_id: transaction.id,
				api_version: apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.TRANSACTION_CREATED,
					transaction.id,
				),
			});
			const effects = await settleReceipt(context, {
				check,
				paymentIntent,
				captured: true,
				requestId,
				receiptId: result.receiptId,
				attemptId: attempt.id,
			});
			if (!sessionId) {
				if (paymentIntent.metadata?.kind === PAYMENT_METHOD_CONFIRMATION_KIND) {
					await completePaymentMethodConfirmation(
						{ context },
						paymentIntent.id,
					);
				}
				return { effects, transactionEvent };
			}
			await settleCheckoutForPaidIntent(
				context,
				store,
				adapter,
				result.intent,
				{
					apiVersion,
					requestId,
					provider,
					providerAccountId: proof.account,
					refundMode: refundable ? "provider" : "none",
				},
			);
			const completed = await store.findCheckoutSessionById(sessionId);
			if (completed?.status !== CheckoutSessionStatus.COMPLETE) {
				if (completed?.status !== CheckoutSessionStatus.EXPIRED)
					throw new SettlementConflict();
				if (!refundable) {
					const credited = await lateCheckoutCreditTotal(
						adapter,
						result.intent,
					);
					if (credited !== result.intent.amount) throw new SettlementConflict();
					return { effects, transactionEvent };
				}
				const refund = await store.findRefundByIdempotencyKey(
					automaticRefundIdempotencyKey(result.intent.id),
				);
				if (
					!refund ||
					refund.amount !== result.intent.amount ||
					refund.currency !== result.intent.currency ||
					stripPrefix(refund.payment_intent_id) !==
						stripPrefix(result.intent.id)
				)
					throw new SettlementConflict();
			}
			return { effects, transactionEvent };
		},
	});
	await runInvoicePaymentEffects(
		context,
		change.afterEvent?.effects ?? null,
		attempt.account,
	);
	if (change.afterEvent)
		await runPostCommitEffects(
			{ context },
			{
				event: change.afterEvent.transactionEvent,
				scope: "transaction.created",
			},
		);
	await runPostCommitEffects(
		{ context },
		{ event: change.event, scope: "payment_intent.succeeded" },
	);
}
