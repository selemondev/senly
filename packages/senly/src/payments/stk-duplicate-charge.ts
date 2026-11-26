import { ApiError } from "@senly/errors";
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
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	BALANCE_FUNDING_INTENT_KIND,
	type CreditBalanceInput,
	creditBalance,
	debitBalance,
	lockCustomer,
} from "@/core/customer-balance";
import { attemptProviderTransactionId } from "@/core/db/adapters/internal/responses/payment-intent-state";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	createAutomaticRefund,
	receiptRefundIdempotencyKey,
	runAutomaticRefundEffects,
} from "@/core/invoices/settle-invoice";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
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
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "./credit-payment-receipt";
import { ledgerNetwork } from "./ledger-network";
import { announceLinkedPaymentReceipt } from "./linked-payment-receipt";
import { providerAmountStep, quantizeToAmountStep } from "./money-scale";
import { phoneNumberOfPayer } from "./payer-identifier";
import { isClaimableReceipt } from "./payment-receipt-state";
import { createStkPaymentTransaction } from "./payment-transaction";
import { recordReceiptAllocation } from "./receipt-allocations";
import { stkReceiptNumber } from "./stk-receipt";

const LEGACY_DUPLICATE_CHARGE_KIND = "duplicate_charge";

const formatCompactUtcTimestamp = (at: Date): string =>
	`${at.getUTCFullYear()}${String(at.getUTCMonth() + 1).padStart(2, "0")}${String(at.getUTCDate()).padStart(2, "0")}${String(at.getUTCHours()).padStart(2, "0")}${String(at.getUTCMinutes()).padStart(2, "0")}${String(at.getUTCSeconds()).padStart(2, "0")}`;

export type StkDuplicateCharge = {
	duplicateOf: string;
	paymentIntent: PaymentIntentResponse;
	events: EventResponse[];
	refund: { refund: RefundResponse; event: EventResponse };
};

export type DuplicateSuccessBooking = {
	duplicateOf: string;
	paymentIntent: PaymentIntentResponse;
	events: EventResponse[];
	refund: { refund: RefundResponse; event: EventResponse } | null;
};

const duplicateChargeMetadataSchema = z
	.object({
		kind: z.union([
			z.literal(BALANCE_FUNDING_INTENT_KIND),
			z.literal(LEGACY_DUPLICATE_CHARGE_KIND),
		]),
		duplicate_of: z.string().min(1),
	})
	.nullable()
	.catch(null);

export const isDuplicateChargeIntent = (
	holder: Pick<PaymentIntentResponse, "metadata">,
): boolean => duplicateChargeMetadataSchema.parse(holder.metadata) !== null;

const isDuplicateChargeFor = (
	holder: Pick<PaymentIntentResponse, "metadata">,
	providerTransactionId: string | null,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const booking = duplicateChargeMetadataSchema.parse(holder.metadata);
	return (
		booking !== null &&
		providerTransactionId === charge.receiptNumber &&
		stripPrefix(booking.duplicate_of) === stripPrefix(charge.paymentIntentId)
	);
};

export const isBookedStkDuplicateCharge = async (
	internalAdapter: Pick<InternalAdapter, "findPaymentIntentById"> &
		Partial<Pick<InternalAdapter, "findLatestPaymentAttempts">>,
	holderId: string,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const holder = await internalAdapter.findPaymentIntentById(holderId);
	if (!holder) return false;
	const attempt = (
		await internalAdapter.findLatestPaymentAttempts?.([holder.id])
	)?.get(holder.id);
	return isDuplicateChargeFor(
		holder,
		attemptProviderTransactionId(attempt),
		charge,
	);
};

export const findBookedStkDuplicateCharge = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentIntentByProviderTransactionId"
	> &
		Partial<Pick<InternalAdapter, "findLatestPaymentAttempts">>,
	charge: { paymentIntentId: string; receiptNumber: string },
) => {
	const holder = await internalAdapter.findPaymentIntentByProviderTransactionId(
		charge.receiptNumber,
	);
	if (!holder) return null;
	const attempt = (
		await internalAdapter.findLatestPaymentAttempts?.([holder.id])
	)?.get(holder.id);
	const providerTransactionId =
		attemptProviderTransactionId(attempt) ?? charge.receiptNumber;
	return isDuplicateChargeFor(holder, providerTransactionId, charge)
		? holder
		: null;
};

export const bookDuplicateSuccess = async (
	stores: Partial<
		Pick<PaymentContext, "internalQueues" | "paymentRegistry">
	> & {
		adapter: DBAdapter;
		internalAdapter: InternalAdapter;
	},
	input: {
		paymentIntentId: string;
		receipt: PaymentReceiptRecord;
		autoRefund: boolean;
		checkoutRequestId?: string | null;
	},
	writer: { apiVersion: string; requestId: string },
): Promise<DuplicateSuccessBooking | null> =>
	runWithTransaction(
		stores.adapter,
		async () => {
			const { adapter, internalAdapter } = stores;
			const ops = getAdapterOperations(adapter);
			const rawReceiptId = stripPrefix(input.receipt.id);
			const [lockedReceipt] = await ops.findMany(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{ limit: 1, lock: "update" },
			);
			if (
				!lockedReceipt ||
				!isClaimableReceipt({
					payment_intent_id: lockedReceipt.payment_intent_id,
					matched_invoice_id: lockedReceipt.matched_invoice_id,
					raw_payload: lockedReceipt.raw_payload,
				})
			) {
				return null;
			}
			const paid = await internalAdapter.findPaymentIntentById(
				input.paymentIntentId,
			);
			if (paid?.status !== PaymentIntentStatus.SUCCEEDED) {
				return null;
			}
			if (lockedReceipt.currency !== paid.currency) {
				throw new ApiError(
					`Payment receipt ${addPrefix("payment_receipts", lockedReceipt.id)} currency ${lockedReceipt.currency} does not match payment intent ${paid.id} currency ${paid.currency}`,
					"CURRENCY_MISMATCH",
					409,
					{
						receipt_currency: lockedReceipt.currency,
						payment_intent_currency: paid.currency,
					},
				);
			}
			const paidState = await readIntentProviderState(internalAdapter, paid.id);
			const receiptNumber = lockedReceipt.provider_transaction_id;
			if (
				stkReceiptNumber({ provider_metadata: paidState.provider_metadata }) ===
					receiptNumber ||
				paidState.provider_transaction_id === receiptNumber ||
				(await internalAdapter.findPaymentIntentByProviderTransactionId(
					receiptNumber,
				)) ||
				(await internalAdapter.findTransactionByProviderReference(
					receiptNumber,
				))
			) {
				return null;
			}

			await lockCustomer(adapter, paid.customer_id);
			type DuplicateIntentMetadata = {
				kind: string;
				duplicate_of: string;
				payment_receipt_id?: string;
				checkout_request_id?: string;
			};
			const publicReceiptId = addPrefix("payment_receipts", lockedReceipt.id);
			const intentMetadata: DuplicateIntentMetadata = {
				kind: BALANCE_FUNDING_INTENT_KIND,
				duplicate_of: paid.id,
				payment_receipt_id: publicReceiptId,
			};
			if (input.checkoutRequestId) {
				intentMetadata.checkout_request_id = input.checkoutRequestId;
			}
			const created = await internalAdapter.createPaymentIntent(
				{
					amount: Number(lockedReceipt.amount),
					currency: paid.currency,
					phone_number:
						phoneNumberOfPayer(lockedReceipt) ??
						lockedReceipt.normalized_payer_phone_number ??
						paidState.phone_number,
					customer_id: paid.customer_id,
					provider: paidState.provider,
					description: `Duplicate payment ${receiptNumber} for payment intent ${paid.id}`,
					metadata: intentMetadata,
				},
				{ receivedPayment: true },
			);
			const settledAt = realClock.now();
			const transitioned =
				await internalAdapter.updatePaymentIntentStatusIfCurrent(
					created.id,
					BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: now(),
					},
				);
			if (!transitioned) {
				throw new Error(
					`Duplicate-success balance-funding intent ${created.id} left REQUIRES_CONFIRMATION before succeeding`,
				);
			}

			const attempt = await settleUnsolicitedAttempt(
				{ adapter, internalAdapter },
				transitioned,
				receiptNumber,
				publicReceiptId,
				{
					providerMetadata: {
						provider_receipt_number: receiptNumber,
						payment_receipt_id: publicReceiptId,
					},
				},
			);
			const paymentIntent =
				(await internalAdapter.findPaymentIntentById(created.id)) ??
				transitioned;

			const { transaction, event: transactionEvent } =
				await createStkPaymentTransaction(
					internalAdapter,
					paymentIntent,
					{
						checkoutRequestId: input.checkoutRequestId ?? receiptNumber,
						providerReference: receiptNumber,
					},
					writer,
				);

			const step = providerAmountStep(
				stores.paymentRegistry?.router(),
				paidState.provider,
				paymentIntent.currency,
			);
			const clearingAmount = quantizeToAmountStep(paymentIntent.amount, step);
			const receiptOccurredAt =
				lockedReceipt.occurred_at ?? lockedReceipt.provider_recorded_at;
			const credit = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: paid.customer_id,
					type: "PAYMENT_RECEIPT",
					amount: paymentIntent.amount,
					currency: paymentIntent.currency,
					paymentReceiptId: publicReceiptId,
					paymentIntentId: paymentIntent.id,
					transactionId: transaction.id,
					fundedByProvider: ledgerNetwork(paidState.provider),
					settlementStep: step,
					effectiveAt: receiptOccurredAt,
					postedAt: settledAt,
					description: `Duplicate payment ${receiptNumber} kept as customer balance`,
				},
				writer,
			);

			const linked = await internalAdapter.claimPaymentReceipt(
				lockedReceipt.id,
				paymentIntent.id,
				settledAt,
			);
			if (!linked) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} was claimed concurrently before duplicate-success booking completed`,
					"PAYMENT_RECEIPT_ALREADY_APPLIED",
					409,
				);
			}
			await recordReceiptAllocation(adapter, {
				receiptId: lockedReceipt.id,
				paymentIntentId: paymentIntent.id,
				attemptId: attempt?.id ?? null,
				amount: clearingAmount,
				currency: paymentIntent.currency,
				settledAt,
			});
			if (stores.internalQueues) {
				await announceLinkedPaymentReceipt(
					{ internalAdapter, internalQueues: stores.internalQueues },
					linked,
					writer,
				);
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

			let refund: { refund: RefundResponse; event: EventResponse } | null =
				null;
			let debitEvent: EventResponse | null = null;
			if (input.autoRefund) {
				refund = await createAutomaticRefund(internalAdapter, paymentIntent, {
					apiVersion: writer.apiVersion,
					requestId: writer.requestId,
					reason: RefundReason.DUPLICATE,
					fromBalance: true,
					description: `Automatic refund: payment ${receiptNumber} paid payment intent ${paid.id} a second time`,
					metadata: {
						duplicate_of: paid.id,
						provider_receipt_number: receiptNumber,
					},
					idempotencyKey: receiptRefundIdempotencyKey(receiptNumber),
				});
				const debit = await debitBalance(
					internalAdapter,
					adapter,
					{
						customerId: paid.customer_id,
						type: "REFUND",
						amount: paymentIntent.amount,
						currency: paymentIntent.currency,
						refundId: refund.refund.id,
						paymentIntentId: paymentIntent.id,
					},
					writer,
				);
				debitEvent = debit.event;
			}

			return {
				duplicateOf: paid.id,
				paymentIntent,
				events: [
					intentEvent,
					succeededEvent,
					transactionEvent,
					...(credit.event ? [credit.event] : []),
					...(debitEvent ? [debitEvent] : []),
				],
				refund,
			};
		},
		{ requireTransaction: true },
	);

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
		receiptVerified?: boolean;
	},
	writer: { apiVersion: string; requestId: string },
): Promise<StkDuplicateCharge | null> => {
	const { adapter, internalAdapter } = stores;
	const paid = await internalAdapter.findPaymentIntentById(
		charge.paymentIntentId,
	);
	if (paid?.status !== PaymentIntentStatus.SUCCEEDED) {
		return null;
	}
	const paidState = await readIntentProviderState(internalAdapter, paid.id);
	if (
		paidState.provider_transaction_id === charge.checkoutRequestId ||
		stkReceiptNumber({ provider_metadata: paidState.provider_metadata }) ===
			charge.receiptNumber ||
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

	await lockCustomer(adapter, paid.customer_id);
	const ops = getAdapterOperations(adapter);
	let claimableReceipt: PaymentReceiptRecord | null = null;
	if (charge.receipt) {
		const [lockedRow] = await ops.findMany(
			"payment_receipts",
			[{ field: "id", value: stripPrefix(charge.receipt.id) }],
			{ limit: 1, lock: "update" },
		);
		if (
			lockedRow &&
			isClaimableReceipt({
				payment_intent_id: lockedRow.payment_intent_id,
				matched_invoice_id: lockedRow.matched_invoice_id,
				raw_payload: lockedRow.raw_payload,
			})
		) {
			if (lockedRow.currency !== paid.currency) {
				throw new ApiError(
					`Payment receipt ${addPrefix("payment_receipts", lockedRow.id)} currency ${lockedRow.currency} does not match payment intent ${paid.id} currency ${paid.currency}`,
					"CURRENCY_MISMATCH",
					409,
					{
						receipt_currency: lockedRow.currency,
						payment_intent_currency: paid.currency,
					},
				);
			}
			claimableReceipt = charge.receipt;
		}
	}
	type StkDuplicateIntentMetadata = {
		kind: string;
		duplicate_of: string;
		checkout_request_id: string;
		payment_receipt_id?: string;
	};
	type StkDuplicateProviderMetadata = {
		provider_receipt_number: string;
		payment_receipt_id?: string;
	};
	const publicReceiptId = claimableReceipt
		? addPrefix("payment_receipts", claimableReceipt.id)
		: undefined;
	const duplicateMetadata: StkDuplicateIntentMetadata = {
		kind: BALANCE_FUNDING_INTENT_KIND,
		duplicate_of: paid.id,
		checkout_request_id: charge.checkoutRequestId,
	};
	const providerMetadata: StkDuplicateProviderMetadata = {
		provider_receipt_number: charge.receiptNumber,
	};
	if (publicReceiptId) {
		duplicateMetadata.payment_receipt_id = publicReceiptId;
		providerMetadata.payment_receipt_id = publicReceiptId;
	}
	const created = await internalAdapter.createPaymentIntent(
		{
			amount: charge.amount,
			currency: paid.currency,
			phone_number: phoneNumberOfPayer(prompt) ?? paidState.phone_number,
			customer_id: paid.customer_id,
			provider: "DARAJA",
			description: `Duplicate M-PESA payment ${charge.receiptNumber} for payment intent ${paid.id}`,
			metadata: duplicateMetadata,
		},
		{ receivedPayment: true },
	);
	const settledAt = realClock.now();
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
	const duplicateProvider = "DARAJA";
	const step = providerAmountStep(
		stores.paymentRegistry?.router(),
		duplicateProvider,
		transitioned.currency,
	);
	const clearingAmount = quantizeToAmountStep(transitioned.amount, step);
	const network = ledgerNetwork(duplicateProvider);
	const recordedReceipt =
		claimableReceipt || charge.receiptVerified === false
			? null
			: await internalAdapter.recordPushPromptReceipt({
					provider: duplicateProvider,
					provider_transaction_id: charge.receiptNumber,
					payment_reference: charge.receiptNumber,
					amount: clearingAmount,
					currency: transitioned.currency,
					provider_transaction_time: formatCompactUtcTimestamp(settledAt),
					provider_recorded_at: Math.floor(settledAt.getTime() / 1000),
					receiver_account_id: prompt.account ?? "",
					payer_phone_number:
						phoneNumberOfPayer(prompt) ?? paidState.phone_number,
					normalized_payer_phone_number:
						phoneNumberOfPayer(prompt) ?? paidState.phone_number,
					payer_is_masked: false,
					payment_intent_id: transitioned.id,
					raw_payload: {
						checkout_request_id: charge.checkoutRequestId,
						provider_receipt_number: charge.receiptNumber,
					},
					network: prompt.network,
					asset_id: transitioned.currency,
					asset_amount: String(clearingAmount),
					settled_at: settledAt,
				});
	const resolvedPublicReceiptId =
		publicReceiptId ??
		(recordedReceipt
			? addPrefix("payment_receipts", recordedReceipt.id)
			: undefined);
	const attempt = await settleUnsolicitedAttempt(
		{ adapter, internalAdapter },
		transitioned,
		charge.receiptNumber,
		resolvedPublicReceiptId,
		{ providerMetadata },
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
		charge.receipt?.occurred_at ??
		charge.receipt?.provider_recorded_at ??
		recordedReceipt?.occurred_at ??
		null;
	const creditInput: CreditBalanceInput = {
		customerId: paid.customer_id,
		type: "PAYMENT_RECEIPT",
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		paymentIntentId: paymentIntent.id,
		transactionId: transaction.id,
		fundedByProvider: network,
		settlementStep: step,
		effectiveAt: receiptTime !== null ? new Date(receiptTime * 1000) : null,
		postedAt: settledAt,
		description: `Duplicate M-PESA payment ${charge.receiptNumber} kept as customer balance`,
	};
	if (resolvedPublicReceiptId) {
		creditInput.paymentReceiptId = resolvedPublicReceiptId;
	} else {
		creditInput.idempotencyKey = `duplicate_charge:${stripPrefix(paymentIntent.id)}`;
	}
	const credit = await creditBalance(
		internalAdapter,
		adapter,
		creditInput,
		writer,
	);

	if (claimableReceipt) {
		const linked = await internalAdapter.claimPaymentReceipt(
			claimableReceipt.id,
			paymentIntent.id,
			settledAt,
		);
		if (!linked) {
			throw new ApiError(
				`Payment receipt ${addPrefix("payment_receipts", claimableReceipt.id)} was claimed concurrently before duplicate-charge booking completed`,
				"PAYMENT_RECEIPT_ALREADY_APPLIED",
				409,
			);
		}
		await recordReceiptAllocation(adapter, {
			receiptId: claimableReceipt.id,
			paymentIntentId: paymentIntent.id,
			attemptId: attempt?.id ?? null,
			amount: clearingAmount,
			currency: paymentIntent.currency,
			settledAt,
		});
		await announceLinkedPaymentReceipt(stores, linked, writer);
	} else if (recordedReceipt) {
		await recordReceiptAllocation(adapter, {
			receiptId: recordedReceipt.id,
			paymentIntentId: paymentIntent.id,
			attemptId: attempt?.id ?? null,
			amount: clearingAmount,
			currency: paymentIntent.currency,
			settledAt,
		});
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
		fromBalance: true,
		description: `Automatic refund: M-PESA payment ${charge.receiptNumber} paid payment intent ${paid.id} a second time`,
		metadata: {
			duplicate_of: paid.id,
			provider_receipt_number: charge.receiptNumber,
		},
		idempotencyKey: receiptRefundIdempotencyKey(charge.receiptNumber),
	});
	const debit = await debitBalance(
		internalAdapter,
		adapter,
		{
			customerId: paid.customer_id,
			type: "REFUND",
			amount: paymentIntent.amount,
			currency: paymentIntent.currency,
			refundId: refund.refund.id,
			paymentIntentId: paymentIntent.id,
		},
		writer,
	);

	return {
		duplicateOf: paid.id,
		paymentIntent,
		events: [
			intentEvent,
			succeededEvent,
			transactionEvent,
			...(credit.event ? [credit.event] : []),
			...(debit.event ? [debit.event] : []),
		],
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
