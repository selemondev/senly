import { ApiError } from "@senly/errors";
import { transactionLifecycle } from "@senly/machines/transaction/transaction.transition.machine";
import {
	EventsEnum,
	LedgerAccount,
	LedgerDirection,
	PaymentIntentStatus,
	RefundReason,
	RefundStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { findLateCheckoutCredits } from "@/core/checkout/late-payment-credit";
import { runWithTransaction } from "@/core/context";
import { now, nowUnix } from "@/core/context/clock";
import { creditableOnPayment } from "@/core/credit-notes/credit-notes";
import {
	debitBalance,
	isBalanceFundingIntent,
	lockCustomer,
	lockInvoiceForBalance,
	readCustomerBalance,
	voidInvoicePaidReturnedToBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { refundTaxPortion } from "@/core/ledger";
import {
	providerOfIntent,
	requireIntentProvider,
} from "@/core/payments/attempts/intent-provider-state";
import { postSettledRefund } from "@/core/payments/refund-ledger";
import { sumRefundAmountHeld } from "@/core/payments/refund-reversal-claim";
import type {
	EventResponse,
	PaymentIntentResponse,
	RefundResponse,
	TransactionResponse,
} from "@/core/schemas";
import { computeRefundableAmount } from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { JsonValue } from "@/core/utils/metadata";

const providerMetadataObjectSchema = z.looseObject({});

const readProviderMetadataObject = (metadata: unknown) => {
	const parsed = providerMetadataObjectSchema.safeParse(metadata);
	return parsed.success ? parsed.data : {};
};

export type ExternalReversalTransactionMetadata = Record<
	string,
	JsonValue | undefined
>;

export const LATE_CREDIT_SPENT_REVIEW_REASON = "late_credit_already_spent";
export const BALANCE_SPENT_REVIEW_REASON = "balance_already_spent";

type LateCreditTakeBack = {
	credited: number;
	creditedTax: number;
	reclaimed: number;
};

const planLateCreditTakeBack = async (
	adapter: DBAdapter,
	intent: PaymentIntentResponse,
): Promise<LateCreditTakeBack | null> => {
	const credits = await findLateCheckoutCredits(adapter, intent);
	const credited = credits.reduce(
		(sum, credit) => sum + Number(credit.amount),
		0,
	);
	if (credited <= 0) return null;
	const ops = getAdapterOperations(adapter);
	const creditedTax =
		(
			await ops.sumBy("ledger_entries", "account", "amount", [
				{ field: "source_type", value: "customer_balance_transaction" },
				{
					field: "source_id",
					value: credits.map((credit) => credit.id),
					operator: "in",
				},
				{ field: "direction", value: LedgerDirection.DEBIT },
			])
		).find((group) => group.key === LedgerAccount.VAT_PAYABLE)?.sum ?? 0;
	const reclaimed = Math.min(
		credited,
		await readCustomerBalance(
			ops,
			stripPrefix(intent.customer_id),
			intent.currency,
		),
	);
	return { credited, creditedTax, reclaimed };
};

const takeBackLateCredit = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	intent: PaymentIntentResponse,
	refund: RefundResponse,
	takeBack: LateCreditTakeBack,
	writer: { apiVersion: string; requestId?: string | null },
): Promise<EventResponse[]> => {
	const events: EventResponse[] = [];
	if (takeBack.reclaimed > 0) {
		const debit = await debitBalance(
			internalAdapter,
			adapter,
			{
				customerId: intent.customer_id,
				type: "ADJUSTMENT",
				amount: takeBack.reclaimed,
				currency: intent.currency,
				tax: refundTaxPortion({
					refundAmount: takeBack.reclaimed,
					capturedGross: takeBack.credited,
					capturedTax: takeBack.creditedTax,
					previouslyRefundedGross: 0,
					previouslyRefundedTax: 0,
				}),
				paymentIntentId: intent.id,
				idempotencyKey: `transfer_missing:${refund.id}`,
				description: `Taken back: the late-payment credit for payment intent ${intent.id}, whose settled transfer is missing from the chain`,
			},
			writer,
		);
		if (debit.event) events.push(debit.event);
	}
	if (takeBack.reclaimed < takeBack.credited) {
		events.push(
			await internalAdapter.createEvent({
				type: EventsEnum.REFUND_REVIEW_REQUIRED,
				data: {
					refund,
					review: {
						reason: LATE_CREDIT_SPENT_REVIEW_REASON,
						refund_amount: takeBack.credited,
						refundable_amount: takeBack.reclaimed,
					},
				},
				object_type: "refund",
				object_id: refund.id,
				api_version: writer.apiVersion,
				request_id: writer.requestId ?? undefined,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_REVIEW_REQUIRED,
					refund.id,
				),
			}),
		);
	}
	return events;
};

export type ExternalReversalInput = {
	paymentIntentId: string;
	providerReference: string;
	amount?: number;
	reversedAt?: Date;
	reason?: "TRANSFER_MISSING";
	transactionMetadata?: ExternalReversalTransactionMetadata;
};

export type ExternalReversal = {
	refund: RefundResponse;
	reversedTransaction: TransactionResponse | null;
	events: EventResponse[];
	created: boolean;
};

export const REVERSIBLE_TRANSACTION_STATUSES = transactionLifecycle.sources({
	type: "REVERSE",
});

export const recordExternalReversal = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: ExternalReversalInput,
	writer: {
		apiVersion: string;
		requestId?: string | null;
		paymentRegistry?: PaymentContext["paymentRegistry"];
	},
): Promise<ExternalReversal> =>
	runWithTransaction(
		adapter,
		async (): Promise<ExternalReversal> => {
			const target = await internalAdapter.findPaymentIntentById(
				input.paymentIntentId,
			);
			let customer = null;
			if (target?.invoice_id) {
				const lockedInvoice = await lockInvoiceForBalance(
					internalAdapter,
					adapter,
					stripPrefix(target.invoice_id),
				);
				if (isBalanceFundingIntent(target)) {
					customer = lockedInvoice.customer;
				}
			} else if (target && isBalanceFundingIntent(target)) {
				customer = await lockCustomer(adapter, target.customer_id);
			} else if (target && input.reason === "TRANSFER_MISSING") {
				await lockCustomer(adapter, target.customer_id);
			}
			await internalAdapter.lockPaymentIntent(input.paymentIntentId);

			const intent = await internalAdapter.findPaymentIntentById(
				input.paymentIntentId,
			);
			if (!intent) {
				throw new ApiError(
					`Payment intent ${input.paymentIntentId} not found`,
					"PAYMENT_INTENT_NOT_FOUND",
					404,
				);
			}
			const recordedProvider = await providerOfIntent(
				internalAdapter,
				intent.id,
			);
			const existing = recordedProvider
				? await internalAdapter.findRefundByProviderReference({
						provider: recordedProvider,
						reference: input.providerReference,
					})
				: null;
			if (existing) {
				if (
					input.reason === undefined &&
					existing.reason === RefundReason.EXTERNAL_REVERSAL &&
					stripPrefix(existing.payment_intent_id) ===
						stripPrefix(input.paymentIntentId) &&
					(input.amount === undefined || input.amount === existing.amount)
				) {
					return {
						refund: existing,
						reversedTransaction: null,
						events: [],
						created: false,
					};
				}
				throw new ApiError(
					`provider_reference ${input.providerReference} already belongs to refund ${existing.id} of payment intent ${existing.payment_intent_id}`,
					"REFUND_PROVIDER_REFERENCE_IN_USE",
					409,
					{ refund_id: existing.id },
				);
			}

			if (intent.status !== PaymentIntentStatus.SUCCEEDED) {
				throw new ApiError(
					`Payment intent ${intent.id} is not SUCCEEDED and cannot be reversed`,
					"REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
					400,
				);
			}
			const intentProvider = requireIntentProvider(recordedProvider);
			if (input.reversedAt) {
				const reversedAt = Math.floor(input.reversedAt.getTime() / 1000);
				const paidAt = intent.completed_at ?? intent.created_at;
				if (reversedAt > nowUnix() || reversedAt < paidAt) {
					throw new ApiError(
						`reversed_at must be between the payment time ${paidAt} and now`,
						"VALIDATION_ERROR",
						400,
						{ param: "reversed_at", location: "body" },
					);
				}
			}

			let refundable =
				input.reason === undefined
					? await creditableOnPayment(internalAdapter, adapter, intent)
					: computeRefundableAmount(
							intent.amount,
							await sumRefundAmountHeld(internalAdapter, intent.id),
						);
			if (
				input.reason === undefined &&
				refundable > 0 &&
				intent.invoice_id &&
				(await voidInvoicePaidReturnedToBalance(
					adapter,
					intent.invoice_id,
					intent.id,
				))
			) {
				refundable = 0;
			}
			if (refundable <= 0) {
				const reversal = (
					await internalAdapter.findRefundsByPaymentIntent(intent.id)
				).find(
					(refund) =>
						(refund.reason === RefundReason.EXTERNAL_REVERSAL ||
							refund.reason === RefundReason.TRANSFER_MISSING) &&
						refund.status === RefundStatus.SUCCEEDED,
				);
				if (reversal) {
					throw new ApiError(
						`Payment intent ${intent.id} has nothing left to reverse; refund ${reversal.id} is an external reversal recorded on it`,
						"PAYMENT_INTENT_ALREADY_REVERSED",
						409,
						{ refund_id: reversal.id },
					);
				}
			}
			const amount = input.amount ?? refundable;
			if (amount <= 0 || amount > refundable) {
				throw new ApiError(
					`Reversal amount ${amount} exceeds the refundable balance ${refundable} for payment intent ${intent.id}`,
					"REFUND_AMOUNT_EXCEEDS_PAYMENT",
					409,
					{ refundable_amount: refundable },
				);
			}

			const reversedBefore =
				await internalAdapter.sumRefundAmountByPaymentIntent(intent.id, [
					RefundStatus.SUCCEEDED,
				]);

			const fromBalance =
				customer === null
					? 0
					: Math.min(
							await readCustomerBalance(
								getAdapterOperations(adapter),
								customer.id,
								intent.currency,
							),
							amount,
						);

			const takeBack =
				input.reason === "TRANSFER_MISSING"
					? await planLateCreditTakeBack(adapter, intent)
					: null;
			const creditSpent =
				takeBack !== null && takeBack.reclaimed < takeBack.credited;
			const balanceSpent = customer !== null && fromBalance < amount;
			const reviewReason = creditSpent
				? LATE_CREDIT_SPENT_REVIEW_REASON
				: balanceSpent
					? BALANCE_SPENT_REVIEW_REASON
					: null;
			const refund = await internalAdapter.createRefund({
				payment_intent_id: intent.id,
				customer_id: intent.customer_id,
				amount,
				currency: intent.currency,
				provider: intentProvider,
				from_balance: fromBalance > 0,
				description:
					input.reason === undefined
						? "Payment reversed outside Senly"
						: "Settled transfer found missing from the chain",
				external_reversal: {
					provider_reference: input.providerReference,
					reversed_at: input.reversedAt ?? now(),
					reason: input.reason,
				},
				review_reason: reviewReason,
				review_required_at: reviewReason !== null ? now() : null,
			});

			const payment = (
				await internalAdapter.findTransactionsByPaymentIntent(intent.id)
			).find(
				(transaction) =>
					transaction.type === Transaction.PAYMENT &&
					REVERSIBLE_TRANSACTION_STATUSES.some(
						(status) => status === transaction.status,
					),
			);
			const reversedTransaction =
				payment && reversedBefore + amount >= intent.amount
					? await internalAdapter.updateTransactionStatusIfCurrent(
							payment.id,
							REVERSIBLE_TRANSACTION_STATUSES,
							{
								status: TransactionStatus.REVERSED,
								provider_metadata: {
									...readProviderMetadataObject(payment.provider_metadata),
									...input.transactionMetadata,
									external_reversal: {
										refund_id: refund.id,
										provider_reference: input.providerReference,
									},
								},
							},
						)
					: null;

			const debit =
				fromBalance > 0
					? await debitBalance(
							internalAdapter,
							adapter,
							{
								customerId: intent.customer_id,
								type: "REFUND",
								amount: fromBalance,
								currency: refund.currency,
								refundId: refund.id,
								paymentIntentId: intent.id,
							},
							writer,
						)
					: null;

			const takenBackEvents =
				takeBack === null
					? []
					: await takeBackLateCredit(
							internalAdapter,
							adapter,
							intent,
							refund,
							takeBack,
							writer,
						);
			await postSettledRefund(
				adapter,
				internalAdapter,
				refund,
				fromBalance,
				writer.paymentRegistry,
			);

			const requestId = writer.requestId ?? undefined;
			const createdEvent = await internalAdapter.createEvent({
				type: EventsEnum.REFUND_CREATED,
				data: { refund },
				object_type: "refund",
				object_id: refund.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_CREATED,
					refund.id,
				),
			});
			const succeededEvent = await internalAdapter.createEvent({
				type: EventsEnum.REFUND_SUCCEEDED,
				data: { refund },
				object_type: "refund",
				object_id: refund.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_SUCCEEDED,
					refund.id,
				),
			});
			const reversedEvent = reversedTransaction
				? await internalAdapter.createEvent({
						type: EventsEnum.TRANSACTION_REVERSED,
						data: { transaction: reversedTransaction },
						object_type: "transaction",
						object_id: reversedTransaction.id,
						api_version: writer.apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.TRANSACTION_REVERSED,
							reversedTransaction.id,
						),
					})
				: null;

			const balanceSpentEvent =
				!creditSpent && balanceSpent
					? await internalAdapter.createEvent({
							type: EventsEnum.REFUND_REVIEW_REQUIRED,
							data: {
								refund,
								review: {
									reason: BALANCE_SPENT_REVIEW_REASON,
									refund_amount: amount,
									refundable_amount: fromBalance,
								},
							},
							object_type: "refund",
							object_id: refund.id,
							api_version: writer.apiVersion,
							request_id: requestId,
							idempotency_key: generateEventIdempotencyKey(
								EventsEnum.REFUND_REVIEW_REQUIRED,
								refund.id,
							),
						})
					: null;

			return {
				refund,
				reversedTransaction,
				events: [
					createdEvent,
					succeededEvent,
					...(debit?.event ? [debit.event] : []),
					...(reversedEvent ? [reversedEvent] : []),
					...takenBackEvents,
					...(balanceSpentEvent ? [balanceSpentEvent] : []),
				],
				created: true,
			};
		},
		{ requireTransaction: true },
	);
