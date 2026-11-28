import { ApiError } from "@senly/errors";
import { createProviderLog } from "@senly/logger";
import {
	EventsEnum,
	InvoiceStatus,
	parseCurrency,
	PaymentIntentStatus,
	ProviderCallbackOutcome,
	toKenyanPhoneNumber,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData, getErrorMeta } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	serviceUnavailableResponse,
	transactionalInternalErrorResponse,
	unsupportedMediaTypeResponse,
} from "@/core/api/utils/openapi-responses";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { getDurationMs } from "@/core/api/utils/request-timing";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { settleCheckoutForCheckoutIntent } from "@/core/checkout/settle-paid-checkout";
import { runWithTransaction } from "@/core/context";
import { now, realClock, runWithClock } from "@/core/context/clock";
import {
	isBalanceFundingIntent,
	runCustomerBalanceEffects,
} from "@/core/customer-balance";
import type {
	CoreEventInput,
	CreateEventInput,
} from "@/core/db/adapters/internal/adapter-event-types";
import {
	attemptProviderMetadata,
	attemptProviderTransactionId,
} from "@/core/db/adapters/internal/responses/payment-intent-state";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import type { InvoicePaymentOutcome } from "@/core/invoices/settle-invoice";
import {
	findSupersededCheckoutSessionForIntent,
	resumeAutomaticRefund,
	runInvoicePaymentEffects,
} from "@/core/invoices/settle-invoice";
import {
	closeLiveAttempts,
	settleMatchedAttempt,
	settleUnsolicitedAttempt,
} from "@/core/payments/attempts/attempt-rounds";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import {
	C2B_STATUS_QUERY_AT_MS,
	FINAL_CHECK_AT_MS,
	UNVERIFIED_REVIEW_ATTEMPT,
} from "@/core/payments/c2b-status-verification";
import {
	creditPaymentReceipt,
	findStkPaymentIntentForReceipt,
	type PaymentReceiptCredit,
	toPaymentReceiptResponse,
} from "@/core/payments/credit-payment-receipt";
import {
	type CallbackLogOutcome,
	receiptLinks,
	recordCallbackOutcome,
	recordRepeatedDelivery,
} from "@/core/payments/inbound/callback-log";
import {
	jsonInboundResponse,
	receiveInbound,
} from "@/core/payments/inbound/pipeline";
import { announceLinkedPaymentReceipt } from "@/core/payments/linked-payment-receipt";
import {
	isOnAmountStep,
	providerAmountStep,
	quantizeToAmountStep,
} from "@/core/payments/money-scale";
import { paymentLineOptionsFor } from "@/core/payments/payment-line";
import {
	isClaimableReceipt,
	isReceiptSettled,
	isUnverifiedPaymentReceipt,
} from "@/core/payments/payment-receipt-state";
import { c2bPaymentMetadata } from "@/core/payments/provider-metadata";
import {
	isBeyondPullLookback,
	type PulledRecoveryOutcome,
} from "@/core/payments/pull-sweeper";
import { wakeRefundsAwaitingReceipt } from "@/core/payments/refund-reversal-claim";
import {
	assertConfirmedSettleCheck,
	type ConfirmedSettleCheck,
	foldSettleChecks,
	type SettleCheck,
} from "@/core/payments/settle-check";
import { settleReceipt } from "@/core/payments/settle-receipt";
import { scheduleStkPromptChargeChecks } from "@/core/payments/stk-prompt-charge-check";
import { stkReceiptNumber } from "@/core/payments/stk-receipt";
import { DARAJA_CATALOG_NETWORK } from "@/core/providers/catalog";
import {
	c2bCallbackSchema,
	parseC2BCallbackBody,
	redactCallbackBody,
} from "@/core/providers/daraja/contracts";
import { DARAJA_PROVIDER_ACCOUNT_ID } from "@/core/providers/daraja/idempotency";
import {
	buildC2BConfirmationFromPull,
	type C2BConfirmationMatchOptions,
	c2bValidationOutcome,
	fundsBalanceFromC2BConfirmation,
	processC2BConfirmation,
	processC2BValidation,
	settlesC2BConfirmation,
} from "@/core/providers/daraja/process";
import { isSimulatorRequest } from "@/core/providers/daraja/simulator/deliver";
import {
	type C2BConflictEvidence,
	c2bConflictEvidence,
	c2bReceiptCallback,
	c2bVerificationMarker,
	isC2BConflictRecorded,
	isConflictingC2BReceipt,
	markC2BReceiptConflicting,
	protectC2BConfirmation,
	type ProtectedC2BConfirmation,
	receiptC2BConfirmationBinding,
	recordC2BConfirmationBinding,
	restoreC2BConfirmation,
	sameC2BConfirmationBinding,
	storedC2BBinding,
	shouldWriteC2BConflictMarker,
	type UnverifiedC2BReason,
} from "@/core/providers/daraja/status-query";
import type {
	C2BCallbackBody,
	ParsedC2BCallback,
	ParsedPullTransaction,
} from "@/core/providers/daraja/types";
import {
	darajaPaybillShortCode,
	isDarajaPullConfigured,
	isDarajaTransactionStatusConfigured,
} from "@/core/providers/daraja/utils";
import { enqueueReceiptVerifyJob } from "@/core/queue/queues/jobs";
import type {
	InvoiceResponse,
	PaymentIntentResponse,
	TransactionResponse,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	GenericEndpointContext,
	InternalAdapter,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type {
	C2BHeldConfirmationJobData,
	InternalQueues,
} from "@/core/types/queues.interface";
import { getCallbackSourceIp } from "@/core/utils/request-ip";

import { createPaymentEndpoint } from "../..";

const C2B_ASSET = DARAJA_CATALOG_NETWORK.assets[0]!;
const C2B_CURRENCY = parseCurrency(C2B_ASSET.unit);

const C2B_MUTABLE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
] as const;

export const C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES = [
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.PROCESSING,
	PaymentIntentStatus.REQUIRES_ACTION,
];

const isC2BMutablePaymentIntent = (
	paymentIntent: PaymentIntentResponse,
	providerTransactionId: string | null,
): boolean =>
	C2B_MUTABLE_PAYMENT_INTENT_STATUSES.includes(
		paymentIntent.status as (typeof C2B_MUTABLE_PAYMENT_INTENT_STATUSES)[number],
	) && !providerTransactionId;

const getInvoicePaymentDescription = (invoice: InvoiceResponse) =>
	invoice.description ?? `Payment for invoice ${invoice.number}`;

const paymentIntentNeedsC2BUpdate = (
	paymentIntent: PaymentIntentResponse,
	storedPhone: string,
	invoice: InvoiceResponse,
	phoneNumber: string,
) =>
	(toKenyanPhoneNumber(storedPhone) ?? storedPhone) !== phoneNumber ||
	paymentIntent.amount !== invoice.amount_due ||
	paymentIntent.description !== getInvoicePaymentDescription(invoice);

type InvoicePaymentIntentEnsureResult = {
	paymentIntent: PaymentIntentResponse;
	created: boolean;
	updated: boolean;
	previousPaymentIntent?: PaymentIntentResponse;
	canceledPaymentIntent?: PaymentIntentResponse;
};

export const ensureInvoicePaymentIntent = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	payerPhoneNumber: string,
	amount: number,
): Promise<InvoicePaymentIntentEnsureResult> => {
	const phoneNumber = toKenyanPhoneNumber(payerPhoneNumber) ?? payerPhoneNumber;
	const existingPaymentIntent = invoice.payment_intent_id
		? await internalAdapter.findPaymentIntentById(invoice.payment_intent_id)
		: null;

	if (existingPaymentIntent) {
		const existingState = await readIntentProviderState(
			internalAdapter,
			existingPaymentIntent.id,
		);
		if (
			invoice.status === InvoiceStatus.OPEN &&
			isC2BMutablePaymentIntent(
				existingPaymentIntent,
				existingState.provider_transaction_id,
			)
		) {
			if (
				!paymentIntentNeedsC2BUpdate(
					existingPaymentIntent,
					existingState.phone_number,
					invoice,
					phoneNumber,
				)
			) {
				return {
					paymentIntent: existingPaymentIntent,
					created: false,
					updated: false,
				};
			}

			const updatedPaymentIntent = await internalAdapter.updatePaymentIntent(
				existingPaymentIntent.id,
				{
					amount,
					phone_number: phoneNumber,
					description: getInvoicePaymentDescription(invoice),
				},
			);

			return {
				paymentIntent: updatedPaymentIntent,
				created: false,
				updated: true,
				previousPaymentIntent: existingPaymentIntent,
			};
		}
	}

	const canceledPaymentIntent =
		existingPaymentIntent &&
		C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES.includes(
			existingPaymentIntent.status,
		)
			? ((await internalAdapter.updatePaymentIntentStatusIfCurrent(
					existingPaymentIntent.id,
					[existingPaymentIntent.status],
					{
						status: PaymentIntentStatus.CANCELED,
						canceled_at: now(),
						metadata: {
							...existingPaymentIntent.metadata,
							canceled_from_status: existingPaymentIntent.status,
							cancellation_reason: "paid_by_paybill",
						},
					},
				)) ?? undefined)
			: undefined;

	const paymentIntent = await internalAdapter.createPaymentIntent(
		{
			amount,
			currency: invoice.currency,
			phone_number: phoneNumber,
			customer_id: invoice.customer_id,
			provider: "DARAJA",
			description: getInvoicePaymentDescription(invoice),
			invoice_id: invoice.id,
			subscription_id: invoice.subscription_id ?? undefined,
		},
		{ receivedPayment: true },
	);

	return {
		paymentIntent,
		created: true,
		updated: false,
		previousPaymentIntent: existingPaymentIntent ?? undefined,
		canceledPaymentIntent,
	};
};

const createEventIfMissing = async (
	internalAdapter: InternalAdapter,
	eventInput: CoreEventInput,
) => {
	if (
		eventInput.idempotency_key &&
		(await internalAdapter.findEventByIdempotencyKey(
			eventInput.idempotency_key,
		))
	) {
		return;
	}

	await internalAdapter.createEvent(eventInput);
};

const c2bTransactionCreatedEventKey = (providerTransactionId: string) =>
	generateEventIdempotencyKey(
		EventsEnum.TRANSACTION_CREATED,
		`${"DARAJA"}:${providerTransactionId}`,
	);

type C2BProcessResult = Awaited<ReturnType<typeof processC2BConfirmation>>;

type C2BConfirmationAtomicResult = {
	receipt: PaymentReceiptRecord;
	paymentIntent: PaymentIntentResponse | null;
	transaction: TransactionResponse | null;
	invoice: InvoiceResponse | null;
	duplicate: boolean;
	events: CoreEventInput[];
	invoicePayment: InvoicePaymentOutcome;
	balanceCredit: PaymentReceiptCredit | null;
	storedUnmatched?: boolean;
	wakeRefunds?: boolean;
};

const c2bReceiptRawPayload = (
	secret: string,
	callback: ParsedC2BCallback,
	rawBody: unknown,
) => ({
	callback: c2bReceiptCallback(callback, secret),
	// SAFETY: redactCallbackBody maps the posted JSON object to a JSON object.
	payload: redactCallbackBody(rawBody) as Record<string, unknown>,
});

const buildC2BReceiptInput = (
	secret: string,
	result: C2BProcessResult,
	rawBody: unknown,
	links?: {
		invoiceId?: string | null;
		paymentIntentId?: string | null;
		transactionId?: string | null;
	},
) => ({
	provider: "DARAJA",
	provider_transaction_id: result.callback.transaction_id,
	payment_reference: result.callback.bill_ref_number,
	amount: result.callback.transaction_amount,
	provider_transaction_time: result.callback.transaction_time,
	provider_recorded_at: result.callback.transaction_at,
	receiver_account_id: result.callback.business_short_code,
	receiver_reference: result.callback.invoice_number,
	account_balance_snapshot: result.callback.org_account_balance,
	external_reference: result.callback.third_party_transaction_id,
	payer_phone_number: result.callback.msisdn,
	normalized_payer_phone_number: result.callback.normalized_msisdn,
	payer_is_masked: result.callback.msisdn_is_masked,
	payer_first_name: result.callback.first_name,
	payer_middle_name: result.callback.middle_name,
	payer_last_name: result.callback.last_name,
	matched_invoice_id: links?.invoiceId ?? result.invoice_id,
	payment_intent_id: links?.paymentIntentId ?? result.payment_intent_id,
	transaction_record_id: links?.transactionId ?? result.transaction_record_id,
	raw_payload: c2bReceiptRawPayload(secret, result.callback, rawBody),
	network: DARAJA_CATALOG_NETWORK.id,
	asset_id: C2B_ASSET.symbol,
	currency: C2B_CURRENCY,
	asset_amount: String(result.callback.transaction_amount),
});

const confirmedPayerFields = (
	input: ReturnType<typeof buildC2BReceiptInput>,
) => ({
	amount: input.amount,
	raw_payload: input.raw_payload,
	payer_phone_number: input.payer_phone_number,
	normalized_payer_phone_number: input.normalized_payer_phone_number ?? null,
	payer_is_masked: input.payer_is_masked,
	payer_first_name: input.payer_first_name ?? null,
	payer_middle_name: input.payer_middle_name ?? null,
	payer_last_name: input.payer_last_name ?? null,
});

const primaryC2BEvent = (events: CoreEventInput[]) =>
	events.find((event) => event.type === EventsEnum.PAYMENT_INTENT_SUCCEEDED) ??
	events.find((event) => event.type === EventsEnum.PAYMENT_INTENT_CREATED) ??
	events[0] ??
	null;

const unlinkedC2BReceiptInput = (
	secret: string,
	result: C2BProcessResult,
	rawBody: unknown,
) => ({
	...buildC2BReceiptInput(secret, result, rawBody),
	matched_invoice_id: undefined,
	payment_intent_id: undefined,
	transaction_record_id: undefined,
});

const fromSimulator = (ctx: GenericEndpointContext) =>
	Boolean(ctx.request && isSimulatorRequest(ctx.request));

const storeVerifiedC2BReceipt = (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	existingReceipt: PaymentReceiptRecord | null,
) => {
	const verified = unlinkedC2BReceiptInput(
		ctx.context.secret,
		result,
		ctx.body,
	);
	return !existingReceipt
		? ctx.context.internalAdapter.createPaymentReceipt({
				...verified,
				simulated: fromSimulator(ctx),
			})
		: isUnverifiedPaymentReceipt(existingReceipt)
			? ctx.context.internalAdapter.updatePaymentReceipt(existingReceipt.id, {
					...confirmedPayerFields(verified),
				})
			: Promise.resolve(existingReceipt);
};

const claimStkC2BReceipt = async (
	ctx: GenericEndpointContext,
	receipt: PaymentReceiptRecord,
): Promise<PaymentReceiptRecord | null> => {
	const recordedBy =
		await ctx.context.internalAdapter.findPaymentIntentByProviderTransactionId(
			receipt.provider_transaction_id,
		);
	const recordedProvider = recordedBy
		? ((await ctx.context.internalAdapter.findPaymentIntentPayer(recordedBy.id))
				?.provider ?? "DARAJA")
		: null;
	const paymentIntentId =
		recordedBy?.status === PaymentIntentStatus.SUCCEEDED &&
		recordedProvider === "DARAJA"
			? recordedBy.id
			: await findStkPaymentIntentForReceipt(ctx.context.adapter, receipt, [
					PaymentIntentStatus.SUCCEEDED,
				]);
	if (!paymentIntentId) return null;
	const claimed = await ctx.context.internalAdapter.claimPaymentReceipt(
		receipt.id,
		paymentIntentId,
	);
	if (!claimed) return null;
	const paymentIntent =
		await ctx.context.internalAdapter.findPaymentIntentById(paymentIntentId);
	if (paymentIntent) {
		const intentState = await readIntentProviderState(
			ctx.context.internalAdapter,
			paymentIntent.id,
		);
		if (
			!stkReceiptNumber({ provider_metadata: intentState.provider_metadata })
		) {
			await ctx.context.internalAdapter.updatePaymentIntent(paymentIntent.id, {
				provider_metadata: {
					...intentState.provider_metadata,
					provider_receipt_number: receipt.provider_transaction_id,
				},
			});
		}
	}
	await announceLinkedPaymentReceipt(ctx.context, claimed, {
		apiVersion: ctx.context.version,
		requestId: ctx.context.requestId,
	});
	return claimed;
};

const keepC2BPaymentUnmatched = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	invoice: InvoiceResponse | null,
	existingReceipt: PaymentReceiptRecord | null,
): Promise<C2BConfirmationAtomicResult> => {
	const duplicate = Boolean(
		existingReceipt &&
		(existingReceipt.payment_intent_id || isReceiptSettled(existingReceipt)),
	);
	const receipt =
		existingReceipt && duplicate
			? existingReceipt
			: await storeVerifiedC2BReceipt(ctx, result, existingReceipt);
	return {
		receipt,
		paymentIntent: null,
		transaction: null,
		invoice,
		duplicate,
		events: duplicate ? [] : [unmatchedC2BReceiptEvent(ctx, receipt)],
		invoicePayment: null,
		balanceCredit: null,
		storedUnmatched: !duplicate,
	};
};

const reviewC2BPaymentAmount = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	invoice: InvoiceResponse | null,
	existingReceipt: PaymentReceiptRecord | null,
): Promise<C2BConfirmationAtomicResult> => {
	const verified = unlinkedC2BReceiptInput(
		ctx.context.secret,
		result,
		ctx.body,
	);
	const receipt = !existingReceipt
		? await ctx.context.internalAdapter.createPaymentReceipt({
				...verified,
				simulated: fromSimulator(ctx),
				status: "NEEDS_REVIEW",
				review_reason: "amount_mismatch",
			})
		: isUnverifiedPaymentReceipt(existingReceipt)
			? await ctx.context.internalAdapter.updatePaymentReceipt(
					existingReceipt.id,
					{
						...confirmedPayerFields(verified),
						status: "NEEDS_REVIEW",
						review_reason: "amount_mismatch",
					},
				)
			: existingReceipt;
	return {
		receipt,
		paymentIntent: null,
		transaction: null,
		invoice,
		duplicate: false,
		events: [],
		invoicePayment: null,
		balanceCredit: null,
	};
};

const creditC2BPaymentToBalance = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	target: { customerId: string; invoice: InvoiceResponse | null },
	existingReceipt: PaymentReceiptRecord | null,
	paymentPhoneNumber: string,
	check: ConfirmedSettleCheck,
): Promise<C2BConfirmationAtomicResult> => {
	assertConfirmedSettleCheck(check);
	const { invoice } = target;
	if (
		existingReceipt?.payment_intent_id ||
		existingReceipt?.matched_invoice_id
	) {
		return {
			receipt: existingReceipt,
			paymentIntent: null,
			transaction: null,
			invoice,
			duplicate: true,
			events: [],
			invoicePayment: null,
			balanceCredit: null,
		};
	}
	const receipt = await storeVerifiedC2BReceipt(ctx, result, existingReceipt);
	const credit = await creditPaymentReceipt(
		ctx.context.internalAdapter,
		ctx.context.adapter,
		{
			receiptId: receipt.id,
			customerId: target.customerId,
			applyToInvoiceId: invoice?.id,
			bestEffort: true,
			phoneNumber: toKenyanPhoneNumber(paymentPhoneNumber) ?? undefined,
		},
		{
			apiVersion: ctx.context.version,
			requestId: ctx.context.requestId,
			paymentRegistry: ctx.context.paymentRegistry,
		},
	);
	return {
		receipt: credit.record,
		paymentIntent: credit.paymentIntent,
		transaction: credit.transaction,
		invoice: credit.application?.invoice ?? invoice,
		duplicate: Boolean(existingReceipt),
		events: [],
		invoicePayment: null,
		balanceCredit: credit,
	};
};

const confirmMatchedDarajaC2BPaymentOnce = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	paymentPhoneNumber: string,
	check: SettleCheck,
): Promise<C2BConfirmationAtomicResult | null> => {
	assertConfirmedSettleCheck(check);
	if (
		ctx.context.options.redis &&
		(await isC2BConflictRecorded(
			ctx.context.options.redis,
			result.callback.transaction_id,
		))
	) {
		return null;
	}
	const change = await atomicStateChange(
		ctx.context.adapter,
		ctx.context.internalAdapter,
		{
			requireTransaction: true,
			execute: async (): Promise<C2BConfirmationAtomicResult | null> => {
				const existingReceipt =
					await ctx.context.internalAdapter.lockPaymentReceiptByProviderTransactionId(
						"DARAJA",
						result.callback.transaction_id,
					);
				if (
					isConflictingC2BReceipt(existingReceipt) ||
					existingReceipt?.status === "NEEDS_REVIEW"
				) {
					return null;
				}
				if (!result.invoice_id) {
					if (!result.customer_id) {
						throw new ApiError(
							"Matched C2B confirmation is missing an invoice id.",
							"C2B_CONFIRMATION_INVOICE_MISSING",
							400,
						);
					}
					const topUpCustomer =
						await ctx.context.internalAdapter.findCustomerById(
							result.customer_id,
						);
					return topUpCustomer
						? creditC2BPaymentToBalance(
								ctx,
								result,
								{ customerId: topUpCustomer.id, invoice: null },
								existingReceipt,
								paymentPhoneNumber,
								check,
							)
						: keepC2BPaymentUnmatched(ctx, result, null, existingReceipt);
				}
				await ctx.context.internalAdapter.lockInvoiceWithOwners(
					result.invoice_id,
				);

				const invoice = await ctx.context.internalAdapter.findInvoiceById(
					result.invoice_id,
				);

				if (!invoice) {
					throw new ApiError(
						`No invoice found with id: '${result.invoice_id}'`,
						"INVOICE_NOT_FOUND",
						404,
					);
				}

				const customer = await getAdapterOperations(
					ctx.context.adapter,
				).findOne("customers", [{ field: "id", value: invoice.customer_id }]);

				const recordedPaymentIntent = existingReceipt?.payment_intent_id
					? await ctx.context.internalAdapter.findPaymentIntentById(
							existingReceipt.payment_intent_id,
						)
					: null;
				const paysInvoice = settlesC2BConfirmation(invoice, result.callback);
				if (
					(recordedPaymentIntent &&
						isBalanceFundingIntent(recordedPaymentIntent)) ||
					(!paysInvoice &&
						fundsBalanceFromC2BConfirmation(invoice, result.callback) &&
						customer?.deleted === false)
				) {
					return creditC2BPaymentToBalance(
						ctx,
						result,
						{ customerId: invoice.customer_id, invoice },
						existingReceipt,
						paymentPhoneNumber,
						check,
					);
				}
				if (!paysInvoice) {
					return keepC2BPaymentUnmatched(ctx, result, invoice, existingReceipt);
				}
				const recordedState = recordedPaymentIntent
					? await readIntentProviderState(
							ctx.context.internalAdapter,
							recordedPaymentIntent.id,
						)
					: null;
				const recordedSucceeded =
					recordedPaymentIntent?.status === PaymentIntentStatus.SUCCEEDED &&
					recordedState?.provider_transaction_id ===
						result.callback.transaction_id;

				const ensureResult: InvoicePaymentIntentEnsureResult =
					recordedPaymentIntent && recordedSucceeded
						? {
								paymentIntent: recordedPaymentIntent,
								created: false,
								updated: false,
							}
						: await ensureInvoicePaymentIntent(
								ctx.context.internalAdapter,
								invoice,
								paymentPhoneNumber,
								invoice.status === InvoiceStatus.OPEN
									? invoice.amount_due
									: result.callback.transaction_amount,
							);

				let paymentIntent = ensureResult.paymentIntent;
				const events: CoreEventInput[] = [];

				if (ensureResult.canceledPaymentIntent) {
					await closeLiveAttempts(
						ctx.context,
						ensureResult.canceledPaymentIntent.id,
						"SUPERSEDE",
					);
					events.push({
						type: EventsEnum.PAYMENT_INTENT_CANCELED,
						data: { payment_intent: ensureResult.canceledPaymentIntent },
						object_type: "payment_intent",
						object_id: ensureResult.canceledPaymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_CANCELED,
							ensureResult.canceledPaymentIntent.id,
						),
					});
				}

				if (ensureResult.created) {
					events.push({
						type: EventsEnum.PAYMENT_INTENT_CREATED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_CREATED,
							paymentIntent.id,
						),
					});
				}

				if (ensureResult.updated) {
					events.push({
						type: EventsEnum.PAYMENT_INTENT_UPDATED,
						data: {
							payment_intent: paymentIntent,
							previous_attributes: {
								amount: ensureResult.previousPaymentIntent?.amount,
								description: ensureResult.previousPaymentIntent?.description,
							},
						},
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_UPDATED,
							`${paymentIntent.id}:c2b-safe-update`,
						),
					});
				}

				let receipt = existingReceipt;

				const duplicate = Boolean(receipt);
				if (!receipt) {
					receipt = await ctx.context.internalAdapter.createPaymentReceipt({
						...buildC2BReceiptInput(ctx.context.secret, result, ctx.body, {
							invoiceId: invoice.id,
							paymentIntentId: paymentIntent.id,
						}),
						simulated: fromSimulator(ctx),
					});
				}

				const previousPaymentIntentStatus = paymentIntent.status;
				let paymentIntentSucceeded = false;
				let settledAttemptId: string | null = null;

				if (paymentIntent.status !== PaymentIntentStatus.SUCCEEDED) {
					const transitioned =
						await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
							paymentIntent.id,
							C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES,
							{
								status: PaymentIntentStatus.SUCCEEDED,
								completed_at: new Date(result.callback.transaction_at * 1000),
							},
						);

					if (!transitioned) {
						const current =
							await ctx.context.internalAdapter.findPaymentIntentById(
								paymentIntent.id,
							);
						const currentState = current
							? await readIntentProviderState(
									ctx.context.internalAdapter,
									current.id,
								)
							: null;
						if (
							current?.status !== PaymentIntentStatus.SUCCEEDED ||
							currentState?.provider_transaction_id !==
								result.callback.transaction_id
						) {
							throw new ApiError(
								`Payment intent '${paymentIntent.id}' cannot be completed from its current state.`,
								"INVALID_PROVIDER_STATE_TRANSITION",
								409,
							);
						}
						paymentIntent = current;
					} else {
						const settledAttempt = await settleUnsolicitedAttempt(
							ctx.context,
							transitioned,
							result.callback.transaction_id,
							receipt.id,
							{ providerMetadata: c2bPaymentMetadata(result.callback) },
						);
						settledAttemptId = settledAttempt?.id ?? null;
						paymentIntent =
							(await ctx.context.internalAdapter.findPaymentIntentById(
								transitioned.id,
							)) ?? transitioned;
						paymentIntentSucceeded = true;
					}
				}

				const succeededEvent =
					(): CreateEventInput<EventsEnum.PAYMENT_INTENT_SUCCEEDED> => ({
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					});
				if (paymentIntentSucceeded) {
					events.push(succeededEvent());
				} else if (
					paymentIntent.status === PaymentIntentStatus.SUCCEEDED &&
					(
						await readIntentProviderState(
							ctx.context.internalAdapter,
							paymentIntent.id,
						)
					).provider_transaction_id === result.callback.transaction_id &&
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					))
				) {
					events.push(succeededEvent());
				}

				let transaction =
					await ctx.context.internalAdapter.findTransactionByProviderReference(
						result.callback.transaction_id,
					);
				let transactionCreated = false;

				if (!transaction) {
					transaction = await ctx.context.internalAdapter.createTransaction({
						customer_id: invoice.customer_id,
						payment_intent_id: paymentIntent.id,
						amount: result.callback.transaction_amount,
						currency: paymentIntent.currency,
						type: Transaction.PAYMENT,
						status: TransactionStatus.COMPLETED,
						provider: "DARAJA",
						provider_reference: result.callback.transaction_id,
						provider_metadata: c2bPaymentMetadata(result.callback),
						description: `Daraja payment for invoice ${invoice.number}`,
						metadata: {
							invoice_number: invoice.number,
						},
					});
					transactionCreated = true;
				}

				if (transactionCreated) {
					events.push({
						type: EventsEnum.TRANSACTION_CREATED,
						data: { transaction },
						object_type: "transaction",
						object_id: transaction.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bTransactionCreatedEventKey(
							result.callback.transaction_id,
						),
					});
				} else if (
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						c2bTransactionCreatedEventKey(result.callback.transaction_id),
					))
				) {
					events.push({
						type: EventsEnum.TRANSACTION_CREATED,
						data: { transaction },
						object_type: "transaction",
						object_id: transaction.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bTransactionCreatedEventKey(
							result.callback.transaction_id,
						),
					});
				}

				const receiptUnverified = isUnverifiedPaymentReceipt(receipt);
				if (
					receiptUnverified ||
					receipt.matched_invoice_id !== invoice.id ||
					receipt.payment_intent_id !== paymentIntent.id ||
					receipt.transaction_record_id !== transaction.id
				) {
					const links = {
						matched_invoice_id: invoice.id,
						payment_intent_id: paymentIntent.id,
						transaction_record_id: transaction.id,
					};
					const verified = buildC2BReceiptInput(
						ctx.context.secret,
						result,
						ctx.body,
					);
					receipt = await ctx.context.internalAdapter.updatePaymentReceipt(
						receipt.id,
						receiptUnverified
							? {
									...links,
									...confirmedPayerFields(verified),
								}
							: links,
					);
				}

				const invoicePayment = await settleReceipt(ctx.context, {
					check,
					paymentIntent,
					captured: paymentIntentSucceeded,
					requestId: `c2b:${result.callback.transaction_id}`,
					receiptId: receipt.id,
					attemptId: settledAttemptId,
				});
				const currentInvoice =
					invoicePayment?.invoice ??
					(await ctx.context.internalAdapter.findInvoiceById(invoice.id));

				return {
					receipt,
					paymentIntent,
					transaction,
					invoice: currentInvoice,
					duplicate,
					events,
					invoicePayment,
					balanceCredit: null,
				};
			},
			event: (confirmation) =>
				confirmation ? primaryC2BEvent(confirmation.events) : null,
			afterEvent: async ({ result: confirmation, event }) => {
				const primaryKey = event.idempotency_key;
				const events = confirmation?.events ?? [];
				for (const eventInput of events) {
					if (eventInput.idempotency_key === primaryKey) {
						continue;
					}

					await createEventIfMissing(ctx.context.internalAdapter, eventInput);
				}
			},
		},
	);

	if (change.result?.storedUnmatched) {
		await runPostCommitEffects(ctx, {
			event: change.event,
			scope: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
		});
	}
	return change.result;
};

const schedulePaybillPromptChecks = async (
	ctx: GenericEndpointContext,
	paymentIntent: PaymentIntentResponse | null,
	transactionId: string,
) => {
	if (!ctx.context.internalQueues || !paymentIntent) {
		return;
	}
	const latestAttempt = (
		await ctx.context.internalAdapter.findLatestPaymentAttempts([
			paymentIntent.id,
		])
	).get(paymentIntent.id);
	if (attemptProviderTransactionId(latestAttempt) !== transactionId) {
		return;
	}
	await scheduleStkPromptChargeChecks(
		{
			adapter: ctx.context.adapter,
			internalAdapter: ctx.context.internalAdapter,
			internalQueues: ctx.context.internalQueues,
			paymentRegistry: ctx.context.paymentRegistry,
		},
		paymentIntent,
		DARAJA_PROVIDER_ACCOUNT_ID,
	);
};

const existingProviderMetadata = z.looseObject({}).catch({});

class PaymentIntentLockOrderChanged extends Error {}

const confirmMatchedDarajaPaymentIntentOnce = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	check: SettleCheck,
): Promise<C2BConfirmationAtomicResult | null> => {
	assertConfirmedSettleCheck(check);
	if (
		ctx.context.options.redis &&
		(await isC2BConflictRecorded(
			ctx.context.options.redis,
			result.callback.transaction_id,
		))
	) {
		return null;
	}
	const targetIntentId = result.payment_intent_id;
	const targetAttemptId = result.attempt_id;
	const runChange = () =>
		atomicStateChange(ctx.context.adapter, ctx.context.internalAdapter, {
			requireTransaction: true,
			execute: async (): Promise<C2BConfirmationAtomicResult | null> => {
				const existingReceipt =
					await ctx.context.internalAdapter.lockPaymentReceiptByProviderTransactionId(
						"DARAJA",
						result.callback.transaction_id,
					);
				if (
					isConflictingC2BReceipt(existingReceipt) ||
					existingReceipt?.status === "NEEDS_REVIEW"
				) {
					return null;
				}
				if (
					existingReceipt?.payment_intent_id ||
					existingReceipt?.matched_invoice_id
				) {
					return {
						receipt: existingReceipt,
						paymentIntent: null,
						transaction: null,
						invoice: null,
						duplicate: true,
						events: [],
						invoicePayment: null,
						balanceCredit: null,
					};
				}
				if (!targetIntentId) {
					return keepC2BPaymentUnmatched(ctx, result, null, existingReceipt);
				}
				const initialIntent =
					await ctx.context.internalAdapter.findPaymentIntentById(
						targetIntentId,
					);
				if (!initialIntent) {
					return keepC2BPaymentUnmatched(ctx, result, null, existingReceipt);
				}
				if (initialIntent.invoice_id) {
					await ctx.context.internalAdapter.lockInvoiceWithOwners(
						initialIntent.invoice_id,
					);
				} else {
					if (initialIntent.subscription_id) {
						await ctx.context.internalAdapter.lockSubscription(
							initialIntent.subscription_id,
						);
					}
					await ctx.context.internalAdapter.lockCustomer(
						initialIntent.customer_id,
					);
				}
				await ctx.context.internalAdapter.lockPaymentIntent(initialIntent.id);

				let paymentIntent =
					await ctx.context.internalAdapter.findPaymentIntentById(
						initialIntent.id,
					);
				if (!paymentIntent) {
					return keepC2BPaymentUnmatched(ctx, result, null, existingReceipt);
				}
				if (
					(paymentIntent.invoice_id ?? null) !==
					(initialIntent.invoice_id ?? null)
				) {
					throw new PaymentIntentLockOrderChanged();
				}
				const invoice = paymentIntent.invoice_id
					? await ctx.context.internalAdapter.findInvoiceById(
							paymentIntent.invoice_id,
						)
					: null;

				const intentState = await readIntentProviderState(
					ctx.context.internalAdapter,
					paymentIntent.id,
				);
				const step = providerAmountStep(
					ctx.context.paymentRegistry.router(),
					intentState.provider,
					paymentIntent.currency,
				);
				if (paymentIntent.status === PaymentIntentStatus.SUCCEEDED) {
					const sameTransaction =
						(intentState.provider_transaction_id ===
							result.callback.transaction_id ||
							stkReceiptNumber({
								provider_metadata: intentState.provider_metadata,
							}) === result.callback.transaction_id) &&
						isOnAmountStep(result.callback.transaction_amount, step) &&
						quantizeToAmountStep(paymentIntent.amount, step) ===
							result.callback.transaction_amount;
					const matchedStkId = sameTransaction
						? paymentIntent.id
						: await findStkPaymentIntentForReceipt(
								ctx.context.adapter,
								existingReceipt ?? {
									provider_transaction_id: result.callback.transaction_id,
									payment_reference: result.callback.bill_ref_number,
									amount: result.callback.transaction_amount,
									normalized_payer_phone_number:
										result.callback.normalized_msisdn ?? null,
									payer_is_masked: result.callback.msisdn_is_masked,
									provider_recorded_at: result.callback.transaction_at,
								},
								[PaymentIntentStatus.SUCCEEDED],
							);
					const sameSettledPayment =
						sameTransaction ||
						(matchedStkId !== null &&
							stripPrefix(matchedStkId) === stripPrefix(paymentIntent.id));
					if (!sameSettledPayment) {
						return keepC2BPaymentUnmatched(
							ctx,
							result,
							invoice,
							existingReceipt,
						);
					}
					const verified = await storeVerifiedC2BReceipt(
						ctx,
						result,
						existingReceipt,
					);
					const claimed = await ctx.context.internalAdapter.claimPaymentReceipt(
						verified.id,
						paymentIntent.id,
					);
					if (
						claimed &&
						!stkReceiptNumber({
							provider_metadata: intentState.provider_metadata,
						})
					) {
						await ctx.context.internalAdapter.updatePaymentIntent(
							paymentIntent.id,
							{
								provider_metadata: {
									...existingProviderMetadata.parse(
										intentState.provider_metadata,
									),
									provider_receipt_number: claimed.provider_transaction_id,
								},
							},
						);
					}
					if (claimed) {
						await announceLinkedPaymentReceipt(ctx.context, claimed, {
							apiVersion: ctx.context.version,
							requestId: ctx.context.requestId,
						});
					}
					return {
						receipt: claimed ?? verified,
						paymentIntent,
						transaction: null,
						invoice,
						duplicate: Boolean(
							existingReceipt && !isUnverifiedPaymentReceipt(existingReceipt),
						),
						events: [],
						invoicePayment: null,
						balanceCredit: null,
						wakeRefunds: Boolean(claimed),
					};
				}

				if (
					paymentIntent.status === PaymentIntentStatus.CANCELED &&
					paymentIntent.metadata?.cancellation_reason ===
						"payment_superseded" &&
					paymentIntent.invoice_id &&
					result.match_step === "attempt_match_key"
				) {
					return creditC2BPaymentToBalance(
						ctx,
						result,
						{ customerId: paymentIntent.customer_id, invoice },
						existingReceipt,
						result.callback.normalized_msisdn ?? result.callback.msisdn,
						check,
					);
				}

				const supersededCheckout =
					paymentIntent.status === PaymentIntentStatus.CANCELED &&
					(await findSupersededCheckoutSessionForIntent(
						ctx.context.internalAdapter,
						paymentIntent,
					)) !== null;

				if (
					!C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES.includes(
						paymentIntent.status,
					) &&
					!supersededCheckout
				) {
					return keepC2BPaymentUnmatched(ctx, result, invoice, existingReceipt);
				}
				if (
					!isOnAmountStep(result.callback.transaction_amount, step) ||
					quantizeToAmountStep(paymentIntent.amount, step) !==
						result.callback.transaction_amount
				) {
					return result.match_step === "attempt_match_key"
						? reviewC2BPaymentAmount(ctx, result, invoice, existingReceipt)
						: keepC2BPaymentUnmatched(ctx, result, invoice, existingReceipt);
				}

				let receipt = existingReceipt;
				const duplicate = Boolean(receipt);
				if (!receipt) {
					receipt = await ctx.context.internalAdapter.createPaymentReceipt({
						...buildC2BReceiptInput(ctx.context.secret, result, ctx.body, {
							invoiceId: invoice?.id,
							paymentIntentId: paymentIntent.id,
						}),
						simulated: fromSimulator(ctx),
					});
				}

				const events: CoreEventInput[] = [];
				let paymentIntentSucceeded = false;
				let settledAttemptId: string | null = null;
				const settledMetadata = {
					...existingProviderMetadata.parse(intentState.provider_metadata),
					...c2bPaymentMetadata(result.callback),
					provider_receipt_number: result.callback.transaction_id,
				};
				const transitioned =
					await ctx.context.internalAdapter.updatePaymentIntentStatusIfCurrent(
						paymentIntent.id,
						supersededCheckout
							? [PaymentIntentStatus.CANCELED]
							: C2B_SUCCEEDABLE_PAYMENT_INTENT_STATUSES,
						{
							status: PaymentIntentStatus.SUCCEEDED,
							completed_at: new Date(result.callback.transaction_at * 1000),
						},
					);

				if (!transitioned) {
					const current =
						await ctx.context.internalAdapter.findPaymentIntentById(
							paymentIntent.id,
						);
					const currentState = current
						? await readIntentProviderState(
								ctx.context.internalAdapter,
								current.id,
							)
						: null;
					if (
						current?.status !== PaymentIntentStatus.SUCCEEDED ||
						currentState?.provider_transaction_id !==
							result.callback.transaction_id
					) {
						throw new ApiError(
							`Payment intent '${paymentIntent.id}' cannot be completed from its current state.`,
							"INVALID_PROVIDER_STATE_TRANSITION",
							409,
						);
					}
					paymentIntent = current;
				} else {
					const settledAttempt = targetAttemptId
						? await settleMatchedAttempt(
								ctx.context,
								transitioned,
								targetAttemptId,
								receipt.id,
								{ providerMetadata: settledMetadata },
							)
						: await settleUnsolicitedAttempt(
								ctx.context,
								transitioned,
								result.callback.transaction_id,
								receipt.id,
								{ providerMetadata: settledMetadata },
							);
					settledAttemptId = settledAttempt?.id ?? null;
					paymentIntent =
						(await ctx.context.internalAdapter.findPaymentIntentById(
							transitioned.id,
						)) ?? transitioned;
					paymentIntentSucceeded = true;
				}

				const succeededEvent =
					(): CreateEventInput<EventsEnum.PAYMENT_INTENT_SUCCEEDED> => ({
						type: EventsEnum.PAYMENT_INTENT_SUCCEEDED,
						data: { payment_intent: paymentIntent },
						object_type: "payment_intent",
						object_id: paymentIntent.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					});
				if (paymentIntentSucceeded) {
					events.push(succeededEvent());
				} else if (
					paymentIntent.status === PaymentIntentStatus.SUCCEEDED &&
					(
						await readIntentProviderState(
							ctx.context.internalAdapter,
							paymentIntent.id,
						)
					).provider_transaction_id === result.callback.transaction_id &&
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						generateEventIdempotencyKey(
							EventsEnum.PAYMENT_INTENT_SUCCEEDED,
							paymentIntent.id,
						),
					))
				) {
					events.push(succeededEvent());
				}

				let transaction =
					await ctx.context.internalAdapter.findTransactionByProviderReference(
						result.callback.transaction_id,
					);
				let transactionCreated = false;
				if (!transaction) {
					const transactionMetadata = invoice?.number
						? { invoice_number: invoice.number }
						: undefined;
					transaction = await ctx.context.internalAdapter.createTransaction({
						customer_id: paymentIntent.customer_id,
						payment_intent_id: paymentIntent.id,
						amount: result.callback.transaction_amount,
						currency: paymentIntent.currency,
						type: Transaction.PAYMENT,
						status: TransactionStatus.COMPLETED,
						provider: "DARAJA",
						provider_reference: result.callback.transaction_id,
						provider_metadata: c2bPaymentMetadata(result.callback),
						description: invoice
							? `Daraja payment for invoice ${invoice.number}`
							: (paymentIntent.description ??
								`Daraja payment ${result.callback.transaction_id}`),
						metadata: transactionMetadata,
					});
					transactionCreated = true;
				}
				if (
					transactionCreated ||
					!(await ctx.context.internalAdapter.findEventByIdempotencyKey(
						c2bTransactionCreatedEventKey(result.callback.transaction_id),
					))
				) {
					events.push({
						type: EventsEnum.TRANSACTION_CREATED,
						data: { transaction },
						object_type: "transaction",
						object_id: transaction.id,
						api_version: ctx.context.version,
						request_id: ctx.context.requestId,
						idempotency_key: c2bTransactionCreatedEventKey(
							result.callback.transaction_id,
						),
					});
				}

				const receiptUnverified = isUnverifiedPaymentReceipt(receipt);
				const expectedInvoiceId = invoice?.id ?? null;
				if (
					receiptUnverified ||
					(receipt.matched_invoice_id ?? null) !== expectedInvoiceId ||
					receipt.payment_intent_id !== paymentIntent.id ||
					receipt.transaction_record_id !== transaction.id
				) {
					const links = invoice
						? {
								matched_invoice_id: invoice.id,
								payment_intent_id: paymentIntent.id,
								transaction_record_id: transaction.id,
							}
						: {
								payment_intent_id: paymentIntent.id,
								transaction_record_id: transaction.id,
							};
					const verified = buildC2BReceiptInput(
						ctx.context.secret,
						result,
						ctx.body,
					);
					receipt = await ctx.context.internalAdapter.updatePaymentReceipt(
						receipt.id,
						receiptUnverified
							? {
									...links,
									...confirmedPayerFields(verified),
								}
							: links,
					);
				}

				const invoicePayment = await settleReceipt(ctx.context, {
					check,
					paymentIntent,
					captured: paymentIntentSucceeded,
					requestId: `c2b:${result.callback.transaction_id}`,
					receiptId: receipt.id,
					attemptId: settledAttemptId,
				});
				const currentInvoice =
					invoicePayment?.invoice ??
					(invoice
						? await ctx.context.internalAdapter.findInvoiceById(invoice.id)
						: null);

				return {
					receipt,
					paymentIntent,
					transaction,
					invoice: currentInvoice,
					duplicate,
					events,
					invoicePayment,
					balanceCredit: null,
				};
			},
			event: (confirmation) =>
				confirmation ? primaryC2BEvent(confirmation.events) : null,
			afterEvent: async ({ result: confirmation, event }) => {
				const primaryKey = event.idempotency_key;
				const events = confirmation?.events ?? [];
				for (const eventInput of events) {
					if (eventInput.idempotency_key === primaryKey) {
						continue;
					}
					await createEventIfMissing(ctx.context.internalAdapter, eventInput);
				}
			},
		});

	let change: Awaited<ReturnType<typeof runChange>>;
	try {
		change = await runChange();
	} catch (error) {
		if (!(error instanceof PaymentIntentLockOrderChanged)) throw error;
		change = await runChange();
	}

	if (change.result?.storedUnmatched) {
		await runPostCommitEffects(ctx, {
			event: change.event,
			scope: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
		});
	}
	return change.result;
};

const settleMatchedDarajaC2BPayment = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	paymentPhoneNumber: string,
	check: SettleCheck,
) => {
	const confirmOnce = () =>
		result.match_target === "payment_intent"
			? confirmMatchedDarajaPaymentIntentOnce(ctx, result, check)
			: confirmMatchedDarajaC2BPaymentOnce(
					ctx,
					result,
					paymentPhoneNumber,
					check,
				);
	const confirm = async () => {
		try {
			return await confirmOnce();
		} catch (error) {
			if (
				!isUniqueConstraintViolation(error) &&
				!(
					error instanceof ApiError &&
					error.errorCode === "INVALID_PROVIDER_STATE_TRANSITION"
				)
			) {
				throw error;
			}

			return confirmOnce();
		}
	};
	const settle = async () => {
		const confirmation = await confirm();

		if (!confirmation) {
			ctx.context.logger.error(
				"Daraja C2B payment has confirmations that name different accounts, amounts or payers; settled nothing for this confirmation",
				{
					code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
					transactionId: result.callback.transaction_id,
					billRefNumber: result.callback.bill_ref_number,
				},
			);
			return null;
		}

		if (confirmation.wakeRefunds && confirmation.paymentIntent) {
			await wakeRefundsAwaitingReceipt(
				ctx.context,
				confirmation.paymentIntent.id,
			);
		} else if (confirmation.balanceCredit) {
			const { events, application } = confirmation.balanceCredit;
			await runCustomerBalanceEffects(ctx.context, {
				events,
				applications: application ? [application] : [],
			});
		} else if (confirmation.invoicePayment) {
			await runInvoicePaymentEffects(
				ctx.context,
				confirmation.invoicePayment,
				DARAJA_PROVIDER_ACCOUNT_ID,
			);
		} else if (confirmation.paymentIntent) {
			await settleCheckoutForCheckoutIntent(
				ctx.context,
				ctx.context.internalAdapter,
				ctx.context.adapter,
				confirmation.paymentIntent,
				{
					apiVersion: ctx.context.version,
					requestId: `c2b:${result.callback.transaction_id}`,
					providerAccountId: DARAJA_PROVIDER_ACCOUNT_ID,
					provider: "DARAJA",
				},
			);
			await resumeAutomaticRefund(
				ctx.context,
				ctx.context.internalAdapter,
				confirmation.paymentIntent.id,
				DARAJA_PROVIDER_ACCOUNT_ID,
			);
		}
		if (
			confirmation.duplicate &&
			confirmation.paymentIntent === null &&
			confirmation.receipt.payment_intent_id
		) {
			const paidIntent =
				await ctx.context.internalAdapter.findPaymentIntentById(
					confirmation.receipt.payment_intent_id,
				);
			if (paidIntent?.status === PaymentIntentStatus.SUCCEEDED) {
				await settleCheckoutForCheckoutIntent(
					ctx.context,
					ctx.context.internalAdapter,
					ctx.context.adapter,
					paidIntent,
					{
						apiVersion: ctx.context.version,
						requestId: `c2b:${result.callback.transaction_id}`,
						providerAccountId: DARAJA_PROVIDER_ACCOUNT_ID,
						provider: "DARAJA",
					},
				);
			}
		}
		await schedulePaybillPromptChecks(
			ctx,
			confirmation.paymentIntent,
			result.callback.transaction_id,
		);
		return confirmation;
	};

	if (!result.invoice_id) {
		return settle();
	}
	const invoice = await ctx.context.internalAdapter.findInvoiceById(
		result.invoice_id,
	);
	return runWithClock(
		await resolveRowClock(
			ctx.context.internalAdapter,
			invoice?.test_clock_id ?? null,
		),
		settle,
	);
};

export const confirmMatchedDarajaC2BPayment = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	paymentPhoneNumber: string,
	check: SettleCheck,
) => {
	const clockOwner = result.invoice_id
		? await ctx.context.internalAdapter.findInvoiceById(result.invoice_id)
		: result.customer_id
			? await ctx.context.internalAdapter.findCustomerById(result.customer_id)
			: result.payment_intent_id
				? await ctx.context.internalAdapter.findPaymentIntentById(
						result.payment_intent_id,
					)
				: null;
	return runWithClock(
		await resolveRowClock(
			ctx.context.internalAdapter,
			clockOwner?.test_clock_id ?? null,
		),
		() => settleMatchedDarajaC2BPayment(ctx, result, paymentPhoneNumber, check),
	);
};

const unmatchedC2BReceiptEvent = (
	ctx: GenericEndpointContext,
	receipt: PaymentReceiptRecord,
): CreateEventInput<EventsEnum.PAYMENT_RECEIPT_UNMATCHED> => {
	const paymentReceipt = toPaymentReceiptResponse(
		receipt,
		{
			fundsBalance: false,
			customerId: null,
		},
		paymentLineOptionsFor(ctx.context.paymentRegistry),
	);
	return {
		type: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
		data: { payment_receipt: paymentReceipt },
		object_type: "payment_receipt",
		object_id: paymentReceipt.id,
		api_version: ctx.context.version,
		request_id: ctx.context.requestId,
		idempotency_key: generateEventIdempotencyKey(
			EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
			paymentReceipt.id,
		),
	};
};

const storeUnmatchedC2BReceipt = async (
	ctx: GenericEndpointContext,
	result: C2BProcessResult,
	body: unknown,
) => {
	try {
		const change = await atomicStateChange(
			ctx.context.adapter,
			ctx.context.internalAdapter,
			{
				execute: async () => {
					const receipt =
						await ctx.context.internalAdapter.createPaymentReceipt({
							...buildC2BReceiptInput(ctx.context.secret, result, body),
							simulated: fromSimulator(ctx),
						});
					return (await claimStkC2BReceipt(ctx, receipt)) ?? receipt;
				},
				event: (receipt) =>
					receipt.payment_intent_id
						? null
						: unmatchedC2BReceiptEvent(ctx, receipt),
			},
		);
		await runPostCommitEffects(ctx, {
			event: change.event,
			scope: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
		});
		if (change.result.payment_intent_id) {
			await wakeRefundsAwaitingReceipt(
				ctx.context,
				change.result.payment_intent_id,
			);
			return change.result;
		}
		const stored = change.result;
		const reclaimed = await runWithTransaction(
			ctx.context.adapter,
			async () => {
				const locked =
					await ctx.context.internalAdapter.lockPaymentReceiptByProviderTransactionId(
						"DARAJA",
						stored.provider_transaction_id,
					);
				return locked && isClaimableReceipt(locked)
					? claimStkC2BReceipt(ctx, locked)
					: null;
			},
			{ requireTransaction: true },
		);
		if (reclaimed?.payment_intent_id) {
			await wakeRefundsAwaitingReceipt(
				ctx.context,
				reclaimed.payment_intent_id,
			);
		}
		return reclaimed ?? stored;
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) {
			throw error;
		}
		return null;
	}
};

const resolveC2BPaymentPhoneNumber = async (
	internalAdapter: InternalAdapter,
	invoice: InvoiceResponse,
	callback: Pick<ParsedC2BCallback, "msisdn"> & { normalized_msisdn?: string },
) => {
	const customer = await internalAdapter.findCustomerById(invoice.customer_id);
	const invoicePaymentMethod = invoice.payment_method_id
		? await internalAdapter.findPaymentMethodPayer(invoice.payment_method_id)
		: null;
	const customerDefaultPaymentMethod = customer?.default_payment_method
		? await internalAdapter.findPaymentMethodPayer(
				customer.default_payment_method,
			)
		: null;

	return (
		callback.normalized_msisdn ??
		(invoicePaymentMethod?.payer?.type === "phone"
			? invoicePaymentMethod.payer.value
			: undefined) ??
		(customerDefaultPaymentMethod?.payer?.type === "phone"
			? customerDefaultPaymentMethod.payer.value
			: undefined) ??
		invoice.customer_phone ??
		customer?.phone_number ??
		callback.msisdn
	);
};

export const c2bConfirmationVerification = (): "pull" | "transaction_status" =>
	isDarajaPullConfigured() ? "pull" : "transaction_status";

export const settleC2BConfirmationBody = async (
	ctx: GenericEndpointContext,
	body: C2BCallbackBody,
	check: SettleCheck,
	confirmedPayerMsisdn?: string,
	matchOptions?: Omit<
		C2BConfirmationMatchOptions,
		"holdForVerification" | "confirmedPayerMsisdn"
	>,
): Promise<PulledRecoveryOutcome> => {
	assertConfirmedSettleCheck(check);
	const reviewed =
		await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			body.TransID,
		);
	if (reviewed?.status === "NEEDS_REVIEW") {
		ctx.context.logger.warn(
			"Daraja C2B payment was confirmed after its receipt moved to review; nothing is posted until an operator resolves the receipt",
			{
				code: "DARAJA_C2B_RECEIPT_IN_REVIEW",
				transactionId: body.TransID,
				reviewReason: reviewed.review_reason,
			},
		);
		return "unmatched";
	}
	const processed = await processC2BConfirmation(ctx.context, body, {
		...matchOptions,
		confirmedPayerMsisdn,
	});
	const result =
		confirmedPayerMsisdn && !processed.callback.normalized_msisdn
			? {
					...processed,
					callback: {
						...processed.callback,
						normalized_msisdn: confirmedPayerMsisdn,
					},
				}
			: processed;

	if (result.receipt_conflicting) {
		ctx.context.logger.error(
			"Daraja C2B payment has confirmations that name different accounts, amounts or payers; its receipt stays unmatched and this confirmation settled nothing",
			{
				code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
				transactionId: result.callback.transaction_id,
				billRefNumber: result.callback.bill_ref_number,
			},
		);
		return "duplicate";
	}

	if (
		result.matched &&
		(result.match_target === "payment_intent" ||
			result.invoice_id ||
			result.customer_id) &&
		!result.handled
	) {
		const invoice = result.invoice_id
			? await ctx.context.internalAdapter.findInvoiceById(result.invoice_id)
			: null;
		const confirmation = await confirmMatchedDarajaC2BPayment(
			{ ...ctx, body },
			result,
			invoice
				? await resolveC2BPaymentPhoneNumber(
						ctx.context.internalAdapter,
						invoice,
						result.callback,
					)
				: (result.callback.normalized_msisdn ?? result.callback.msisdn),
			check,
		);
		return !confirmation
			? "duplicate"
			: confirmation.storedUnmatched
				? "unmatched"
				: confirmation.duplicate &&
					  !confirmation.transaction &&
					  !confirmation.balanceCredit
					? "duplicate"
					: "recovered";
	}

	if (result.duplicate) {
		const receiptId = result.receipt_id;
		if (receiptId && result.receipt_unverified) {
			const change = await atomicStateChange(
				ctx.context.adapter,
				ctx.context.internalAdapter,
				{
					execute: async () => {
						const verified =
							await ctx.context.internalAdapter.updatePaymentReceiptUnderLock(
								receiptId,
								(current) =>
									isConflictingC2BReceipt(current) ||
									current.status === "NEEDS_REVIEW" ||
									!isUnverifiedPaymentReceipt(current)
										? null
										: {
												...confirmedPayerFields(
													buildC2BReceiptInput(
														ctx.context.secret,
														result,
														body,
													),
												),
											},
							);
						return verified &&
							!verified.matched_invoice_id &&
							!verified.payment_intent_id
							? ((await claimStkC2BReceipt(ctx, verified)) ?? verified)
							: verified;
					},
					event: (receipt) =>
						receipt && !receipt.matched_invoice_id && !receipt.payment_intent_id
							? unmatchedC2BReceiptEvent(ctx, receipt)
							: null,
				},
			);
			await runPostCommitEffects(ctx, {
				event: change.event,
				scope: EventsEnum.PAYMENT_RECEIPT_UNMATCHED,
			});
		} else if (receiptId && !result.invoice_id && !result.payment_intent_id) {
			const stored =
				await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					result.callback.transaction_id,
				);
			if (stored && isClaimableReceipt(stored)) {
				await claimStkC2BReceipt(ctx, stored);
			}
		}
		const settledReceipt =
			await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				"DARAJA",
				result.callback.transaction_id,
			);
		if (settledReceipt?.payment_intent_id) {
			await wakeRefundsAwaitingReceipt(
				ctx.context,
				settledReceipt.payment_intent_id,
			);
		}
		const settledIntent = settledReceipt?.payment_intent_id
			? await ctx.context.internalAdapter.findPaymentIntentById(
					settledReceipt.payment_intent_id,
				)
			: null;
		if (settledIntent?.status === PaymentIntentStatus.SUCCEEDED) {
			await settleCheckoutForCheckoutIntent(
				ctx.context,
				ctx.context.internalAdapter,
				ctx.context.adapter,
				settledIntent,
				{
					apiVersion: ctx.context.version,
					requestId: `c2b:${result.callback.transaction_id}`,
					providerAccountId: DARAJA_PROVIDER_ACCOUNT_ID,
					provider: "DARAJA",
				},
			);
		}
		await schedulePaybillPromptChecks(
			ctx,
			settledIntent,
			result.callback.transaction_id,
		);
		return "duplicate";
	}

	const stored = await storeUnmatchedC2BReceipt(ctx, result, body);
	return !stored
		? "duplicate"
		: stored.payment_intent_id
			? "recovered"
			: "unmatched";
};

const unverifiedC2BMarkerSchema = z.object({ reason: z.string() });

const relabelUnverifiedC2BReceipt = async (
	ctx: GenericEndpointContext,
	transactionId: string,
	reason: UnverifiedC2BReason,
	confirmations: C2BConflictEvidence[],
) => {
	const receipt =
		await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			transactionId,
		);
	if (!receipt) return;
	await ctx.context.internalAdapter.updatePaymentReceiptUnderLock(
		receipt.id,
		(current) => {
			const marker = unverifiedC2BMarkerSchema.safeParse(
				current.raw_payload.verification,
			);
			const write =
				reason === "conflicting_confirmations"
					? shouldWriteC2BConflictMarker(current, confirmations)
					: !isConflictingC2BReceipt(current) &&
						!current.matched_invoice_id &&
						marker.success &&
						marker.data.reason !== reason;
			return write
				? {
						raw_payload: {
							...current.raw_payload,
							verification: c2bVerificationMarker(reason, confirmations),
						},
					}
				: null;
		},
	);
};

const recordUnverifiedC2BConfirmationWithReceipt = async (
	ctx: GenericEndpointContext,
	body: C2BCallbackBody,
	reason: UnverifiedC2BReason,
	confirmations: C2BConflictEvidence[] = [],
): Promise<{
	status: "stored" | "duplicate";
	receipt: PaymentReceiptRecord | null;
}> => {
	const result = await processC2BConfirmation(ctx.context, body, {
		holdForVerification: true,
	});
	const receipt = buildC2BReceiptInput(ctx.context.secret, result, body);
	try {
		const change = await atomicStateChange(
			ctx.context.adapter,
			ctx.context.internalAdapter,
			{
				execute: () =>
					ctx.context.internalAdapter.createPaymentReceipt({
						...receipt,
						raw_payload: {
							...receipt.raw_payload,
							verification: c2bVerificationMarker(reason, confirmations),
						},
					}),
				event: () => null,
			},
		);
		return { status: "stored", receipt: change.result };
	} catch (error) {
		if (!isUniqueConstraintViolation(error)) {
			throw error;
		}
		await relabelUnverifiedC2BReceipt(ctx, body.TransID, reason, confirmations);
		const existing =
			await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				"DARAJA",
				body.TransID,
			);
		return { status: "duplicate", receipt: existing };
	}
};

export const recordUnverifiedC2BConfirmation = async (
	ctx: GenericEndpointContext,
	body: C2BCallbackBody,
	reason: UnverifiedC2BReason,
	confirmations: C2BConflictEvidence[] = [],
): Promise<"stored" | "duplicate"> => {
	const outcome = await recordUnverifiedC2BConfirmationWithReceipt(
		ctx,
		body,
		reason,
		confirmations,
	);
	return outcome.status;
};

export const isC2BReceiptSettled = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentReceiptByProviderTransactionId"
	>,
	transactionId: string,
): Promise<boolean> => {
	const receipt =
		await internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			transactionId,
		);
	return Boolean(receipt && isReceiptSettled(receipt));
};

export const recoverPulledC2BTransaction = (
	ctx: GenericEndpointContext,
	pull: ParsedPullTransaction,
): Promise<PulledRecoveryOutcome> =>
	settleC2BConfirmationBody(
		ctx,
		buildC2BConfirmationFromPull(pull),
		foldSettleChecks([{ source: "pull", outcome: "confirmed" }]),
	);

const scheduleUnverifiedReceiptReview = async (
	ctx: GenericEndpointContext,
	queues: InternalQueues,
	transactionId: string,
	confirmation: ProtectedC2BConfirmation,
) => {
	const existing =
		await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			transactionId,
		);
	const receiptId = existing?.id ?? transactionId;
	return enqueueReceiptVerifyJob(
		queues,
		{
			receipt_id: receiptId,
			attempt: UNVERIFIED_REVIEW_ATTEMPT,
			flow: "UNSOLICITED",
			network: existing?.network,
		},
		{ delay: FINAL_CHECK_AT_MS },
	);
};

export const settleHeldC2BConfirmation = async (
	ctx: GenericEndpointContext,
	queues: InternalQueues,
	held: C2BHeldConfirmationJobData,
): Promise<PulledRecoveryOutcome | "verifying"> => {
	const body = restoreC2BConfirmation(
		held.confirmation,
		ctx.context.secret,
		ctx.context.logger,
	);
	const callback = parseC2BCallbackBody(body);
	if (callback.business_short_code !== darajaPaybillShortCode()) {
		await recordCallbackOutcome(ctx.context, held.provider_callback_id, {
			...(await receiptLinks(ctx.context, "DARAJA", held.transaction_id)),
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: "short_code_mismatch",
		});
		return "unmatched";
	}
	const receipt =
		await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			"DARAJA",
			held.transaction_id,
		);
	if (receipt && isConflictingC2BReceipt(receipt)) {
		await recordCallbackOutcome(ctx.context, held.provider_callback_id, {
			...(await receiptLinks(ctx.context, "DARAJA", held.transaction_id)),
			outcome: ProviderCallbackOutcome.REFUSED,
			outcome_code: "conflicting_confirmations",
		});
		return "duplicate";
	}
	const ensureReceiptId = async (): Promise<string> => {
		if (receipt) return receipt.id;
		const recorded = await recordUnverifiedC2BConfirmationWithReceipt(
			ctx,
			body,
			"no_transaction_status_result",
		);
		return recorded.receipt?.id ?? held.transaction_id;
	};
	if (
		c2bConfirmationVerification() === "pull" &&
		!isBeyondPullLookback(callback.transaction_time, now().getTime())
	) {
		await enqueueReceiptVerifyJob(queues, {
			receipt_id: await ensureReceiptId(),
			attempt: 0,
			flow: "UNSOLICITED",
			network: receipt?.network,
		});
		return "verifying";
	}
	if (isDarajaTransactionStatusConfigured()) {
		await enqueueReceiptVerifyJob(
			queues,
			{
				receipt_id: await ensureReceiptId(),
				attempt: 1,
				flow: "UNSOLICITED",
				network: receipt?.network,
			},
			{ delay: C2B_STATUS_QUERY_AT_MS[1] },
		);
		return "verifying";
	}
	await recordUnverifiedC2BConfirmation(ctx, body, "verification_unavailable");
	await scheduleUnverifiedReceiptReview(
		ctx,
		queues,
		held.transaction_id,
		held.confirmation,
	);
	await recordCallbackOutcome(ctx.context, held.provider_callback_id, {
		...(await receiptLinks(ctx.context, "DARAJA", held.transaction_id)),
		outcome: ProviderCallbackOutcome.UNMATCHED,
		outcome_code: "verification_unavailable",
	});
	return "unmatched";
};

export const receiveDarajaC2BValidation = () =>
	createPaymentEndpoint(
		"/providers/daraja/c2b/validation",
		{
			method: "POST",
			operationId: "receiveDarajaC2BValidation",
			use: [requestIdMiddleware],
			disableBody: true,
			metadata: {
				public: true,
				hideFromReference: true,
				inbound: true,
				openapi: openapi({
					summary: "Validate a Daraja C2B payment",
					tags: ["Providers"],
					description: "Receive Daraja C2B validation callbacks.",
					responses: {
						"200": {
							description: "Validation processed successfully",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid request body",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_JSON",
									]),
								},
							},
						},
						"403": {
							description: "Forbidden callback source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CALLBACK_SOURCE_IP_FORBIDDEN",
										"CALLBACK_SOURCE_IP_MISSING",
									]),
								},
							},
						},
						"429": {
							description: "Too many rejected callbacks from this source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("rate_limit_error", [
										"CALLBACK_RATE_LIMITED",
									]),
								},
							},
						},
						"500": internalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const clientIp = getCallbackSourceIp(ctx.request, ctx.context.options);
			try {
				return await receiveInbound(
					ctx.context,
					ctx.request,
					"/providers/daraja/c2b/validation",
					async ({ request }) => {
						const body: unknown = JSON.parse(
							new TextDecoder().decode(request.body),
						);
						const providerLog = createProviderLog({
							provider: {
								provider: "DARAJA",
								callbackType: "c2b.validation",
							},
							request: {
								requestId: ctx.context.requestId ?? null,
								method: ctx.request?.method ?? null,
								route: "/providers/daraja/c2b/validation",
								userAgent: ctx.request?.headers.get("user-agent") ?? null,
								ip: clientIp,
							},
						});

						emitEvent(ctx.context, {
							type: `${"DARAJA".toLowerCase()}.c2b.validation.received`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "c2b.validation.received",
								resource: {
									provider: "DARAJA",
								},
								request: {
									requestId: ctx.context.requestId ?? null,
									method: ctx.request?.method ?? null,
									route: "/providers/daraja/c2b/validation",
									statusCode: 200,
									durationMs: getDurationMs(startedAt),
									userAgent: ctx.request?.headers.get("user-agent") ?? null,
								},
								related: {
									clientIp,
								},
							}),
						});

						const result = await processC2BValidation(ctx.context, body);
						providerLog.set({
							outcome:
								String(result.validation_response.ResultCode) === "0"
									? "success"
									: "ignored",
							details: {
								validation_enabled: result.validation_enabled,
								result_code: result.validation_response.ResultCode,
								result_desc: result.validation_response.ResultDesc,
							},
						});

						emitEvent(ctx.context, {
							type: `${"DARAJA".toLowerCase()}.c2b.validation.processed`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "c2b.validation.processed",
								resource: {
									provider: "DARAJA",
								},
								request: {
									requestId: ctx.context.requestId ?? null,
									method: ctx.request?.method ?? null,
									route: "/providers/daraja/c2b/validation",
									statusCode: 200,
									durationMs: getDurationMs(startedAt),
									userAgent: ctx.request?.headers.get("user-agent") ?? null,
								},
								related: {
									clientIp,
								},
								details: result,
							}),
						});
						providerLog.info("Daraja C2B validation processed", {
							request: {
								statusCode: 200,
								durationMs: getDurationMs(startedAt),
							},
						});

						return {
							outcome: c2bValidationOutcome(
								result.callback,
								result.validation_response,
							),
							response: jsonInboundResponse(result.validation_response),
						};
					},
				);
			} catch (error) {
				const providerLog = createProviderLog({
					provider: {
						provider: "DARAJA",
						callbackType: "c2b.validation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/validation",
						statusCode:
							error instanceof ApiError ? Number(error.statusCode) : 500,
						durationMs: getDurationMs(startedAt),
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
					},
					outcome: "failed",
					error: getErrorMeta(error),
				});
				providerLog.error(error instanceof Error ? error : String(error));
				emitEvent(ctx.context, {
					type: `${"DARAJA".toLowerCase()}.c2b.validation.failed`,
					data: buildEventData({
						domain: "DARAJA".toLowerCase(),
						action: "c2b.validation.failed",
						outcome: "failed",
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/validation",
							statusCode:
								error instanceof ApiError ? Number(error.statusCode) : 500,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
					}),
				});
				throw error;
			}
		},
	);

export const receiveDarajaC2BConfirmation = () =>
	createPaymentEndpoint(
		"/providers/daraja/c2b/confirmation",
		{
			method: "POST",
			operationId: "receiveDarajaC2BConfirmation",
			use: [requestIdMiddleware],
			disableBody: true,
			metadata: {
				public: true,
				hideFromReference: true,
				inbound: true,
				openapi: openapi({
					summary: "Confirm a Daraja C2B payment",
					tags: ["Providers"],
					description: "Receive Daraja C2B confirmation callbacks.",
					responses: {
						"200": {
							description: "Confirmation processed successfully",
							headers: { ...commonHeaders },
						},
						"400": {
							description: "Invalid callback payload",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_JSON",
										"C2B_CONFIRMATION_INVOICE_MISSING",
									]),
								},
							},
						},
						"403": {
							description: "Forbidden callback source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CALLBACK_SOURCE_IP_FORBIDDEN",
										"CALLBACK_SOURCE_IP_MISSING",
									]),
								},
							},
						},
						"404": {
							description: "Customer or invoice not found",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"CUSTOMER_NOT_FOUND",
										"INVOICE_NOT_FOUND",
									]),
								},
							},
						},
						"409": {
							description:
								"The payment intent cannot be completed from its current state",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("invalid_request_error", [
										"INVALID_PROVIDER_STATE_TRANSITION",
									]),
								},
							},
						},
						"429": {
							description: "Too many rejected callbacks from this source",
							headers: { ...commonHeaders },
							content: {
								"application/json": {
									schema: errorSchema("rate_limit_error", [
										"CALLBACK_RATE_LIMITED",
									]),
								},
							},
						},
						"500": transactionalInternalErrorResponse,
						"503": serviceUnavailableResponse,
					},
				}),
			},
		},
		async (ctx) => {
			const startedAt = realClock.now().getTime();
			const clientIp = getCallbackSourceIp(ctx.request, ctx.context.options);
			try {
				return await receiveInbound(
					ctx.context,
					ctx.request,
					"/providers/daraja/c2b/confirmation",
					async ({ request, log }) => {
						const body: unknown = JSON.parse(
							new TextDecoder().decode(request.body),
						);
						const call = { ...ctx, body };
						const providerCallbackField = log.id
							? { provider_callback_id: log.id }
							: {};
						const providerLog = createProviderLog({
							provider: {
								provider: "DARAJA",
								callbackType: "c2b.confirmation",
							},
							request: {
								requestId: ctx.context.requestId ?? null,
								method: ctx.request?.method ?? null,
								route: "/providers/daraja/c2b/confirmation",
								userAgent: ctx.request?.headers.get("user-agent") ?? null,
								ip: clientIp,
							},
						});

						emitEvent(ctx.context, {
							type: `${"DARAJA".toLowerCase()}.c2b.confirmation.received`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "c2b.confirmation.received",
								resource: {
									provider: "DARAJA",
								},
								request: {
									requestId: ctx.context.requestId ?? null,
									method: ctx.request?.method ?? null,
									route: "/providers/daraja/c2b/confirmation",
									statusCode: 200,
									durationMs: getDurationMs(startedAt),
									userAgent: ctx.request?.headers.get("user-agent") ?? null,
								},
								related: {
									clientIp,
								},
							}),
						});

						const simulated = fromSimulator(call);
						const held =
							!simulated && !ctx.context.paymentRegistry.has("DARAJA");
						const verifyWithPull =
							!simulated && c2bConfirmationVerification() === "pull";
						const result = await processC2BConfirmation(ctx.context, body, {
							holdForVerification: !simulated,
						});
						providerLog.set({
							provider: {
								providerTransactionId: result.callback.transaction_id,
							},
							payment: {
								invoiceId: result.invoice_id ?? null,
								paymentIntentId: result.payment_intent_id ?? null,
							},
							outcome: result.duplicate
								? "duplicate"
								: result.matched
									? "success"
									: "ignored",
							details: {
								matched: result.matched,
								duplicate: result.duplicate,
								handled: result.handled,
								rejection: result.rejection ?? null,
								pending_verification: result.pending_verification ?? false,
							},
						});
						const confirmationFields = {
							kind: "c2b_confirmation" as const,
							provider_reference: result.callback.transaction_id,
							receipt_number: result.callback.transaction_id,
							amount: result.callback.transaction_amount,
						};
						let callbackOutcome: CallbackLogOutcome = {
							...confirmationFields,
							outcome: ProviderCallbackOutcome.RECEIVED,
						};

						if (result.rejection) {
							callbackOutcome = {
								...confirmationFields,
								outcome: ProviderCallbackOutcome.REFUSED,
								outcome_code: result.rejection,
							};
							providerLog.warn(
								"Daraja C2B confirmation names a different BusinessShortCode; settled nothing",
								{
									details: {
										business_short_code: result.callback.business_short_code,
									},
								},
							);
						} else if (held) {
							const confirmation = c2bCallbackSchema.parse(body);
							const stored = await recordUnverifiedC2BConfirmation(
								call,
								confirmation,
								"provider_inactive",
							);
							const receipt =
								await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
									"DARAJA",
									result.callback.transaction_id,
								);
							const first =
								stored === "duplicate" &&
								receipt &&
								isUnverifiedPaymentReceipt(receipt)
									? receiptC2BConfirmationBinding(receipt, ctx.context.secret)
									: null;
							const current = storedC2BBinding(
								result.callback,
								ctx.context.secret,
							);
							const queues = ctx.context.internalQueues;
							if (
								receipt &&
								first &&
								!sameC2BConfirmationBinding(first, current)
							) {
								const locked =
									(await markC2BReceiptConflicting(
										ctx.context.internalAdapter,
										receipt.id,
										[c2bConflictEvidence(first), c2bConflictEvidence(current)],
									)) ?? receipt;
								callbackOutcome = {
									...confirmationFields,
									outcome: ProviderCallbackOutcome.REFUSED,
									outcome_code: "conflicting_confirmations",
									payment_receipt_id: locked.id,
									payment_intent_id: locked.payment_intent_id ?? undefined,
								};
								providerLog.error(
									"Daraja C2B confirmation arrived while the provider is inactive and names a different account, amount or payer than an earlier confirmation with the same TransID; settling neither and marking the unmatched receipt conflicting_confirmations",
									{
										details: {
											code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
											bill_ref_number: result.callback.bill_ref_number,
										},
									},
								);
							} else {
								if (queues && receipt && !isReceiptSettled(receipt)) {
									await enqueueReceiptVerifyJob(queues, {
										receipt_id: receipt.id,
										attempt: 0,
										flow: "UNSOLICITED",
										network: receipt.network,
									});
								}
								callbackOutcome = {
									...confirmationFields,
									...(stored === "duplicate"
										? { outcome: ProviderCallbackOutcome.DUPLICATE }
										: {
												outcome: ProviderCallbackOutcome.RECEIVED,
												outcome_code: "provider_inactive",
											}),
									payment_receipt_id: receipt?.id,
									payment_intent_id: receipt?.payment_intent_id ?? undefined,
								};
								providerLog.warn(
									queues
										? "Daraja C2B confirmation arrived while the provider is inactive; its receipt is stored unmatched and settles once the provider is active"
										: "Daraja C2B confirmation arrived while the provider is inactive and no queue is configured; its receipt stays unmatched",
									{ details: { code: "DARAJA_C2B_PROVIDER_INACTIVE" } },
								);
							}
						} else if (result.pending_verification) {
							if (verifyWithPull && !ctx.context.internalQueues) {
								providerLog.warn(
									"Daraja C2B confirmation awaits Pull verification but no queue is configured; only the Pull sweep can settle it",
								);
							} else if (verifyWithPull && ctx.context.internalQueues) {
								let pullReceipt = ctx.context.adapter
									? await ctx.context.internalAdapter
											.findPaymentReceiptByProviderTransactionId(
												"DARAJA",
												result.callback.transaction_id,
											)
											.catch(() => null)
									: null;
								if (!pullReceipt && ctx.context.adapter) {
									const recorded =
										await recordUnverifiedC2BConfirmationWithReceipt(
											call,
											c2bCallbackSchema.parse(body),
											"no_transaction_status_result",
										).catch(() => null);
									pullReceipt = recorded?.receipt ?? null;
								}
								const queuedVerification = await enqueueReceiptVerifyJob(
									ctx.context.internalQueues,
									{
										receipt_id:
											pullReceipt?.id ?? result.callback.transaction_id,
										attempt: 0,
										flow: "UNSOLICITED",
										network: pullReceipt?.network,
									},
								);
								await recordRepeatedDelivery(
									ctx.context,
									ctx.context.internalQueues.payment,
									queuedVerification.id,
									log.id,
								);
							} else if (
								ctx.context.internalQueues &&
								isDarajaTransactionStatusConfigured()
							) {
								const binding = await recordC2BConfirmationBinding(
									ctx.context.options.redis,
									ctx.context.secret,
									result.callback,
								);
								const receipt =
									binding.kind === "unavailable"
										? null
										: await ctx.context.internalAdapter.findPaymentReceiptByProviderTransactionId(
												"DARAJA",
												result.callback.transaction_id,
											);
								const current = storedC2BBinding(
									result.callback,
									ctx.context.secret,
								);
								const stored = receipt
									? receiptC2BConfirmationBinding(receipt, ctx.context.secret)
									: null;
								const first =
									binding.kind === "conflict"
										? binding.first
										: stored && !sameC2BConfirmationBinding(stored, current)
											? c2bConflictEvidence(stored)
											: null;
								const conflictDetails = {
									details: {
										code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
										bill_ref_number: result.callback.bill_ref_number,
										matched_invoice_id: receipt?.matched_invoice_id ?? null,
									},
								};
								if (binding.kind === "unavailable") {
									const stored = await recordUnverifiedC2BConfirmation(
										call,
										c2bCallbackSchema.parse(body),
										"verification_unavailable",
									);
									await scheduleUnverifiedReceiptReview(
										call,
										ctx.context.internalQueues,
										result.callback.transaction_id,
										protectC2BConfirmation(
											c2bCallbackSchema.parse(body),
											ctx.context.secret,
										),
									);
									callbackOutcome =
										stored === "duplicate"
											? {
													...confirmationFields,
													outcome: ProviderCallbackOutcome.DUPLICATE,
												}
											: {
													...confirmationFields,
													outcome: ProviderCallbackOutcome.UNMATCHED,
													outcome_code: "verification_unavailable",
													...(await receiptLinks(
														ctx.context,
														"DARAJA",
														result.callback.transaction_id,
													)),
												};
									providerLog.warn(
										"Daraja C2B confirmation cannot be verified: the Redis client cannot record its TransID binding atomically; stored as an unmatched receipt",
										{
											details: {
												code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
											},
										},
									);
								} else if (!first && !isConflictingC2BReceipt(receipt)) {
									const alreadySettled = Boolean(
										receipt && isReceiptSettled(receipt),
									);
									if (receipt && alreadySettled) {
										callbackOutcome = {
											...confirmationFields,
											outcome: ProviderCallbackOutcome.DUPLICATE,
											payment_receipt_id: receipt.id,
											payment_intent_id: receipt.payment_intent_id ?? undefined,
										};
									}
									let targetReceipt = receipt;
									if (!targetReceipt) {
										const recorded =
											await recordUnverifiedC2BConfirmationWithReceipt(
												call,
												c2bCallbackSchema.parse(body),
												"no_transaction_status_result",
											);
										targetReceipt = recorded.receipt;
									}
									const queuedStatusCheck = await enqueueReceiptVerifyJob(
										ctx.context.internalQueues,
										{
											receipt_id:
												targetReceipt?.id ?? result.callback.transaction_id,
											attempt: 1,
											flow: "UNSOLICITED",
											network: targetReceipt?.network,
										},
										{ delay: C2B_STATUS_QUERY_AT_MS[1] },
									);
									await recordRepeatedDelivery(
										ctx.context,
										ctx.context.internalQueues.payment,
										queuedStatusCheck.id,
										alreadySettled ? undefined : log.id,
									);
								} else if (!first) {
									callbackOutcome = {
										...confirmationFields,
										outcome: ProviderCallbackOutcome.REFUSED,
										outcome_code: "conflicting_confirmations",
										payment_receipt_id: receipt?.id,
									};
									providerLog.error(
										"Daraja C2B confirmation arrived for a TransID whose receipt is already marked conflicting_confirmations; settled nothing",
										conflictDetails,
									);
								} else if (!receipt) {
									await recordUnverifiedC2BConfirmation(
										call,
										c2bCallbackSchema.parse(body),
										"conflicting_confirmations",
										[first, c2bConflictEvidence(current)],
									);
									callbackOutcome = {
										...confirmationFields,
										outcome: ProviderCallbackOutcome.UNMATCHED,
										outcome_code: "conflicting_confirmations",
										...(await receiptLinks(
											ctx.context,
											"DARAJA",
											result.callback.transaction_id,
										)),
									};
									providerLog.error(
										"Daraja C2B confirmation names a different account, amount or payer than an earlier confirmation with the same TransID; settling neither and storing the receipt unmatched with reason conflicting_confirmations and both confirmations",
										conflictDetails,
									);
								} else {
									const locked =
										(await markC2BReceiptConflicting(
											ctx.context.internalAdapter,
											receipt.id,
											[first, c2bConflictEvidence(current)],
										)) ?? receipt;
									callbackOutcome = {
										...confirmationFields,
										outcome: ProviderCallbackOutcome.REFUSED,
										outcome_code: "conflicting_confirmations",
										payment_receipt_id: locked.id,
										payment_intent_id: locked.payment_intent_id ?? undefined,
									};
									providerLog.error(
										locked.matched_invoice_id
											? "Daraja C2B confirmation names a different account, amount or payer than an earlier confirmation with the same TransID; the payment already paid an invoice from the first confirmation, this confirmation was ignored and the receipt is flagged conflicting_confirmations"
											: locked.payment_intent_id
												? "Daraja C2B confirmation names a different account, amount or payer than an earlier confirmation with the same TransID; the payment was already recorded from the first confirmation by the receipt's payment intent, this confirmation was ignored and the receipt is flagged conflicting_confirmations"
												: !isUnverifiedPaymentReceipt(locked)
													? "Daraja C2B confirmation names a different account, amount or payer than an earlier confirmation with the same TransID; the payment was verified from the first confirmation but never matched an invoice, so its receipt is now marked conflicting_confirmations and stays unmatched"
													: "Daraja C2B confirmation names a different account, amount or payer than an earlier confirmation with the same TransID; settling neither and marking the unmatched receipt conflicting_confirmations",
										conflictDetails,
									);
								}
							} else {
								const stored = await recordUnverifiedC2BConfirmation(
									call,
									c2bCallbackSchema.parse(body),
									"verification_unavailable",
								);
								if (ctx.context.internalQueues) {
									await scheduleUnverifiedReceiptReview(
										call,
										ctx.context.internalQueues,
										result.callback.transaction_id,
										protectC2BConfirmation(
											c2bCallbackSchema.parse(body),
											ctx.context.secret,
										),
									);
								}
								callbackOutcome =
									stored === "duplicate"
										? {
												...confirmationFields,
												outcome: ProviderCallbackOutcome.DUPLICATE,
											}
										: {
												...confirmationFields,
												outcome: ProviderCallbackOutcome.UNMATCHED,
												outcome_code: "verification_unavailable",
												...(await receiptLinks(
													ctx.context,
													"DARAJA",
													result.callback.transaction_id,
												)),
											};
								ctx.context.logger.warn(
									"Daraja C2B confirmation cannot be verified: neither Pull nor the Transaction Status initiator is configured; stored as an unmatched receipt",
									{
										code: "DARAJA_C2B_VERIFICATION_UNAVAILABLE",
										transactionId: result.callback.transaction_id,
									},
								);
							}
						} else if (
							simulated &&
							result.matched &&
							(result.match_target === "payment_intent" ||
								result.invoice_id ||
								result.customer_id)
						) {
							const invoice = result.invoice_id
								? await ctx.context.internalAdapter.findInvoiceById(
										result.invoice_id,
									)
								: null;

							if (result.invoice_id && !invoice) {
								throw new ApiError(
									`No invoice found with id: '${result.invoice_id}'`,
									"INVOICE_NOT_FOUND",
									404,
								);
							}

							const paymentPhoneNumber = invoice
								? await resolveC2BPaymentPhoneNumber(
										ctx.context.internalAdapter,
										invoice,
										result.callback,
									)
								: (result.callback.normalized_msisdn ?? result.callback.msisdn);

							if (paymentPhoneNumber) {
								const confirmation = await confirmMatchedDarajaC2BPayment(
									call,
									result,
									paymentPhoneNumber,
									foldSettleChecks([
										{ source: "simulator", outcome: "confirmed" },
									]),
								);
								if (!confirmation) {
									callbackOutcome = {
										...confirmationFields,
										outcome: ProviderCallbackOutcome.REFUSED,
										outcome_code: "conflicting_confirmations",
									};
								} else if (confirmation.storedUnmatched) {
									callbackOutcome = {
										...confirmationFields,
										outcome: ProviderCallbackOutcome.UNMATCHED,
										payment_receipt_id: confirmation.receipt.id,
										payment_intent_id:
											confirmation.receipt.payment_intent_id ?? undefined,
									};
								} else {
									callbackOutcome = {
										...confirmationFields,
										outcome: confirmation.duplicate
											? ProviderCallbackOutcome.DUPLICATE
											: ProviderCallbackOutcome.PROCESSED,
										payment_receipt_id: confirmation.receipt.id,
										payment_intent_id:
											confirmation.paymentIntent?.id ??
											result.payment_intent_id,
									};
								}
							} else {
								callbackOutcome = {
									...confirmationFields,
									outcome: ProviderCallbackOutcome.UNMATCHED,
									outcome_code: "payer_phone_missing",
								};
							}
						} else if (!result.duplicate) {
							const stored = await storeUnmatchedC2BReceipt(call, result, body);
							callbackOutcome = {
								...confirmationFields,
								outcome: !stored
									? ProviderCallbackOutcome.DUPLICATE
									: stored.payment_intent_id
										? ProviderCallbackOutcome.PROCESSED
										: ProviderCallbackOutcome.UNMATCHED,
								payment_receipt_id: stored?.id,
								payment_intent_id: stored?.payment_intent_id ?? undefined,
							};
						} else {
							callbackOutcome = {
								...confirmationFields,
								outcome: ProviderCallbackOutcome.DUPLICATE,
								payment_receipt_id: result.receipt_id,
								payment_intent_id: result.payment_intent_id,
							};
						}

						emitEvent(ctx.context, {
							type: `${"DARAJA".toLowerCase()}.c2b.confirmation.processed`,
							data: buildEventData({
								domain: "DARAJA".toLowerCase(),
								action: "c2b.confirmation.processed",
								resource: {
									provider: "DARAJA",
								},
								request: {
									requestId: ctx.context.requestId ?? null,
									method: ctx.request?.method ?? null,
									route: "/providers/daraja/c2b/confirmation",
									statusCode: 200,
									durationMs: getDurationMs(startedAt),
									userAgent: ctx.request?.headers.get("user-agent") ?? null,
								},
								related: {
									clientIp,
								},
								details: result,
							}),
						});
						providerLog.info("Daraja C2B confirmation processed", {
							request: {
								statusCode: 200,
								durationMs: getDurationMs(startedAt),
							},
						});

						return { outcome: callbackOutcome };
					},
				);
			} catch (error) {
				const providerLog = createProviderLog({
					provider: {
						provider: "DARAJA",
						callbackType: "c2b.confirmation",
					},
					request: {
						requestId: ctx.context.requestId ?? null,
						method: ctx.request?.method ?? null,
						route: "/providers/daraja/c2b/confirmation",
						statusCode:
							error instanceof ApiError ? Number(error.statusCode) : 500,
						durationMs: getDurationMs(startedAt),
						userAgent: ctx.request?.headers.get("user-agent") ?? null,
					},
					outcome: "failed",
					error: getErrorMeta(error),
				});
				providerLog.error(error instanceof Error ? error : String(error));
				emitEvent(ctx.context, {
					type: `${"DARAJA".toLowerCase()}.c2b.confirmation.failed`,
					data: buildEventData({
						domain: "DARAJA".toLowerCase(),
						action: "c2b.confirmation.failed",
						outcome: "failed",
						request: {
							requestId: ctx.context.requestId ?? null,
							method: ctx.request?.method ?? null,
							route: "/providers/daraja/c2b/confirmation",
							statusCode:
								error instanceof ApiError ? Number(error.statusCode) : 500,
							durationMs: getDurationMs(startedAt),
							userAgent: ctx.request?.headers.get("user-agent") ?? null,
						},
					}),
				});
				throw error;
			}
		},
	);
