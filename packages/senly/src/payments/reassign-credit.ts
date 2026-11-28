import { ApiError } from "@senly/errors";
import {
	AuditAction,
	AuditActor,
	EventsEnum,
	PaymentIntentStatus,
	RefundReason,
} from "@senly/shared";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runWithTransaction } from "@/core/context";
import { now, realClock } from "@/core/context/clock";
import {
	BALANCE_FUNDING_INTENT_KIND,
	creditBalance,
	debitBalance,
	isBalanceFundingIntent,
	lockCustomer,
	readCustomerBalance,
} from "@/core/customer-balance";
import { getAdapterOperations } from "@/core/db/hooks";
import { addPrefix, stripPrefix } from "@/core/db/utils";
import type {
	EventResponse,
	PaymentIntentResponse,
	PaymentReceiptResponse,
	RefundResponse,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { DbPaymentReceiptAllocation } from "@/core/types/db/schema/db";

import {
	receiptPaidAsset,
	settleUnsolicitedAttempt,
} from "./attempts/attempt-rounds";
import {
	BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
	describePaymentReceipt,
} from "./credit-payment-receipt";
import { ledgerNetwork } from "./ledger-network";
import { providerAmountStep } from "./money-scale";
import { paymentLineOptionsFor } from "./payment-line";
import {
	listUncanceledReceiptAllocations,
	recordReceiptAllocation,
} from "./receipt-allocations";
import { postSettledRefund } from "./refund-ledger";
import { sumRefundAmountHeld } from "./refund-reversal-claim";

export const PAYMENT_RECEIPT_CREDIT_REASSIGNED_EVENT =
	"payment_receipt.credit_reassigned";

export interface ReassignReceiptCreditInput {
	receiptId: string;
	customerId: string;
	actor: string;
	note: string;
	idempotencyKey?: string;
}

export interface ReassignReceiptCreditResult {
	receipt: PaymentReceiptResponse;
	correctionRefund: RefundResponse;
	paymentIntent: PaymentIntentResponse;
	allocation: DbPaymentReceiptAllocation;
	events: EventResponse[];
	created: boolean;
}

const resolveReassignedReplay = async (
	adapter: DBAdapter,
	internalAdapter: InternalAdapter,
	rawReceiptId: string,
	existingRefund: RefundResponse,
): Promise<{
	paymentIntent: PaymentIntentResponse;
	allocation: DbPaymentReceiptAllocation;
} | null> => {
	const ops = getAdapterOperations(adapter);
	const allAllocations = await ops.findAll("payment_receipt_allocations", [
		{ field: "receipt_id", value: rawReceiptId },
	]);
	if (allAllocations.length === 0) return null;
	const sourceRawId = stripPrefix(existingRefund.payment_intent_id);
	let fallback: {
		paymentIntent: PaymentIntentResponse;
		allocation: DbPaymentReceiptAllocation;
	} | null = null;
	for (const allocation of allAllocations) {
		const candidate = await internalAdapter.findPaymentIntentById(
			allocation.payment_intent_id,
		);
		if (!candidate) continue;
		const metadata = candidate.metadata;
		if (metadata && metadata.correction_refund_id === existingRefund.id) {
			return { paymentIntent: candidate, allocation };
		}
		if (!fallback && allocation.payment_intent_id !== sourceRawId) {
			fallback = { paymentIntent: candidate, allocation };
		}
	}
	if (fallback) return fallback;
	const first = allAllocations[0]!;
	const firstIntent = await internalAdapter.findPaymentIntentById(
		first.payment_intent_id,
	);
	return firstIntent ? { paymentIntent: firstIntent, allocation: first } : null;
};

export const reassignPaymentReceiptCredit = async (
	internalAdapter: InternalAdapter,
	adapter: DBAdapter,
	input: ReassignReceiptCreditInput,
	writer: {
		apiVersion: string;
		requestId?: string | null;
		paymentRegistry?: PaymentContext["paymentRegistry"];
	},
): Promise<ReassignReceiptCreditResult> =>
	runWithTransaction(
		adapter,
		async (): Promise<ReassignReceiptCreditResult> => {
			if (input.actor.trim() === "" || input.note.trim() === "") {
				throw new ApiError(
					"actor and note are required to reassign receipt credit",
					"VALIDATION_ERROR",
					400,
				);
			}
			const rawReceiptId = stripPrefix(input.receiptId);
			const publicReceiptId = addPrefix("payment_receipts", rawReceiptId);
			const ops = getAdapterOperations(adapter);
			const [receiptRow] = await ops.findMany(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{ limit: 1, lock: "update" },
			);
			if (!receiptRow) {
				throw new ApiError(
					`No payment receipt found with id: '${publicReceiptId}'`,
					"PAYMENT_RECEIPT_NOT_FOUND",
					404,
				);
			}
			if (receiptRow.status !== "SETTLED") {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} is ${receiptRow.status}; only SETTLED receipts can be reassigned`,
					"PAYMENT_RECEIPT_NOT_SETTLED",
					409,
				);
			}

			if (input.idempotencyKey) {
				const existingRefund = await internalAdapter.findRefundByIdempotencyKey(
					input.idempotencyKey,
				);
				if (existingRefund) {
					const replayed = await resolveReassignedReplay(
						adapter,
						internalAdapter,
						rawReceiptId,
						existingRefund,
					);
					if (replayed) {
						return {
							receipt: await describePaymentReceipt(
								adapter,
								receiptRow,
								paymentLineOptionsFor(writer.paymentRegistry),
							),
							correctionRefund: existingRefund,
							paymentIntent: replayed.paymentIntent,
							allocation: replayed.allocation,
							events: [],
							created: false,
						};
					}
				}
			}

			const activeAllocations = await listUncanceledReceiptAllocations(
				adapter,
				rawReceiptId,
			);
			let sourceAllocation: DbPaymentReceiptAllocation | null = null;
			let sourceIntent: PaymentIntentResponse | null = null;
			for (const allocation of activeAllocations) {
				const candidate = await internalAdapter.findPaymentIntentById(
					allocation.payment_intent_id,
				);
				if (candidate && isBalanceFundingIntent(candidate)) {
					sourceAllocation = allocation;
					sourceIntent = candidate;
					break;
				}
			}
			if (!sourceAllocation || !sourceIntent) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} has no active balance-funding allocation to reassign`,
					"PAYMENT_RECEIPT_NOT_BALANCE_FUNDED",
					409,
				);
			}

			const rawSourceCustomerId = stripPrefix(sourceIntent.customer_id);
			const rawTargetCustomerId = stripPrefix(input.customerId);
			if (rawSourceCustomerId === rawTargetCustomerId) {
				throw new ApiError(
					`Payment receipt ${publicReceiptId} is already credited to customer ${addPrefix("customers", rawTargetCustomerId)}`,
					"PAYMENT_RECEIPT_SAME_CUSTOMER",
					400,
				);
			}

			const customerOrder = [rawSourceCustomerId, rawTargetCustomerId].sort();
			const lockedCustomers = new Map<
				string,
				Awaited<ReturnType<typeof lockCustomer>>
			>();
			for (const customerId of customerOrder) {
				lockedCustomers.set(
					customerId,
					await lockCustomer(adapter, customerId),
				);
			}
			const targetCustomer = lockedCustomers.get(rawTargetCustomerId)!;
			if (targetCustomer.deleted) {
				throw new ApiError(
					`No customer found with id: '${input.customerId}'`,
					"CUSTOMER_NOT_FOUND",
					404,
				);
			}

			await internalAdapter.lockPaymentIntent(sourceIntent.id);
			const allocationAmount = Number(sourceAllocation.amount);
			const currency = sourceIntent.currency;
			const targetCustomerId = addPrefix("customers", rawTargetCustomerId);
			const idempotencyKey =
				input.idempotencyKey ??
				`reassign_credit:${rawReceiptId}:${stripPrefix(sourceIntent.id)}:${rawTargetCustomerId}`;

			const existingRefund =
				await internalAdapter.findRefundByIdempotencyKey(idempotencyKey);
			if (existingRefund) {
				const replayed = await resolveReassignedReplay(
					adapter,
					internalAdapter,
					rawReceiptId,
					existingRefund,
				);
				return {
					receipt: await describePaymentReceipt(
						adapter,
						receiptRow,
						paymentLineOptionsFor(writer.paymentRegistry),
					),
					correctionRefund: existingRefund,
					paymentIntent: replayed?.paymentIntent ?? sourceIntent,
					allocation: replayed?.allocation ?? sourceAllocation,
					events: [],
					created: false,
				};
			}

			const heldRefunds = await sumRefundAmountHeld(
				internalAdapter,
				sourceIntent.id,
			);
			if (heldRefunds > 0) {
				throw new ApiError(
					`Balance-funding payment intent ${sourceIntent.id} already has refunds totaling ${heldRefunds}`,
					"REFUND_AMOUNT_EXCEEDS_PAYMENT",
					409,
					{ refundable_amount: Math.max(0, sourceIntent.amount - heldRefunds) },
				);
			}

			const sourceBalance = await readCustomerBalance(
				ops,
				rawSourceCustomerId,
				currency,
			);
			if (sourceBalance < allocationAmount) {
				throw new ApiError(
					`Customer ${sourceIntent.customer_id} has balance ${sourceBalance} ${currency}, less than the ${allocationAmount} needed to reassign ${publicReceiptId}`,
					"CUSTOMER_BALANCE_INSUFFICIENT",
					409,
					{ balance: sourceBalance, required: allocationAmount },
				);
			}

			const sourcePayer = await internalAdapter.findPaymentIntentPayer(
				sourceIntent.id,
			);
			const sourceProvider = sourcePayer?.provider ?? receiptRow.provider;
			const sourcePhone = sourcePayer?.phone_number ?? "";
			const reassignedAt = now();
			const correctionRefund = await internalAdapter.createRefund({
				payment_intent_id: sourceIntent.id,
				customer_id: sourceIntent.customer_id,
				amount: allocationAmount,
				currency,
				reason: RefundReason.RESOLUTION_CORRECTION,
				provider: sourceProvider,
				from_balance: true,
				description: input.note,
				idempotency_key: idempotencyKey,
				metadata: {
					resolution_correction: true,
					actor: input.actor,
					note: input.note,
					payment_receipt_id: publicReceiptId,
					target_customer_id: targetCustomerId,
				},
				resolution_correction: { succeeded_at: reassignedAt },
			});

			const debit = await debitBalance(
				internalAdapter,
				adapter,
				{
					customerId: sourceIntent.customer_id,
					type: "REFUND",
					amount: allocationAmount,
					currency,
					refundId: correctionRefund.id,
					paymentIntentId: sourceIntent.id,
					description: `Resolution correction: ${input.note}`,
				},
				writer,
			);

			await postSettledRefund(
				adapter,
				internalAdapter,
				correctionRefund,
				allocationAmount,
				writer.paymentRegistry,
			);

			const createdIntent = await internalAdapter.createPaymentIntent(
				{
					amount: allocationAmount,
					currency,
					phone_number:
						targetCustomer.phone_number ??
						(sourcePhone !== "" ? sourcePhone : undefined),
					customer_id: targetCustomerId,
					provider: sourceProvider,
					description: `Reassigned balance credit from receipt ${receiptRow.provider_transaction_id}`,
					metadata: {
						kind: BALANCE_FUNDING_INTENT_KIND,
						payment_receipt_id: publicReceiptId,
						reassigned_from_intent_id: sourceIntent.id,
						correction_refund_id: correctionRefund.id,
						actor: input.actor,
					},
				},
				{ receivedPayment: true },
			);
			const transitionedIntent =
				await internalAdapter.updatePaymentIntentStatusIfCurrent(
					createdIntent.id,
					BALANCE_FUNDING_SUCCEEDABLE_STATUSES,
					{
						status: PaymentIntentStatus.SUCCEEDED,
						completed_at: reassignedAt,
					},
				);
			if (!transitionedIntent) {
				throw new Error(
					`Reassigned balance-funding intent ${createdIntent.id} left REQUIRES_CONFIRMATION before succeeding`,
				);
			}

			const receiptAsset = receiptPaidAsset(
				writer.paymentRegistry,
				receiptRow,
				transitionedIntent.test_clock_id != null,
			);
			const attempt = await settleUnsolicitedAttempt(
				{ adapter, internalAdapter, paymentRegistry: writer.paymentRegistry },
				transitionedIntent,
				null,
				publicReceiptId,
				{
					provider: receiptRow.provider || undefined,
					account: receiptRow.receiver_account_id || undefined,
					paid: {
						...receiptAsset,
						amount:
							receiptAsset.amount === undefined || receiptRow.amount <= 0
								? undefined
								: (receiptAsset.amount * BigInt(allocationAmount)) /
									BigInt(receiptRow.amount),
					},
					providerMetadata: {
						payment_receipt_id: publicReceiptId,
						reassigned_from_intent_id: sourceIntent.id,
						provider_receipt_number: receiptRow.provider_transaction_id,
					},
				},
			);
			const paymentIntent =
				(await internalAdapter.findPaymentIntentById(createdIntent.id)) ??
				transitionedIntent;

			const credit = await creditBalance(
				internalAdapter,
				adapter,
				{
					customerId: targetCustomerId,
					type: "PAYMENT_RECEIPT",
					amount: allocationAmount,
					currency,
					paymentIntentId: paymentIntent.id,
					idempotencyKey: `reassign_credit:${stripPrefix(correctionRefund.id)}`,
					fundedByProvider: ledgerNetwork(sourceProvider),
					settlementStep: providerAmountStep(
						writer.paymentRegistry?.router(),
						sourceProvider,
						currency,
					),
					effectiveAt: receiptRow.occurred_at,
					description: `Reassigned balance credit from receipt ${receiptRow.provider_transaction_id}`,
					metadata: {
						payment_receipt_id: publicReceiptId,
						reassigned_from_intent_id: sourceIntent.id,
						correction_refund_id: correctionRefund.id,
					},
				},
				writer,
			);

			const { row: allocation } = await recordReceiptAllocation(adapter, {
				receiptId: rawReceiptId,
				paymentIntentId: paymentIntent.id,
				attemptId: attempt?.id ?? null,
				amount: allocationAmount,
				currency,
				settledAt: reassignedAt,
				updateReceiptSettled: false,
			});

			const updatedReceipt = await ops.update(
				"payment_receipts",
				[{ field: "id", value: rawReceiptId }],
				{
					payment_intent_id: stripPrefix(paymentIntent.id),
					updated_at: realClock.now(),
				},
			);
			const receipt = await describePaymentReceipt(
				adapter,
				updatedReceipt ?? receiptRow,
				paymentLineOptionsFor(writer.paymentRegistry),
			);

			const requestId = writer.requestId ?? undefined;
			const refundCreatedEvent = await internalAdapter.createEvent({
				type: EventsEnum.REFUND_CREATED,
				data: { refund: correctionRefund },
				object_type: "refund",
				object_id: correctionRefund.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_CREATED,
					correctionRefund.id,
				),
			});
			const refundSucceededEvent = await internalAdapter.createEvent({
				type: EventsEnum.REFUND_SUCCEEDED,
				data: { refund: correctionRefund },
				object_type: "refund",
				object_id: correctionRefund.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.REFUND_SUCCEEDED,
					correctionRefund.id,
				),
			});
			const intentCreatedEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_CREATED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_CREATED,
					paymentIntent.id,
				),
			});
			const intentSucceededEvent = await internalAdapter.createEvent({
				type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
				data: { payment_intent: paymentIntent },
				object_type: "payment_intent",
				object_id: paymentIntent.id,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: generateEventIdempotencyKey(
					EventsEnum.PAYMENT_INTENT_SUCCEEDED,
					paymentIntent.id,
				),
			});
			const reassignedEvent = await internalAdapter.createEvent({
				type: PAYMENT_RECEIPT_CREDIT_REASSIGNED_EVENT,
				data: {
					payment_receipt: receipt,
					previous_customer_id: sourceIntent.customer_id,
					customer_id: targetCustomerId,
					previous_payment_intent_id: sourceIntent.id,
					payment_intent_id: paymentIntent.id,
					correction_refund_id: correctionRefund.id,
					actor: input.actor,
					note: input.note,
				},
				object_type: "payment_receipt",
				object_id: publicReceiptId,
				api_version: writer.apiVersion,
				request_id: requestId,
				idempotency_key: `${PAYMENT_RECEIPT_CREDIT_REASSIGNED_EVENT}:${rawReceiptId}:${stripPrefix(correctionRefund.id)}`,
			});

			type ReassignAuditMetadata = {
				actor: string;
				note: string;
				request_id?: string;
			};
			const auditMetadata: ReassignAuditMetadata = {
				actor: input.actor,
				note: input.note,
			};
			if (requestId) {
				auditMetadata.request_id = requestId;
			}

			await internalAdapter.createAuditLog({
				action: AuditAction.UPDATE,
				actor_type: AuditActor.API,
				actor_id: input.actor,
				object_type: "payment_receipt",
				object_id: publicReceiptId,
				changes: {
					before: {
						customer_id: sourceIntent.customer_id,
						payment_intent_id: sourceIntent.id,
					},
					after: {
						customer_id: targetCustomerId,
						payment_intent_id: paymentIntent.id,
						correction_refund_id: correctionRefund.id,
					},
				},
				api_version: writer.apiVersion,
				metadata: auditMetadata,
			});

			return {
				receipt,
				correctionRefund,
				paymentIntent,
				allocation,
				events: [
					refundCreatedEvent,
					refundSucceededEvent,
					...(debit.event ? [debit.event] : []),
					intentCreatedEvent,
					intentSucceededEvent,
					...(credit.event ? [credit.event] : []),
					reassignedEvent,
				],
				created: true,
			};
		},
		{ requireTransaction: true },
	);

export const reassignCredit = reassignPaymentReceiptCredit;
