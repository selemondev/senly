import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
	RefundReason,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	BALANCE_FUNDING_INTENT_KIND,
	creditBalance,
	debitBalance,
	lockCustomer,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import {
	createAutomaticRefund,
	receiptRefundIdempotencyKey,
	runAutomaticRefundEffects,
} from "@/core/invoices/settle-invoice";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import type { ProviderRegistry } from "@/core/payments/provider-registry";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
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

import { settleUnsolicitedAttempt } from "./attempts/attempt-rounds";
import { movePaymentAttempt } from "./attempts/status";
import { BALANCE_FUNDING_SUCCEEDABLE_STATUSES } from "./credit-payment-receipt";
import { ledgerNetwork } from "./ledger-network";
import { announceLinkedPaymentReceipt } from "./linked-payment-receipt";
import { providerAmountStep, quantizeToAmountStep } from "./money-scale";
import { phoneNumberOfPayer } from "./payer-identifier";
import { isClaimableReceipt } from "./payment-receipt-state";
import { recordReceiptAllocation } from "./receipt-allocations";

export type DuplicateSuccessBooking = {
	duplicateOf: string;
	paymentIntent: PaymentIntentResponse;
	events: EventResponse[];
	refund: { refund: RefundResponse; event: EventResponse } | null;
};

export const shouldAutoRefundDuplicate = (
	paymentRegistry: ProviderRegistry | undefined,
	provider: string,
	testClockId: string | null = null,
): boolean => {
	if (!paymentRegistry) return true;
	if (!paymentRegistry.has(provider, testClockId)) return false;
	return (
		paymentRegistry.adapter(provider, testClockId).describe().refunds ===
		"provider"
	);
};

const catalogProviderOrUndefined = (provider: string): string | undefined =>
	PROVIDER_CATALOG.some((entry) => entry.adapterId === provider)
		? provider
		: undefined;

const receiptMetadataSchema = z
	.looseObject({
		provider_receipt_number: z.string().min(1).optional().catch(undefined),
	})
	.catch({});

const receiptNumberFromMetadata = (metadata: unknown): string | null =>
	receiptMetadataSchema.parse(metadata).provider_receipt_number ?? null;

const createDuplicatePaymentTransaction = async (
	internalAdapter: InternalAdapter,
	paymentIntent: Pick<
		PaymentIntentResponse,
		"id" | "amount" | "currency" | "customer_id"
	>,
	input: {
		provider: string;
		providerReference: string;
		checkoutRequestId: string;
		duplicateOf: string;
	},
	writer: { apiVersion: string; requestId?: string | null },
) => {
	const transaction = await internalAdapter.createTransaction({
		customer_id: paymentIntent.customer_id,
		payment_intent_id: paymentIntent.id,
		amount: paymentIntent.amount,
		currency: paymentIntent.currency,
		type: Transaction.PAYMENT,
		status: TransactionStatus.COMPLETED,
		provider: input.provider,
		provider_reference: input.providerReference,
		provider_metadata: { checkout_request_id: input.checkoutRequestId },
		description: `Duplicate payment ${input.providerReference} for payment intent ${input.duplicateOf}`,
	});
	const event = await internalAdapter.createEvent({
		type: EventsEnum.TRANSACTION_CREATED,
		data: { transaction },
		object_type: "transaction",
		object_id: transaction.id,
		api_version: writer.apiVersion,
		request_id: writer.requestId ?? undefined,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.TRANSACTION_CREATED,
			`${input.provider}:${input.providerReference}`,
		),
	});
	return { transaction, event };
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
		attemptId?: string | null;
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
				receiptNumberFromMetadata(paidState.provider_metadata) ===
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
			const receiptProvider = lockedReceipt.provider || paidState.provider;
			const created = await internalAdapter.createPaymentIntent(
				{
					amount: Number(lockedReceipt.amount),
					currency: paid.currency,
					phone_number:
						phoneNumberOfPayer(lockedReceipt) ??
						lockedReceipt.normalized_payer_phone_number ??
						paidState.phone_number,
					customer_id: paid.customer_id,
					provider: catalogProviderOrUndefined(receiptProvider),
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

			const registeredAsset =
				lockedReceipt.network &&
				stores.paymentRegistry?.has(receiptProvider, paid.test_clock_id ?? null)
					? stores.paymentRegistry
							.adapter(receiptProvider, paid.test_clock_id ?? null)
							.describe()
							.networks.find((item) => item.id === lockedReceipt.network)
							?.assets.find((item) => item.id === lockedReceipt.asset_id)
					: undefined;
			const parsedAssetAmount =
				lockedReceipt.asset_amount !== undefined &&
				lockedReceipt.asset_amount !== null &&
				/^\d+$/.test(String(lockedReceipt.asset_amount))
					? BigInt(lockedReceipt.asset_amount)
					: undefined;
			const attempt = await settleUnsolicitedAttempt(
				{ adapter, internalAdapter },
				transitioned,
				receiptNumber,
				publicReceiptId,
				{
					provider: receiptProvider,
					network: lockedReceipt.network || undefined,
					account: lockedReceipt.receiver_account_id || undefined,
					assetId: lockedReceipt.asset_id || undefined,
					assetSymbol: registeredAsset?.symbol,
					assetDecimals: registeredAsset?.decimals,
					assetAmount: parsedAssetAmount,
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
				await createDuplicatePaymentTransaction(
					internalAdapter,
					paymentIntent,
					{
						provider: receiptProvider,
						checkoutRequestId: input.checkoutRequestId ?? receiptNumber,
						providerReference: receiptNumber,
						duplicateOf: paid.id,
					},
					writer,
				);

			const step = providerAmountStep(
				stores.paymentRegistry?.router(),
				receiptProvider,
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
					fundedByProvider: ledgerNetwork(receiptProvider),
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
			if (input.attemptId) {
				const paidAttempts = await internalAdapter.lockPaymentAttemptsForIntent(
					paid.id,
				);
				const lateAttempt = paidAttempts.find(
					(row) => stripPrefix(row.id) === stripPrefix(input.attemptId!),
				);
				if (
					lateAttempt &&
					(lateAttempt.status === "FAILED" ||
						lateAttempt.status === "SUPERSEDED")
				) {
					await movePaymentAttempt({ adapter, internalAdapter }, lateAttempt, {
						type: "SETTLE_LATE",
					});
				}
			}
			if (stores.internalQueues) {
				await announceLinkedPaymentReceipt(
					{
						internalAdapter,
						internalQueues: stores.internalQueues,
						paymentRegistry: stores.paymentRegistry,
					},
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

export const runDuplicateSuccessEffects = async (
	context: PaymentContext,
	booking: DuplicateSuccessBooking,
	providerAccountId: string,
) => {
	for (const event of booking.events) {
		await runPostCommitEffects({ context }, { event, scope: event.type });
	}
	if (booking.refund) {
		await runAutomaticRefundEffects(
			context,
			booking.refund,
			providerAccountId,
			{
				duplicate_of: booking.duplicateOf,
			},
		);
	}
};
