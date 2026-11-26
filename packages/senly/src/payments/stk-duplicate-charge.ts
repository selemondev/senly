import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
	RefundReason,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { now } from "@/core/context/clock";
import { stripPrefix } from "@/core/db/utils";
import {
	createAutomaticRefund,
	receiptRefundIdempotencyKey,
	runAutomaticRefundEffects,
} from "@/core/invoices/settle-invoice";
import type {
	EventResponse,
	PaymentIntentResponse,
	RefundResponse,
} from "@/core/schemas";
import type {
	InternalAdapter,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";

import {
	settleUnsolicitedAttempt,
	stkAttemptReference,
} from "./attempts/attempt-rounds";
import { movePaymentAttempt } from "./attempts/status";
import { postRefundableCapture } from "./capture";
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "./credit-payment-receipt";
import { announceLinkedPaymentReceipt } from "./linked-payment-receipt";
import { isClaimableReceipt } from "./payment-receipt-state";
import { createStkPaymentTransaction } from "./payment-transaction";
import { stkReceiptNumber } from "./stk-receipt";

const STK_DUPLICATE_CHARGE_KIND = "duplicate_charge";

export type StkDuplicateCharge = {
	duplicateOf: string;
	paymentIntent: PaymentIntentResponse;
	events: EventResponse[];
	refund: { refund: RefundResponse; event: EventResponse };
};

const duplicateChargeMetadataSchema = z
	.object({
		kind: z.literal(STK_DUPLICATE_CHARGE_KIND),
		duplicate_of: z.string().min(1),
	})
	.nullable()
	.catch(null);

const isDuplicateChargeFor = (
	holder: Pick<PaymentIntentResponse, "metadata" | "provider_transaction_id">,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const booking = duplicateChargeMetadataSchema.parse(holder.metadata);
	return (
		booking !== null &&
		holder.provider_transaction_id === charge.receiptNumber &&
		stripPrefix(booking.duplicate_of) === stripPrefix(charge.paymentIntentId)
	);
};

export const isBookedStkDuplicateCharge = async (
	internalAdapter: Pick<InternalAdapter, "findPaymentIntentById">,
	holderId: string,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const holder = await internalAdapter.findPaymentIntentById(holderId);
	return holder ? isDuplicateChargeFor(holder, charge) : false;
};

export const findBookedStkDuplicateCharge = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentIntentByProviderTransactionId"
	>,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const holder = await internalAdapter.findPaymentIntentByProviderTransactionId(
		charge.receiptNumber,
	);
	return holder && isDuplicateChargeFor(holder, charge) ? holder : null;
};

export const bookStkDuplicateCharge = async (
	stores: Pick<PaymentContext, "internalQueues"> &
		Partial<Pick<PaymentContext, "paymentRegistry">> & {
			adapter: DBAdapter;
			internalAdapter: InternalAdapter;
		},
	charge: {
		paymentIntentId: string;
		checkoutRequestId: string;
		receiptNumber: string;
		amount: number;
		receipt: PaymentReceiptRecord | null;
	},
	writer: { apiVersion: string; requestId: string },
): Promise<StkDuplicateCharge | null> => {
	const { adapter, internalAdapter } = stores;
	const paid = await internalAdapter.findPaymentIntentById(
		charge.paymentIntentId,
	);
	if (
		paid?.status !== PaymentIntentStatus.SUCCEEDED ||
		paid.provider_transaction_id === charge.checkoutRequestId ||
		stkReceiptNumber(paid) === charge.receiptNumber ||
		charge.receipt?.payment_intent_id ||
		charge.receipt?.matched_invoice_id
	) {
		return null;
	}
	const prompt = (
		await internalAdapter.lockPaymentAttemptsForIntent(paid.id)
	).find(
		(attempt) =>
			attempt.flow === "PUSH_PROMPT" &&
			stkAttemptReference(attempt) === charge.checkoutRequestId,
	);
	if (!prompt || prompt.status === "SUCCEEDED_LATE") {
		return null;
	}
	if (
		(await internalAdapter.findPaymentIntentByProviderTransactionId(
			charge.receiptNumber,
		)) ||
		(await internalAdapter.findTransactionByProviderReference(
			charge.receiptNumber,
		))
	) {
		return null;
	}

	const created = await internalAdapter.createPaymentIntent(
		{
			amount: charge.amount,
			currency: paid.currency,
			phone_number: prompt.payer_identifier ?? paid.phone_number,
			customer_id: paid.customer_id,
			provider: "DARAJA",
			description: `Duplicate M-PESA payment ${charge.receiptNumber} for payment intent ${paid.id}`,
			metadata: {
				kind: STK_DUPLICATE_CHARGE_KIND,
				duplicate_of: paid.id,
				checkout_request_id: charge.checkoutRequestId,
			},
		},
		{ receivedPayment: true },
	);
	const transitioned = await internalAdapter.updatePaymentIntentStatusIfCurrent(
		created.id,
		BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
		{
			status: PaymentIntentStatus.SUCCEEDED,
			completed_at: now(),
		},
	);
	if (!transitioned) {
		throw new Error(
			`Duplicate-charge payment intent ${created.id} left REQUIRES_CONFIRMATION before it succeeded`,
		);
	}
	await settleUnsolicitedAttempt(
		{ adapter, internalAdapter },
		transitioned,
		charge.receiptNumber,
		undefined,
		{ providerMetadata: { provider_receipt_number: charge.receiptNumber } },
	);
	const paymentIntent =
		(await internalAdapter.findPaymentIntentById(created.id)) ?? transitioned;

	const { transaction, event: transactionEvent } =
		await createStkPaymentTransaction(
			internalAdapter,
			paymentIntent,
			{
				checkoutRequestId: charge.checkoutRequestId,
				providerReference: charge.receiptNumber,
			},
			writer,
		);
	const receiptTime =
		charge.receipt?.occurred_at ?? charge.receipt?.provider_recorded_at ?? null;
	await postRefundableCapture(adapter, {
		paymentIntentId: paymentIntent.id,
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		provider: paymentIntent.provider,
		transactionId: transaction.id,
		effectiveAt: receiptTime !== null ? new Date(receiptTime * 1000) : null,
		paymentRegistry: stores.paymentRegistry,
	});

	if (charge.receipt && isClaimableReceipt(charge.receipt)) {
		const linked = await internalAdapter.claimPaymentReceipt(
			charge.receipt.id,
			paymentIntent.id,
		);
		if (linked) await announceLinkedPaymentReceipt(stores, linked, writer);
	}

	if (prompt.status === "FAILED" || prompt.status === "SUPERSEDED") {
		await movePaymentAttempt({ adapter, internalAdapter }, prompt, {
			type: "SETTLE_LATE",
		});
	}

	const intentEvent = await internalAdapter.createEvent({
		type: EventsEnum.PAYMENT_INTENT_CREATED,
		data: { payment_intent: paymentIntent },
		object_type: "payment_intent",
		object_id: paymentIntent.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.PAYMENT_INTENT_CREATED,
			paymentIntent.id,
		),
	});
	const succeededEvent = await internalAdapter.createEvent({
		type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
		data: { payment_intent: paymentIntent },
		object_type: "payment_intent",
		object_id: paymentIntent.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.PAYMENT_INTENT_SUCCEEDED,
			paymentIntent.id,
		),
	});
	await internalAdapter.createAuditLog({
		action: AuditAction.CREATE,
		actor_type: AuditActor.SYSTEM,
		object_type: "payment_intent",
		object_id: paymentIntent.id,
		changes: { after: paymentIntent },
		api_version: writer.apiVersion,
		metadata: { request_id: writer.requestId, duplicate_of: paid.id },
	});

	const refund = await createAutomaticRefund(internalAdapter, paymentIntent, {
		apiVersion: writer.apiVersion,
		requestId: writer.requestId,
		reason: RefundReason.DUPLICATE,
		description: `Automatic refund: M-PESA payment ${charge.receiptNumber} paid payment intent ${paid.id} a second time`,
		metadata: {
			duplicate_of: paid.id,
			provider_receipt_number: charge.receiptNumber,
		},
		idempotencyKey: receiptRefundIdempotencyKey(charge.receiptNumber),
	});

	return {
		duplicateOf: paid.id,
		paymentIntent,
		events: [intentEvent, succeededEvent, transactionEvent],
		refund,
	};
};

export const runStkDuplicateChargeEffects = async (
	context: PaymentContext,
	charge: StkDuplicateCharge,
	providerAccountId: string,
) => {
	for (const event of charge.events) {
		await runPostCommitEffects({ context }, { event, scope: event.type });
	}
	await runAutomaticRefundEffects(context, charge.refund, providerAccountId, {
		duplicate_of: charge.duplicateOf,
	});
};
