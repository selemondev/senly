import {
	InvoiceStatus,
	PaymentProviders,
	TransactionStatus,
} from "@senly/shared";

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
import type {
	C2BCallbackBody,
	ParsedC2BCallback,
	ParsedPullTransaction,
	ParsedSTKCallback,
	ParsedTransactionStatusResult,
	TransactionStatusTimeoutBody,
} from "./types";
import { normalizeShortCode } from "./utils";

export type ProcessDarajaCallbackResult =
	| {
			kind: "stk";
			received: true;
			matched: boolean;
			payment_intent_id?: string;
			callback: ParsedSTKCallback;
	  }
	| {
			kind: "transaction_status";
			received: true;
			matched: boolean;
			/** True when this result was already applied and this delivery was deduped. */
			duplicate?: boolean;
			transaction_id?: string;
			result: ParsedTransactionStatusResult;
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
	// Senly intentionally validates reference payments strictly at the provider
	// validation step. We only accept payments that target a real open invoice
	// for its amount due — quantized to whole shillings, the unit M-PESA actually
	// moves — so reconciliation stays deterministic instead of accepting ambiguous
	// money and sorting it out later.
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

// STRUCTURAL: receives the undecoded Daraja callback body — whatever Safaricom
// posted — and hands it to the C2B decoder that gives it a type.
export const parseC2BCallback = (body: unknown) => parseC2BCallbackBody(body);

// STRUCTURAL: receives the undecoded Daraja callback body and hands it to the
// transaction-status decoder that gives it a type.
export const parseTransactionStatusResult = (body: unknown) =>
	parseTransactionStatusResultBody(body);

export const normalizeTransactionStatusTimeout = (
	body: unknown,
): TransactionStatusTimeoutBody => transactionStatusTimeoutSchema.parse(body);

export { buildC2BValidationResponse };

// STRUCTURAL: entered from the shared callback route with the raw posted body;
// the STK decoder on the first line is what turns it into a domain value.
export const processStkCallback = async (
	context: DarajaProcessingContext,
	body: unknown,
) => {
	const callback = parseStkCallbackBody(body);
	const paymentIntent =
		await context.internalAdapter.findPaymentIntentByProviderTransactionId(
			callback.checkout_request_id,
		);

	if (!paymentIntent || !context.internalQueues) {
		return { received: true as const, matched: false, callback };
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
	});

	return {
		received: true as const,
		matched: true,
		payment_intent_id: paymentIntent.id,
		callback,
	};
};

// STRUCTURAL: entered from the shared callback route with the raw posted body;
// the transaction-status decoder on the first line is what types it.
export const processTransactionStatusResult = async (
	context: DarajaProcessingContext,
	body: unknown,
) => {
	const result = parseTransactionStatusResultBody(body);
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

	// Idempotency: this `Result` envelope is unauthenticated (the shared callback
	// route gates it on the Safaricom IP allowlist only — it carries no token or
	// signature), so it can be redelivered or replayed. Dedup on a stable
	// fingerprint of (transaction, reported status) via the provider-event record
	// so a repeat delivery never re-applies the status write. A distinct forged
	// status is a distinct event, which the IP allowlist — not this dedup — governs.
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
			processed_at: new Date(),
		});
	} catch (error) {
		// A concurrent duplicate delivery already recorded the same event: the status
		// write above is idempotent (same mapped status), so this is safe to ignore.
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

/**
 * A Daraja Reversal result arrives at the same `Result`-shaped callback as a
 * transaction-status result. We disambiguate by correlating the result's
 * OriginatorConversationID against the value persisted on the refund's
 * `provider_reference` at initiation time. A matched result is handed to the
 * refund result worker (guarded by provider-event dedup); an unmatched one is
 * left for the transaction-status path to handle.
 */
// STRUCTURAL: entered from the shared callback route with the raw posted body —
// the `Result` envelope it decodes is indistinguishable from a transaction-status
// result until correlation succeeds, so the input cannot arrive pre-typed.
export const processReversalResult = async (
	context: DarajaProcessingContext,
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

// STRUCTURAL: entered from the C2B validation route, whose body is `z.unknown()`;
// the C2B decoder on the first line is what turns it into a domain value.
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

// STRUCTURAL: entered from the C2B confirmation route, whose body is
// `z.unknown()`; the C2B decoder on the first line is what types it.
export const processC2BConfirmation = async (
	context: DarajaProcessingContext,
	body: unknown,
) => {
	const callback = parseC2BCallbackBody(body);
	const existingReceipt =
		await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
			PaymentProviders.DARAJA,
			callback.transaction_id,
		);

	if (existingReceipt) {
		if (!existingReceipt.matched_invoice_id) {
			// The receipt exists but was never matched (e.g. the invoice wasn't
			// OPEN when the first delivery arrived). Re-run matching on the
			// redelivery so a now-payable invoice gets settled instead of the
			// receipt staying unmatched forever.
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

// STRUCTURAL: the callback router — it receives the raw posted body and peeks at
// which envelope key is present to choose a decoder, so by definition it cannot
// be handed an already-typed value.
export const processDarajaCallback = async (
	context: DarajaProcessingContext,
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
			// Reversal results and transaction-status results share the `Result`
			// envelope. Try to correlate to a refund first; fall through to the
			// transaction-status path when it is not a reversal we initiated.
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

/* ------------------------------------------------------------------ */
/* Pull Transactions recovery                                         */
/* ------------------------------------------------------------------ */

const formatDarajaTimestamp = (epochMs: number): string => {
	const date = new Date(epochMs);
	const pad = (value: number) => String(value).padStart(2, "0");
	return (
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
		`${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
	);
};

/**
 * Reconstruct a C2B confirmation body from a Pull Transactions row so a
 * callback that Safaricom discarded (503) can be recovered through the SAME
 * ingestion path as a live callback. The internal minor-unit amount is mapped
 * back to the whole-shilling `TransAmount` M-PESA reports, so parsing it re-
 * derives the identical minor-unit value (round-trips exactly for whole-
 * shilling amounts).
 */
export const buildC2BConfirmationFromPull = (
	pull: ParsedPullTransaction,
	options?: { shortCode?: string; nowMs?: number },
): C2BCallbackBody => ({
	TransactionType: "Pay Bill",
	TransID: pull.transaction_id,
	TransTime: formatDarajaTimestamp(
		pull.transaction_at ?? options?.nowMs ?? Date.now(),
	),
	TransAmount: String(minorUnitsToShillings(pull.amount)),
	BusinessShortCode: normalizeShortCode(options?.shortCode),
	BillRefNumber: pull.bill_ref_number,
	// Real C2B callbacks always carry these keys (often empty); include them so
	// the body parses identically to a live callback.
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: pull.msisdn,
	FirstName: "",
	MiddleName: "",
	LastName: "",
});

/**
 * Match a pulled C2B transaction through `processC2BConfirmation` — the same
 * dedup-checked path a live callback takes. The receipt dedup on `TransID`
 * guarantees convergence: whether the first ingestion is a Pull recovery or the
 * live callback, the second sees the existing receipt (`duplicate: true`) and
 * never double-posts. The caller settles a matched, non-duplicate result via the
 * route's `confirmMatchedDarajaC2BPayment`, exactly as the live confirmation
 * route does.
 */
export const matchPulledTransaction = async (
	context: DarajaProcessingContext,
	pull: ParsedPullTransaction,
	options?: { shortCode?: string },
) =>
	processC2BConfirmation(context, buildC2BConfirmationFromPull(pull, options));
