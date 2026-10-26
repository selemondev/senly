import {
	InvoiceStatus,
	PaymentProviders,
	TransactionStatus,
} from "@senly/shared";

import { realClock } from "@/core/context/clock";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import {
	minorUnitsToShillings,
	quantizeToShillingMinorUnits,
} from "@/core/payments/money-scale";
import {
	enqueuePaymentCallback,
	enqueueRefundResult,
} from "@/core/queue/queues/jobs";
import type { PaymentContext } from "@/core/types/context";

import {
	hashProviderPayload,
	serializeProviderPayload,
} from "../provider-events";
import {
	buildC2BValidationResponse,
	parseC2BCallbackBody,
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
	transactionStatusTimeoutSchema,
} from "./contracts";
import {
	buildDarajaStkEventFingerprint,
	DARAJA_PROVIDER_ACCOUNT_ID,
} from "./idempotency";
import { findIssuedTransactionStatusQuery } from "./status-query";
import { formatDarajaTimestamp } from "./time";
import type {
	C2BCallbackBody,
	ParsedC2BCallback,
	ParsedPullTransaction,
	ParsedSTKCallback,
	ParsedTransactionStatusResult,
	TransactionStatusTimeoutBody,
} from "./types";
import { normalizeShortCode } from "./utils";

export type StkCallbackRejection =
	| "unknown_checkout_request"
	| "merchant_request_mismatch";

type ProcessStkCallbackResult = {
	received: true;
	matched: boolean;
	payment_intent_id?: string;
	callback: ParsedSTKCallback;
	rejection?: StkCallbackRejection;
};

export type ProcessDarajaCallbackResult =
	| ({ kind: "stk" } & ProcessStkCallbackResult)
	| {
			kind: "transaction_status";
			received: true;
			matched: boolean;
			duplicate?: boolean;
			transaction_id?: string;
			result: ParsedTransactionStatusResult;
			rejection?: TransactionStatusResultRejection;
	  }
	| {
			kind: "reversal";
			received: true;
			matched: boolean;
			refund_id?: string;
			result: ParsedTransactionStatusResult;
	  }
	| {
			kind: "c2b";
			received: true;
			callback: ParsedC2BCallback;
			validation_response: ReturnType<typeof buildC2BValidationResponse>;
			validation_enabled: boolean;
	  }
	| {
			kind: "c2b_confirmation";
			received: true;
			callback: ParsedC2BCallback;
			handled: boolean;
			matched: boolean;
			duplicate: boolean;
			receipt_id?: string;
			invoice_id?: string;
			payment_intent_id?: string;
			transaction_record_id?: string;
	  }
	| {
			kind: "transaction_status_timeout";
			received: true;
			timeout: TransactionStatusTimeoutBody;
	  };

const mapDarajaTransactionStatus = (status?: string) => {
	switch ((status ?? "").toLowerCase()) {
		case "completed":
			return TransactionStatus.COMPLETED;
		case "reversed":
			return TransactionStatus.REVERSED;
		case "cancelled":
		case "canceled":
		case "declined":
		case "expired":
			return TransactionStatus.FAILED;
		default:
			return null;
	}
};

type DarajaProcessingContext = Pick<
	PaymentContext,
	"internalAdapter" | "internalQueues"
>;

const evaluateC2BValidation = async (
	context: DarajaProcessingContext,
	callback: ParsedC2BCallback,
) => {
	// Accept only payments for a real open invoice's amount due, in whole shillings, so reconciliation
	// stays deterministic instead of sorting out ambiguous money later.
	const expectedShortCode = normalizeShortCode();
	if (callback.business_short_code !== expectedShortCode) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00011",
			}),
		};
	}

	if (!callback.bill_ref_number) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00012",
			}),
		};
	}

	const invoice = await context.internalAdapter.findInvoiceByNumber(
		callback.bill_ref_number,
	);

	if (!invoice) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00012",
			}),
		};
	}

	if (invoice.status !== InvoiceStatus.OPEN) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00014",
			}),
		};
	}

	if (
		quantizeToShillingMinorUnits(invoice.amount_due) !==
		callback.transaction_amount
	) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00013",
			}),
		};
	}

	return {
		validation_enabled: true,
		validation_response: buildC2BValidationResponse({ accepted: true }),
	};
};

// STRUCTURAL: takes whatever Safaricom posted and hands it to the C2B decoder.
export const parseC2BCallback = (body: unknown) => parseC2BCallbackBody(body);

// STRUCTURAL: takes whatever Safaricom posted and hands it to the transaction-status decoder.
export const parseTransactionStatusResult = (body: unknown) =>
	parseTransactionStatusResultBody(body);

export const normalizeTransactionStatusTimeout = (
	body: unknown,
): TransactionStatusTimeoutBody => transactionStatusTimeoutSchema.parse(body);

export { buildC2BValidationResponse };

// STRUCTURAL: takes the raw body from the shared callback route; the STK decoder types it.
export const processStkCallback = async (
	context: DarajaProcessingContext & Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
): Promise<ProcessStkCallbackResult> => {
	const callback = parseStkCallbackBody(body);
	const paymentIntent =
		await context.internalAdapter.findPaymentIntentByProviderTransactionId(
			callback.checkout_request_id,
		);

	if (!paymentIntent) {
		return {
			received: true,
			matched: false,
			callback,
			rejection: "unknown_checkout_request",
		};
	}

	// Callbacks are unsigned, so the MerchantRequestID the push returned must match as well.
	const storedMerchantRequestId = (
		paymentIntent.provider_metadata as Record<string, unknown> | null
	)?.merchant_request_id;
	if (
		typeof storedMerchantRequestId !== "string" ||
		storedMerchantRequestId !== callback.merchant_request_id
	) {
		context.logger?.warn(
			"Ignoring STK callback: MerchantRequestID does not match the STK push",
			{
				payment: { paymentIntentId: paymentIntent.id },
				provider: {
					provider: PaymentProviders.DARAJA,
					providerTransactionId: callback.checkout_request_id,
				},
			},
		);
		return {
			received: true,
			matched: false,
			callback,
			rejection: "merchant_request_mismatch",
		};
	}

	if (!context.internalQueues) {
		return { received: true, matched: false, callback };
	}

	const rawCallback = {
		...callback,
		callback: body as Record<string, unknown>,
	};
	const providerEventId = buildDarajaStkEventFingerprint(callback);

	await enqueuePaymentCallback(context.internalQueues, {
		provider: PaymentProviders.DARAJA,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		payment_intent_id: paymentIntent.id,
		provider_transaction_id: callback.checkout_request_id,
		provider_event_id: providerEventId,
		provider_event_payload_hash: hashProviderPayload(rawCallback),
		merchant_request_id: callback.merchant_request_id,
		provider_receipt_number: callback.provider_receipt_number,
		amount: callback.amount,
		phone_number: callback.phone_number,
		transaction_date: callback.transaction_date,
		result_code: callback.result_code,
		result_description: callback.result_desc,
		raw_callback: rawCallback,
		verify_with_provider: true,
	});

	return {
		received: true,
		matched: true,
		payment_intent_id: paymentIntent.id,
		callback,
	};
};

export type TransactionStatusResultRejection =
	"unknown_originator_conversation";

// STRUCTURAL: takes the raw body from the shared callback route; the transaction-status decoder types it.
export const processTransactionStatusResult = async (
	context: DarajaProcessingContext &
		Pick<PaymentContext, "options"> &
		Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
) => {
	const result = parseTransactionStatusResultBody(body);

	// Results are unsigned and the receipt number is known to the payer, so only answers to Senly's own queries count.
	const issuedQuery = result.originator_conversation_id
		? await findIssuedTransactionStatusQuery(
				context.options.redis,
				result.originator_conversation_id,
			)
		: null;
	if (!issuedQuery) {
		context.logger?.warn(
			"Ignoring Daraja transaction status Result: Senly issued no query with this OriginatorConversationID",
			{
				provider: {
					provider: PaymentProviders.DARAJA,
					providerTransactionId: result.originator_conversation_id,
				},
			},
		);
		return {
			received: true as const,
			matched: false,
			result,
			rejection: "unknown_originator_conversation" as const,
		};
	}

	const providerReference = result.receipt_no ?? result.transaction_id;

	if (!providerReference) {
		return { received: true as const, matched: false, result };
	}

	const transaction =
		await context.internalAdapter.findTransactionByProviderReference(
			providerReference,
		);
	const mappedStatus = mapDarajaTransactionStatus(result.transaction_status);

	if (!transaction || !mappedStatus) {
		return { received: true as const, matched: false, result };
	}

	// The `Result` envelope is only IP-allowlisted, so it can be replayed; dedup on transaction and status.
	const eventId = hashProviderPayload({
		provider: PaymentProviders.DARAJA,
		kind: "transaction.status.result",
		provider_reference: providerReference,
		transaction_id: transaction.id,
		transaction_status: result.transaction_status,
		result_code: result.result_code,
	});
	const existingEvent = await context.internalAdapter.findProviderEventRecord(
		PaymentProviders.DARAJA,
		DARAJA_PROVIDER_ACCOUNT_ID,
		eventId,
	);
	if (existingEvent) {
		return {
			received: true as const,
			matched: true,
			duplicate: true,
			transaction_id: transaction.id,
			result,
		};
	}

	await context.internalAdapter.updateTransactionStatus(transaction.id, {
		status: mappedStatus,
		provider_metadata: {
			...transaction.provider_metadata,
			transaction_status_result: body as Record<string, unknown>,
			transaction_status: result.transaction_status,
			transaction_status_result_code: result.result_code,
			transaction_status_result_desc: result.result_desc,
		},
	});

	try {
		await context.internalAdapter.createProviderEventRecord({
			provider: PaymentProviders.DARAJA,
			provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
			event_id: eventId,
			event_type: "transaction.status.result",
			raw_payload: serializeProviderPayload(body),
			payload_hash: hashProviderPayload(body),
			status: "processed",
			processed_at: realClock.now(),
		});
	} catch (error) {
		// A concurrent duplicate already recorded the event, and the status write is idempotent.
		if (!isUniqueConstraintViolation(error)) {
			throw error;
		}
	}

	return {
		received: true as const,
		matched: true,
		transaction_id: transaction.id,
		result,
	};
};

// Reversal results share the `Result` callback with transaction-status results, so they are matched by
// OriginatorConversationID against the refund's `provider_reference`, plus the ConversationID stored from the
// reversal acknowledgement; unmatched ones fall through.
// STRUCTURAL: the raw `Result` body is indistinguishable from a status result until correlation succeeds.
export const processReversalResult = async (
	context: DarajaProcessingContext & Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
) => {
	const result = parseTransactionStatusResultBody(body);
	const originatorId = result.originator_conversation_id;

	if (!originatorId || !context.internalQueues) {
		return { received: true as const, matched: false, result };
	}

	const refund =
		await context.internalAdapter.findRefundByProviderReference(originatorId);

	if (!refund) {
		return { received: true as const, matched: false, result };
	}

	const storedConversationId = (
		refund.provider_metadata as Record<string, unknown> | null
	)?.conversation_id;
	if (
		typeof storedConversationId === "string" &&
		storedConversationId &&
		storedConversationId !== result.conversation_id
	) {
		context.logger?.warn(
			"Ignoring Daraja reversal Result: ConversationID does not match the reversal request",
			{
				provider: {
					provider: PaymentProviders.DARAJA,
					providerTransactionId: originatorId,
				},
			},
		);
		return { received: true as const, matched: false, result };
	}

	const rawResult = {
		...result,
		callback: body as Record<string, unknown>,
	};
	const providerEventId = hashProviderPayload({
		provider: PaymentProviders.DARAJA,
		kind: "reversal.result",
		originator_conversation_id: originatorId,
		result_code: result.result_code,
	});

	await enqueueRefundResult(context.internalQueues, {
		refund_id: refund.id,
		provider: PaymentProviders.DARAJA,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		provider_event_id: providerEventId,
		provider_event_payload_hash: hashProviderPayload(rawResult),
		result_code: result.result_code,
		result_description: result.result_desc,
		provider_transaction_id: result.transaction_id,
		raw_callback: rawResult,
	});

	return {
		received: true as const,
		matched: true,
		refund_id: refund.id,
		result,
	};
};

// STRUCTURAL: the C2B validation route's body is `z.unknown()`; the C2B decoder types it.
export const processC2BValidation = async (
	context: DarajaProcessingContext,
	body: unknown,
) => {
	const callback = parseC2BCallbackBody(body);
	const result = await evaluateC2BValidation(context, callback);

	return {
		received: true as const,
		callback,
		...result,
	};
};

// STRUCTURAL: the C2B confirmation route's body is `z.unknown()`; the C2B decoder types it.
export const processC2BConfirmation = async (
	context: DarajaProcessingContext,
	body: unknown,
	options?: { verifyWithPull?: boolean },
) => {
	const callback = parseC2BCallbackBody(body);

	if (callback.business_short_code !== normalizeShortCode()) {
		return {
			received: true as const,
			callback,
			handled: true,
			matched: false,
			duplicate: false,
			rejection: "short_code_mismatch" as const,
		};
	}

	// An unsigned payload must not reach the invoice lookup; Pull supplies the trusted copy.
	if (options?.verifyWithPull) {
		return {
			received: true as const,
			callback,
			handled: true,
			matched: false,
			duplicate: false,
			pending_verification: true as const,
		};
	}

	const existingReceipt =
		await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			PaymentProviders.DARAJA,
			callback.transaction_id,
		);

	if (existingReceipt) {
		if (!existingReceipt.matched_invoice_id) {
			// Re-match on redelivery so an invoice that has since opened is settled, not left unmatched forever.
			const invoice = await context.internalAdapter.findInvoiceByNumber(
				callback.bill_ref_number,
			);

			if (
				invoice &&
				invoice.status === InvoiceStatus.OPEN &&
				quantizeToShillingMinorUnits(invoice.amount_due) ===
					callback.transaction_amount
			) {
				return {
					received: true as const,
					callback,
					handled: false,
					matched: true,
					duplicate: true,
					receipt_id: existingReceipt.id,
					invoice_id: invoice.id,
					payment_intent_id: invoice.payment_intent_id ?? undefined,
				};
			}
		}

		return {
			received: true as const,
			callback,
			handled: true,
			matched: Boolean(existingReceipt.matched_invoice_id),
			duplicate: true,
			receipt_id: existingReceipt.id,
			invoice_id: existingReceipt.matched_invoice_id ?? undefined,
			payment_intent_id: existingReceipt.payment_intent_id ?? undefined,
			transaction_record_id: existingReceipt.transaction_record_id ?? undefined,
		};
	}

	const invoice = await context.internalAdapter.findInvoiceByNumber(
		callback.bill_ref_number,
	);

	if (
		!invoice ||
		invoice.status !== InvoiceStatus.OPEN ||
		quantizeToShillingMinorUnits(invoice.amount_due) !==
			callback.transaction_amount
	) {
		return {
			received: true as const,
			callback,
			handled: false,
			matched: false,
			duplicate: false,
		};
	}

	return {
		received: true as const,
		callback,
		handled: false,
		matched: true,
		duplicate: false,
		invoice_id: invoice.id,
		payment_intent_id: invoice.payment_intent_id ?? undefined,
	};
};

// STRUCTURAL: the router peeks at the raw body's envelope key to choose a decoder.
export const processDarajaCallback = async (
	context: DarajaProcessingContext &
		Pick<PaymentContext, "options"> &
		Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
): Promise<ProcessDarajaCallbackResult> => {
	const payload = body as Record<string, unknown> | null | undefined;

	if (payload && typeof payload === "object") {
		if ("Body" in payload) {
			const result = await processStkCallback(context, body);
			return {
				kind: "stk",
				...result,
			};
		}

		if ("Result" in payload) {
			// Reversal and transaction-status results share the `Result` envelope, so try a refund first.
			const reversal = await processReversalResult(context, body);
			if (reversal.matched) {
				return {
					kind: "reversal",
					...reversal,
				};
			}

			const result = await processTransactionStatusResult(context, body);
			return {
				kind: "transaction_status",
				...result,
			};
		}

		if (
			"TransactionType" in payload &&
			"TransID" in payload &&
			"MSISDN" in payload
		) {
			const result = await processC2BValidation(context, body);
			return {
				kind: "c2b",
				...result,
			};
		}
	}

	return {
		kind: "transaction_status_timeout",
		received: true,
		timeout: normalizeTransactionStatusTimeout(body),
	};
};

/** Rebuilds a confirmation Safaricom discarded (503) so it goes through the live ingestion path. */
export const buildC2BConfirmationFromPull = (
	pull: ParsedPullTransaction,
	options?: { shortCode?: string; nowMs?: number },
): C2BCallbackBody => ({
	TransactionType: "Pay Bill",
	TransID: pull.transaction_id,
	TransTime: formatDarajaTimestamp(
		pull.transaction_at ?? options?.nowMs ?? realClock.now().getTime(),
	),
	TransAmount: String(minorUnitsToShillings(pull.amount)),
	BusinessShortCode: normalizeShortCode(options?.shortCode),
	BillRefNumber: pull.bill_ref_number,
	// Real C2B callbacks always carry these keys, often empty, so the body parses like a live one.
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: pull.msisdn,
	FirstName: "",
	MiddleName: "",
	LastName: "",
});

/** The receipt dedup on `TransID` makes Pull recovery and the live callback converge without double-posting. */
export const matchPulledTransaction = async (
	context: DarajaProcessingContext,
	pull: ParsedPullTransaction,
	options?: { shortCode?: string },
) =>
	processC2BConfirmation(context, buildC2BConfirmationFromPull(pull, options));
