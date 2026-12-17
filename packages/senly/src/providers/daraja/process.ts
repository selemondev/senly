import type { LogFieldInput } from "@senly/logger";
import { ProviderEventRecordStatus } from "@senly/machines/provider_event_record/provider_event_record.machine";
import { transactionLifecycle } from "@senly/machines/transaction/transaction.transition.machine";
import {
	Currency,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
	ProviderCallbackOutcome,
	RefundReason,
	RefundStatus,
	Transaction,
	TransactionStatus,
} from "@senly/shared";
import * as z from "zod";

import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { runInSavepoint, runWithTransaction } from "@/core/context";
import { realClock, runWithClock } from "@/core/context/clock";
import { lockCustomer } from "@/core/customer-balance";
import { stripPrefix } from "@/core/db/utils";
import { isUniqueConstraintViolation } from "@/core/idempotency";
import { checkInvoicePaymentAmount } from "@/core/invoices/partial-payments";
import {
	awaitsUnrecordedStkPrompt,
	isLivePaymentAttempt,
	readAttemptRound,
	type AttemptRoundReader,
} from "@/core/payments/attempts/attempt-rounds";
import { readIntentProviderState } from "@/core/payments/attempts/intent-provider-state";
import { isCallbackAmountAcceptable } from "@/core/payments/callback-amount";
import { findStkPaymentIntentForReceipt } from "@/core/payments/credit-payment-receipt";
import {
	recordExternalReversal,
	REVERSIBLE_TRANSACTION_STATUSES,
} from "@/core/payments/external-reversal";
import {
	type CallbackLogOutcome,
	recordCallbackCandidate,
	recordRepeatedDelivery,
} from "@/core/payments/inbound/callback-log";
import {
	matchReceipt,
	type ReceiptAdapterHint,
	type ReceiptMatchStep,
} from "@/core/payments/match-receipt";
import { isUnverifiedPaymentReceipt } from "@/core/payments/payment-receipt-state";
import {
	providerCallbackIdField,
	transactionStatusResultFields,
} from "@/core/payments/provider-metadata";
import { publishAccountBalanceUpdated } from "@/core/payouts/account-balance-event";
import {
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
	KES_MINOR_UNITS_PER_SHILLING,
	minorUnitsToShillingText,
	quantizeToShillingMinorUnits,
} from "@/core/providers/daraja/money-scale";
import {
	darajaOptions,
	type DarajaOptions,
} from "@/core/providers/daraja/settings";
import {
	enqueuePaymentCallback,
	enqueuePayoutResult,
	enqueuePayoutCheckJob,
	enqueueRefundResult,
	payoutStatusResultJobId,
	refundStatusResultJobId,
} from "@/core/queue/queues/jobs";
import type {
	EventResponse,
	InvoiceResponse,
	PaymentIntentResponse,
	TransactionResponse,
} from "@/core/schemas";
import {
	computeRefundableAmount,
	REFUND_CONSUMING_STATUSES,
} from "@/core/schemas";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type {
	InternalAdapter,
	PaymentAttemptRecord,
	PaymentContext,
	PaymentReceiptRecord,
} from "@/core/types/context";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";

import {
	hashProviderPayload,
	serializeProviderPayload,
} from "../provider-events";
import type { DarajaApp } from "./apps";
import { DarajaCallbackKind } from "./callback-kind";
import {
	buildC2BValidationResponse,
	parseAccountBalanceResult,
	parseB2CResult,
	parseC2BCallbackBody,
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
	redactCallbackBody,
	transactionStatusTimeoutSchema,
} from "./contracts";
import {
	buildDarajaStkEventFingerprint,
	DARAJA_PROVIDER_ACCOUNT_ID,
} from "./idempotency";
import { DARAJA_NETWORK_ID } from "./index";
import { findIssuedRequest, type IssuedRequest } from "./issued-requests";
import {
	recordB2CAccountFunds,
	recordLastAccountBalance,
} from "./last-account-balance";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import { findReversalRequest } from "./reversal-requests";
import {
	c2bConflictEvidence,
	findIssuedTransactionStatusQuery,
	isC2BConflictRecorded,
	isConflictingC2BReceipt,
	markC2BReceiptConflicting,
	receiptC2BConfirmationBinding,
	recordC2BContradiction,
	recordStkReceiptContradiction,
	recordC2BValidationBinding,
	restoreC2BConfirmation,
	sameC2BConfirmationBinding,
	storedC2BBinding,
} from "./status-query";
import { formatDarajaTimestamp, parseDarajaDateTime } from "./time";
import type {
	C2BCallbackBody,
	C2BValidationResponseBody,
	ParsedAccountBalanceResult,
	ParsedB2CResult,
	ParsedC2BCallback,
	ParsedPullTransaction,
	ParsedSTKCallback,
	ParsedTransactionStatusResult,
	TransactionStatusTimeoutBody,
} from "./types";
import {
	comparePhones,
	configuredDarajaShortCode,
	darajaPaybillShortCode,
	hashedMsisdnMatches,
	maskedPhoneMatches,
	normalizePhoneNumber,
	normalizeShortCode,
	tryNormalizePhoneNumber,
} from "./utils";

export type StkCallbackRejection =
	| "unknown_checkout_request"
	| "merchant_request_mismatch";

type ProcessStkCallbackResult = {
	received: true;
	matched: boolean;
	payment_intent_id?: string;
	sent_at?: Date;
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
			c2b_settlement?: C2BCallbackBody;
			c2b_payer_msisdn?: string;
			refund_id?: string;
			refund_result_queued?: boolean;
			payout_id?: string;
			payout_result_queued?: boolean;
			provider_event_record_id?: string;
			result: ParsedTransactionStatusResult;
			rejection?: TransactionStatusResultRejection;
	  }
	| {
			kind: "b2c_result";
			received: true;
			matched: boolean;
			interim: boolean;
			payout_id?: string;
			result: ParsedB2CResult;
			rejection?: "conversation_mismatch";
	  }
	| {
			kind: "b2c_timeout";
			received: true;
			matched: true;
			payout_id?: string;
			originator_conversation_id: string;
	  }
	| {
			kind: "account_balance_result";
			received: true;
			matched: boolean;
			interim: boolean;
			app: DarajaApp;
			result: ParsedAccountBalanceResult;
			rejection?: "conversation_mismatch";
	  }
	| {
			kind: "account_balance_timeout";
			received: true;
			matched: true;
			app: DarajaApp;
			originator_conversation_id: string;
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
	  }
	| {
			kind: "interim_result";
			received: true;
			refund_id?: string;
			result: ParsedTransactionStatusResult;
	  };

export type DarajaCallbackEnvelope = "stk" | "result" | "c2b" | "unknown";

export type DarajaCallbackOptions = {
	attestedIntentId?: string;
	providerCallbackId?: string;
};

// STRUCTURAL: the router peeks at the raw body's envelope key before any decoder runs.
export const darajaCallbackEnvelope = (
	body: unknown,
): DarajaCallbackEnvelope => {
	if (!(body instanceof Object)) return "unknown";
	if ("Body" in body) return "stk";
	if ("Result" in body) return "result";
	if ("TransactionType" in body && "TransID" in body && "MSISDN" in body) {
		return "c2b";
	}
	return "unknown";
};

export const callbackKindForEnvelope = (
	envelope: DarajaCallbackEnvelope,
): DarajaCallbackKind => {
	switch (envelope) {
		case "stk":
			return DarajaCallbackKind.STK;
		case "result":
			return DarajaCallbackKind.TRANSACTION_STATUS;
		case "c2b":
			return DarajaCallbackKind.C2B_VALIDATION;
		case "unknown":
			return DarajaCallbackKind.UNKNOWN;
	}
};

export const mapDarajaTransactionStatus = (status?: string) => {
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

const PROVIDER_REPORT_SOURCES = {
	[TransactionStatus.COMPLETED]: transactionLifecycle.sources({
		type: "PROVIDER_STATUS_REPORTED",
		status: TransactionStatus.COMPLETED,
	}),
	[TransactionStatus.FAILED]: transactionLifecycle.sources({
		type: "PROVIDER_STATUS_REPORTED",
		status: TransactionStatus.FAILED,
	}),
	[TransactionStatus.REVERSED]: transactionLifecycle.sources({
		type: "PROVIDER_STATUS_REPORTED",
		status: TransactionStatus.REVERSED,
	}),
};

type DarajaProcessingContext = Pick<
	PaymentContext,
	"internalAdapter" | "internalQueues" | "options"
> &
	Partial<Pick<PaymentContext, "adapter">>;

const isPayableC2BAmount = (
	context: DarajaProcessingContext,
	invoice: InvoiceResponse,
	amount: number,
) =>
	invoice.status === InvoiceStatus.OPEN &&
	isWholeShillingAmount(amount) &&
	checkInvoicePaymentAmount(context.options, invoice, amount, {
		step: KES_MINOR_UNITS_PER_SHILLING,
	}).ok;

const isPayableTopUpAmount = (amount: number) =>
	isWholeShillingAmount(amount) &&
	amount >= KES_MINOR_UNITS_PER_SHILLING &&
	amount <= DARAJA_MAX_TRANSACTION_MINOR_UNITS;

const evaluateC2BValidation = async (
	context: DarajaProcessingContext,
	callback: ParsedC2BCallback,
) => {
	// Accepts at most the open invoice's amount due, so reconciliation never sorts out ambiguous money later.
	const expectedShortCode = configuredDarajaShortCode();
	if (callback.business_short_code !== expectedShortCode) {
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse({
				accepted: false,
				result_code: "C2B00015",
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

	for (const key of new Set([
		callback.bill_ref_number,
		callback.bill_ref_number.replace(/\s+/g, "").toUpperCase(),
	])) {
		const matchKey =
			await context.internalAdapter.findHeldPaymentAttemptMatchKey(
				DARAJA_PROVIDER_ID,
				DARAJA_NETWORK_ID,
				key,
			);
		if (!matchKey) continue;
		const attempt = await context.internalAdapter.findPaymentAttempt(
			matchKey.attempt_id,
		);
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse(
				!attempt || !isLivePaymentAttempt(attempt)
					? { accepted: false, result_code: "C2B00014" }
					: callback.transaction_amount !== attempt.amount
						? { accepted: false, result_code: "C2B00013" }
						: { accepted: true },
			),
		};
	}

	const invoice = await context.internalAdapter.findInvoiceByNumber(
		callback.bill_ref_number,
	);

	if (!invoice) {
		const customer =
			await context.internalAdapter.findCustomerByAccountReference(
				callback.bill_ref_number,
			);
		return {
			validation_enabled: true,
			validation_response: buildC2BValidationResponse(
				customer === null
					? { accepted: false, result_code: "C2B00012" }
					: isPayableTopUpAmount(callback.transaction_amount)
						? { accepted: true }
						: { accepted: false, result_code: "C2B00013" },
			),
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

	if (!isPayableC2BAmount(context, invoice, callback.transaction_amount)) {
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

const UNRECORDED_STK_PROMPT_WINDOW_MS = 24 * 60 * 60_000;

const comparablePhone = (phoneNumber: string | undefined | null) => {
	if (!phoneNumber) return null;
	try {
		return normalizePhoneNumber(phoneNumber);
	} catch {
		return null;
	}
};

const storedPhoneSpellings = (phone: string) => {
	const subscriber = phone.slice(3);
	return [`+${phone}`, phone, `0${subscriber}`, subscriber];
};

export type StkPromptOwner = {
	prompt: PaymentAttemptRecord;
	intent: PaymentIntentResponse;
};

export const findStkPromptOwner = async (
	internalAdapter: Pick<
		InternalAdapter,
		"findPaymentAttemptByProviderReference" | "findPaymentIntentById"
	>,
	checkoutRequestId: string,
): Promise<StkPromptOwner | null> => {
	const prompt = await internalAdapter.findPaymentAttemptByProviderReference(
		DARAJA_PROVIDER_ID,
		checkoutRequestId,
	);
	const intent = prompt
		? await internalAdapter.findPaymentIntentById(
				stripPrefix(prompt.payment_intent_id),
			)
		: null;
	return prompt && intent ? { prompt, intent } : null;
};

const ENDED_UNRECORDED_PROMPT_STATUSES = new Set<string>([
	PaymentIntentStatus.REQUIRES_CONFIRMATION,
	PaymentIntentStatus.FAILED,
	PaymentIntentStatus.CANCELED,
]);

const mayHoldUnrecordedStkPrompt = (
	intent: Pick<PaymentIntentResponse, "status" | "created_at">,
) =>
	intent.status === PaymentIntentStatus.PROCESSING ||
	(ENDED_UNRECORDED_PROMPT_STATUSES.has(intent.status) &&
		intent.created_at * 1000 >=
			realClock.now().getTime() - UNRECORDED_STK_PROMPT_WINDOW_MS);

export const mayOwnUnrecordedStkPrompt = async (
	reader: AttemptRoundReader,
	intent: Pick<PaymentIntentResponse, "id" | "status" | "created_at">,
) =>
	mayHoldUnrecordedStkPrompt(intent) &&
	awaitsUnrecordedStkPrompt(await readAttemptRound(reader, intent.id));

const findIntentForUnrecordedStkPrompt = async (
	context: DarajaProcessingContext,
	callback: ParsedSTKCallback,
	owner: StkPromptOwner | null,
	attestedIntentId: string | undefined,
) => {
	if (callback.result_code !== 0) return null;
	if (attestedIntentId) {
		const attested = await context.internalAdapter.findPaymentIntentById(
			stripPrefix(attestedIntentId),
		);
		return attested &&
			(stripPrefix(owner?.intent.id ?? "") === stripPrefix(attested.id) ||
				(await mayOwnUnrecordedStkPrompt(context.internalAdapter, attested))) &&
			isCallbackAmountAcceptable(attested.amount, callback.amount)
			? attested
			: null;
	}
	if (owner) {
		return isCallbackAmountAcceptable(owner.intent.amount, callback.amount)
			? owner.intent
			: null;
	}
	const phone = comparablePhone(callback.phone_number);
	if (phone === null) return null;
	const rawCandidates = (
		await context.internalAdapter.findPaymentIntentsAwaitingStkResult(
			storedPhoneSpellings(phone),
			new Date(realClock.now().getTime() - UNRECORDED_STK_PROMPT_WINDOW_MS),
		)
	).filter(
		(intent) =>
			mayHoldUnrecordedStkPrompt(intent) &&
			isCallbackAmountAcceptable(intent.amount, callback.amount),
	);
	const matches = [];
	for (const intent of rawCandidates) {
		const payer = await context.internalAdapter.findPaymentIntentPayer(
			intent.id,
		);
		if (comparablePhone(payer?.phone_number) !== phone) continue;
		if (
			awaitsUnrecordedStkPrompt(
				await readAttemptRound(context.internalAdapter, intent.id),
			)
		) {
			matches.push(intent);
		}
	}
	const preferred = matches.filter(
		(intent) => intent.status !== PaymentIntentStatus.CANCELED,
	);
	const [match, ...others] = preferred.length > 0 ? preferred : matches;
	return match && others.length === 0 ? match : null;
};

// STRUCTURAL: takes the raw body from the shared callback route; the STK decoder types it.
export const processStkCallback = async (
	context: DarajaProcessingContext & Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
	options?: DarajaCallbackOptions,
): Promise<ProcessStkCallbackResult> => {
	const callback = parseStkCallbackBody(body);
	const owner = await findStkPromptOwner(
		context.internalAdapter,
		callback.checkout_request_id,
	);
	const ownerState = owner
		? await readIntentProviderState(context.internalAdapter, owner.intent.id)
		: null;
	const storedIntent =
		owner &&
		ownerState?.provider_transaction_id === callback.checkout_request_id
			? owner.intent
			: null;
	const paymentIntent =
		storedIntent ??
		(await findIntentForUnrecordedStkPrompt(
			context,
			callback,
			owner,
			options?.attestedIntentId,
		));

	if (!paymentIntent) {
		return {
			received: true,
			matched: false,
			callback,
			rejection: "unknown_checkout_request",
		};
	}

	const intentState =
		owner &&
		ownerState &&
		stripPrefix(owner.intent.id) === stripPrefix(paymentIntent.id)
			? ownerState
			: await readIntentProviderState(
					context.internalAdapter,
					paymentIntent.id,
				);
	const providerMetadata = intentState.provider_metadata;
	const storedMerchantRequestId = providerMetadata?.merchant_request_id;
	if (
		storedIntent &&
		storedMerchantRequestId !== callback.merchant_request_id
	) {
		context.logger?.warn(
			"Ignoring STK callback: MerchantRequestID does not match the STK push",
			{
				payment: { paymentIntentId: paymentIntent.id },
				provider: {
					provider: DARAJA_PROVIDER_ID,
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

	const prompt =
		owner && stripPrefix(owner.intent.id) === stripPrefix(paymentIntent.id)
			? owner.prompt
			: undefined;
	const reportedPhone = comparablePhone(callback.phone_number);
	const expectedPhone = comparablePhone(
		prompt?.payer_identifier ?? intentState.phone_number,
	);
	const rawCallback = {
		...callback,
		callback: body,
	};
	const providerEventId = buildDarajaStkEventFingerprint(callback);

	const callbackJob: PaymentCallbackJobData = {
		provider: DARAJA_PROVIDER_ID,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		payment_intent_id: paymentIntent.id,
		provider_transaction_id: callback.checkout_request_id,
		provider_event_id: providerEventId,
		provider_event_payload_hash: hashProviderPayload(rawCallback),
		merchant_request_id: callback.merchant_request_id,
		provider_receipt_number: callback.provider_receipt_number,
		amount: callback.amount,
		phone_mismatch: Boolean(
			reportedPhone && expectedPhone && reportedPhone !== expectedPhone,
		),
		transaction_date: callback.transaction_date,
		result_code: callback.result_code,
		result_description: callback.result_desc,
		verify_with_provider: true,
		...providerCallbackIdField(options?.providerCallbackId),
	};
	let queuedCallback: Awaited<ReturnType<typeof enqueuePaymentCallback>>;
	try {
		queuedCallback = await enqueuePaymentCallback(
			context.internalQueues,
			callbackJob,
		);
	} catch (error) {
		if (callback.result_code === 0) {
			await recordCallbackCandidate(context, options?.providerCallbackId, {
				kind: DarajaCallbackKind.STK,
				provider_code: callback.result_code,
				provider_reference: callback.checkout_request_id,
				receipt_number: callback.provider_receipt_number,
				amount: callback.amount,
			});
		}
		throw error;
	}
	await recordRepeatedDelivery(
		context,
		context.internalQueues.payment,
		queuedCallback.id,
		options?.providerCallbackId,
	);

	return {
		received: true,
		matched: true,
		payment_intent_id: paymentIntent.id,
		sent_at: prompt?.sent_at ?? undefined,
		callback,
	};
};

export type TransactionStatusResultRejection =
	| "unknown_originator_conversation"
	| "c2b_not_confirmed"
	| "c2b_contradicted"
	| "c2b_conflicting_confirmations"
	| "stk_receipt_not_confirmed"
	| "stk_receipt_contradicted"
	| "transaction_status_not_allowed";

const INITIATOR_ERROR_RESULT_CODES = new Set<number | string>([
	21,
	2001,
	2028,
	8006,
	"SFC_IC0003",
]);
const TEMPORARY_RESULT_CODES = new Set<number | string>([
	17, 26, 100000001, 100000002, 100000011,
]);

type C2BStatusVerdict =
	| { kind: "confirmed"; settlement: C2BCallbackBody; payer_msisdn?: string }
	| { kind: "contradicted" }
	| { kind: "unchecked" };

const PENDING_TRANSACTION_STATUSES = {
	initiated: true,
	authorized: true,
	"pending authorized": true,
} satisfies Record<string, true>;

const judgeC2BConfirmation = (
	confirmation: C2BCallbackBody,
	result: ParsedTransactionStatusResult,
): C2BStatusVerdict => {
	if (result.result_code !== 0) {
		return INITIATOR_ERROR_RESULT_CODES.has(result.result_code) ||
			TEMPORARY_RESULT_CODES.has(result.result_code)
			? { kind: "unchecked" }
			: { kind: "contradicted" };
	}
	const receipt = result.receipt_no ?? result.transaction_id;
	const status = result.transaction_status?.trim().toLowerCase();
	if (!receipt || !status) return { kind: "unchecked" };
	if (receipt !== confirmation.TransID) return { kind: "contradicted" };
	if (Object.hasOwn(PENDING_TRANSACTION_STATUSES, status)) {
		return { kind: "unchecked" };
	}
	const creditParty = result.result_parameters.CreditPartyName;
	if (
		status !== "completed" ||
		(creditParty !== undefined &&
			creditParty.split("-")[0]?.trim() !==
				confirmation.BusinessShortCode.trim())
	) {
		return { kind: "contradicted" };
	}
	if (result.amount === undefined || !confirmation.MSISDN) {
		return { kind: "unchecked" };
	}
	const debitParty = result.result_parameters.DebitPartyName;
	let payerMsisdn: string | null = null;
	if (debitParty !== undefined) {
		const shown = debitParty.split("-")[0]?.trim() ?? "";
		const isHash = /^[0-9a-f]{64}$/i.test(confirmation.MSISDN);
		const comparison = isHash
			? hashedMsisdnMatches(confirmation.MSISDN, shown)
			: comparePhones(shown, confirmation.MSISDN);
		if (comparison === "mismatch" && !isHash) {
			return { kind: "contradicted" };
		}
		if (comparison === "match") payerMsisdn = tryNormalizePhoneNumber(shown);
	}
	const confirmedVerdict: Extract<C2BStatusVerdict, { kind: "confirmed" }> = {
		kind: "confirmed",
		settlement: {
			...confirmation,
			TransAmount: minorUnitsToShillingText(result.amount),
		},
	};
	if (payerMsisdn) confirmedVerdict.payer_msisdn = payerMsisdn;
	return confirmedVerdict;
};

type StkReceiptVerdict = "confirmed" | "contradicted" | "unchecked";

const STK_RECEIPT_TIME_SKEW_SECONDS = 120;

const payerPartyMatches = (party: string, phoneNumber: string | null) =>
	maskedPhoneMatches(party.split("-")[0] ?? "", phoneNumber);

const completionTimeInPromptWindow = (
	completionTime: string | undefined,
	intent: Pick<PaymentIntentResponse, "created_at" | "completed_at">,
) => {
	const completedAt = completionTime
		? parseDarajaDateTime(completionTime)
		: null;
	if (completedAt === null) return null;
	const from = intent.created_at * 1000 - STK_RECEIPT_TIME_SKEW_SECONDS * 1000;
	const to =
		(intent.completed_at ?? Math.floor(realClock.now().getTime() / 1000)) *
			1000 +
		STK_RECEIPT_TIME_SKEW_SECONDS * 1000;
	return completedAt >= from && completedAt <= to;
};

const judgeStkReceipt = (
	callback: PaymentCallbackJobData,
	intent: Pick<
		PaymentIntentResponse,
		"amount" | "created_at" | "completed_at"
	> & { phone_number: string },
	result: ParsedTransactionStatusResult,
	daraja: DarajaOptions | undefined,
): StkReceiptVerdict => {
	if (result.result_code !== 0) {
		return INITIATOR_ERROR_RESULT_CODES.has(result.result_code) ||
			TEMPORARY_RESULT_CODES.has(result.result_code)
			? "unchecked"
			: "contradicted";
	}
	const receipt = result.receipt_no ?? result.transaction_id;
	const status = result.transaction_status?.trim().toLowerCase();
	if (!receipt || !status) return "unchecked";
	if (receipt !== callback.provider_receipt_number) return "contradicted";
	if (Object.hasOwn(PENDING_TRANSACTION_STATUSES, status)) return "unchecked";
	if (status !== "completed") return "contradicted";
	const creditParty = result.result_parameters.CreditPartyName;
	if (creditParty !== undefined) {
		const receiver = creditParty.split("-")[0]?.trim() ?? "";
		if (!/^\d{5,10}$/.test(receiver)) return "unchecked";
		const tillNumber =
			daraja?.transactionType === "till" ? daraja.tillNumber.trim() : null;
		if (receiver !== configuredDarajaShortCode() && receiver !== tillNumber) {
			return "contradicted";
		}
	}
	if (result.amount === undefined) return "unchecked";
	if (!isCallbackAmountAcceptable(intent.amount, result.amount)) {
		return "contradicted";
	}
	const payer = result.result_parameters.DebitPartyName;
	if (payer === undefined) return "unchecked";
	if (!payerPartyMatches(payer, intent.phone_number)) return "contradicted";
	const inWindow = completionTimeInPromptWindow(
		result.result_parameters.FinalisedTime ??
			result.result_parameters.TransactionCompletedDateTime,
		intent,
	);
	if (inWindow === null) return "unchecked";
	return inWindow ? "confirmed" : "contradicted";
};

const settleReversedPayment = async (
	context: PaymentContext & { requestId?: string },
	transaction: TransactionResponse,
	statusResult: ReturnType<typeof transactionStatusResultFields>,
	recordStatusResult: () => Promise<void>,
) => {
	const { internalAdapter, adapter } = context;
	const paymentIntentId = transaction.payment_intent_id;
	const found = await internalAdapter.findPaymentIntentById(paymentIntentId);
	const settled = await runWithClock(
		await resolveRowClock(internalAdapter, found?.test_clock_id ?? null),
		() =>
			runWithTransaction(
				adapter,
				async () => {
					if (found) await lockCustomer(adapter, found.customer_id);
					await internalAdapter.lockPaymentIntent(paymentIntentId);
					const intent =
						await internalAdapter.findPaymentIntentById(paymentIntentId);
					const existing = await internalAdapter.findRefundByProviderReference(
						transaction.provider_reference,
					);
					const inFlight = await internalAdapter.sumRefundAmountByPaymentIntent(
						paymentIntentId,
						[RefundStatus.PENDING, RefundStatus.PROCESSING],
					);
					const refundable = intent
						? computeRefundableAmount(
								intent.amount,
								await internalAdapter.sumRefundAmountByPaymentIntent(
									paymentIntentId,
									REFUND_CONSUMING_STATUSES,
								),
							)
						: 0;
					const alreadyRecorded =
						existing?.reason === RefundReason.EXTERNAL_REVERSAL &&
						stripPrefix(existing.payment_intent_id) ===
							stripPrefix(paymentIntentId);
					const skipReason =
						intent?.status !== PaymentIntentStatus.SUCCEEDED
							? "payment_not_succeeded"
							: existing
								? alreadyRecorded
									? refundable > 0
										? "recorded_partially"
										: null
									: "provider_reference_in_use"
								: inFlight > 0
									? "refund_in_flight"
									: refundable <= 0
										? "nothing_refundable"
										: null;
					const recorded =
						intent && !existing && !skipReason
							? await recordExternalReversal(
									internalAdapter,
									adapter,
									{
										paymentIntentId: intent.id,
										providerReference: transaction.provider_reference,
										amount: refundable,
										transactionMetadata: statusResult,
									},
									{ apiVersion: context.version, requestId: context.requestId },
								)
							: null;

					let reversedEvent: EventResponse | null = null;
					if (!recorded?.reversedTransaction) {
						const current = await internalAdapter.findTransactionById(
							transaction.id,
						);
						let reversed = null;
						if (
							current &&
							REVERSIBLE_TRANSACTION_STATUSES.some(
								(status) => status === current.status,
							)
						) {
							const baseMetadata = {
								...current.provider_metadata,
								...statusResult,
							};
							const reversedMetadata =
								alreadyRecorded && existing
									? {
											...baseMetadata,
											external_reversal: {
												refund_id: existing.id,
												provider_reference: transaction.provider_reference,
											},
										}
									: baseMetadata;
							reversed = await internalAdapter.updateTransactionStatusIfCurrent(
								current.id,
								REVERSIBLE_TRANSACTION_STATUSES,
								{
									status: TransactionStatus.REVERSED,
									provider_metadata: reversedMetadata,
								},
							);
						}
						if (reversed) {
							const idempotencyKey = generateEventIdempotencyKey(
								EventsEnum.TRANSACTION_REVERSED,
								reversed.id,
							);
							reversedEvent = (await internalAdapter.findEventByIdempotencyKey(
								idempotencyKey,
							))
								? null
								: await internalAdapter.createEvent({
										type: EventsEnum.TRANSACTION_REVERSED,
										data: { transaction: reversed },
										object_type: "transaction",
										object_id: reversed.id,
										api_version: context.version,
										request_id: context.requestId,
										idempotency_key: idempotencyKey,
									});
						}
					}
					await recordStatusResult();
					return {
						recorded,
						skipReason,
						unrecorded: skipReason === "recorded_partially" ? refundable : 0,
						events: [
							...(recorded?.events ?? []),
							...(reversedEvent ? [reversedEvent] : []),
						],
					};
				},
				{ requireTransaction: true },
			),
	);

	if (settled.skipReason) {
		const warnFields: LogFieldInput = {
			code: "PROVIDER_REVERSAL_NOT_RECORDED",
			reason: settled.skipReason,
			transactionId: transaction.id,
			paymentIntentId,
		};
		if (settled.unrecorded > 0) {
			warnFields.unrecordedAmount = settled.unrecorded;
		}
		context.logger.warn(
			"Daraja transaction status reports a payment reversed; marked the transaction REVERSED and recorded no external reversal",
			warnFields,
		);
	}
	for (const event of settled.events) {
		await runPostCommitEffects(
			{ context },
			{ event, scope: "transaction.external_reversal" },
		);
	}
	return settled.recorded;
};

// STRUCTURAL: takes the raw body from the shared callback route; the transaction-status decoder types it.
export const processTransactionStatusResult = async (
	context: PaymentContext & { requestId?: string },
	body: unknown,
	options?: Pick<DarajaCallbackOptions, "providerCallbackId">,
) => {
	const result = parseTransactionStatusResultBody(body);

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
					provider: DARAJA_PROVIDER_ID,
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

	if (issuedQuery.stk_receipt) {
		const { callback } = issuedQuery.stk_receipt;
		const intent = await context.internalAdapter.findPaymentIntentById(
			callback.payment_intent_id,
		);
		const intentState = intent
			? await readIntentProviderState(context.internalAdapter, intent.id)
			: null;
		const verdict =
			intent?.status === PaymentIntentStatus.SUCCEEDED &&
			intentState?.provider_transaction_id === callback.provider_transaction_id
				? judgeStkReceipt(
						callback,
						{ ...intent, phone_number: intentState.phone_number },
						result,
						darajaOptions(),
					)
				: "unchecked";
		if (verdict === "contradicted" && callback.provider_receipt_number) {
			await recordStkReceiptContradiction(
				context.options.redis,
				callback.payment_intent_id,
				callback.provider_receipt_number,
			);
		}
		if (verdict !== "confirmed") {
			context.logger?.warn(
				verdict === "contradicted"
					? "Daraja transaction status Result contradicts the receipt an STK callback reported; the receipt was not stored"
					: "Daraja transaction status Result does not confirm the receipt an STK callback reported; the receipt was not stored",
				{
					provider: {
						provider: DARAJA_PROVIDER_ID,
						providerTransactionId: callback.provider_transaction_id,
					},
				},
			);
			return {
				received: true as const,
				matched: false,
				result,
				rejection:
					verdict === "contradicted"
						? ("stk_receipt_contradicted" as const)
						: ("stk_receipt_not_confirmed" as const),
			};
		}
		if (context.internalQueues) {
			await enqueuePaymentCallback(
				context.internalQueues,
				{ ...callback, receipt_verified: true },
				{ jobId: `cb-${callback.provider_event_id}-receipt-verified` },
			);
		}
		return { received: true as const, matched: true, result };
	}

	const queriedC2BReceipt = issuedQuery.c2b_receipt
		? await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				DARAJA_PROVIDER_ID,
				DARAJA_NETWORK_ID,
				issuedQuery.c2b_receipt,
			)
		: null;
	const confirmation = issuedQuery.c2b_confirmation
		? restoreC2BConfirmation(
				issuedQuery.c2b_confirmation,
				context.secret,
				context.logger,
			)
		: queriedC2BReceipt
			? buildC2BConfirmationFromReceipt(queriedC2BReceipt)
			: null;
	if (confirmation) {
		const transactionId = confirmation.TransID;
		const verdict = judgeC2BConfirmation(confirmation, result);
		if (verdict.kind !== "confirmed") {
			if (verdict.kind === "contradicted") {
				await recordC2BContradiction(context.options.redis, transactionId);
			}
			context.logger?.warn(
				verdict.kind === "contradicted"
					? "Daraja transaction status Result contradicts the C2B payment; settling nothing and stopping its status queries"
					: "Daraja transaction status Result does not confirm the C2B payment; settling nothing",
				{
					provider: {
						provider: DARAJA_PROVIDER_ID,
						providerTransactionId: transactionId,
					},
				},
			);
			return {
				received: true as const,
				matched: false,
				result,
				rejection:
					verdict.kind === "contradicted"
						? ("c2b_contradicted" as const)
						: ("c2b_not_confirmed" as const),
			};
		}
		const receipt =
			await context.internalAdapter.findPaymentReceiptByProviderTransactionId(
				DARAJA_PROVIDER_ID,
				DARAJA_NETWORK_ID,
				transactionId,
			);
		const receiptConflicting = isConflictingC2BReceipt(receipt);
		const queried = storedC2BBinding(
			parseC2BCallbackBody(confirmation),
			context.secret,
		);
		const stored =
			receipt && !receipt.matched_invoice_id
				? receiptC2BConfirmationBinding(receipt, context.secret)
				: null;
		const differsFromReceipt =
			stored !== null && !sameC2BConfirmationBinding(stored, queried);
		if (
			receiptConflicting ||
			differsFromReceipt ||
			(await isC2BConflictRecorded(context.options.redis, transactionId))
		) {
			if (receipt && stored && differsFromReceipt) {
				await markC2BReceiptConflicting(context.internalAdapter, receipt.id, [
					c2bConflictEvidence(stored),
					c2bConflictEvidence(queried),
				]);
			}
			context.logger?.error(
				differsFromReceipt
					? "Daraja transaction status Result confirms a C2B payment whose queried confirmation names a different account, amount or payer than its stored receipt; settling nothing"
					: "Daraja transaction status Result confirms a C2B payment whose confirmations name different accounts; settling nothing",
				{
					code: "DARAJA_C2B_CONFIRMATION_CONFLICT",
					provider: {
						provider: DARAJA_PROVIDER_ID,
						providerTransactionId: transactionId,
					},
				},
			);
			return {
				received: true as const,
				matched: false,
				result,
				rejection: "c2b_conflicting_confirmations" as const,
			};
		}
		return {
			received: true as const,
			matched: true,
			c2b_settlement: verdict.settlement,
			c2b_payer_msisdn: verdict.payer_msisdn,
			result,
		};
	}

	const queriedPayout = issuedQuery.original_conversation_id
		? await context.internalAdapter.findPayoutByOriginatorConversationId(
				issuedQuery.original_conversation_id,
			)
		: null;
	if (queriedPayout) {
		const payoutResultCode = payoutResultCodeFromStatus(
			result.transaction_status,
			result.result_code,
		);
		const payoutResultQueued = Boolean(
			result.result_code === 0 &&
			context.internalQueues &&
			payoutResultCode !== null,
		);
		if (payoutResultQueued && context.internalQueues) {
			const rawResult = {
				...result,
				callback: body,
			};
			const providerEventId = hashProviderPayload({
				provider: DARAJA_PROVIDER_ID,
				kind: "payout.status",
				original_conversation_id: issuedQuery.original_conversation_id,
				transaction_status: result.transaction_status,
			});
			const queuedResult = await enqueuePayoutResult(
				context.internalQueues,
				{
					payout_id: queriedPayout.id,
					provider: DARAJA_PROVIDER_ID,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					provider_event_id: providerEventId,
					provider_event_payload_hash: hashProviderPayload(rawResult),
					source: "status",
					result_code: payoutResultCode ?? result.result_code,
					result_description: result.result_desc,
					provider_transaction_id: result.receipt_no ?? result.transaction_id,
					paid_amount: result.amount,
					...providerCallbackIdField(options?.providerCallbackId),
				},
				{
					jobId: payoutStatusResultJobId(
						providerEventId,
						result.originator_conversation_id,
					),
				},
			);
			await recordRepeatedDelivery(
				context,
				context.internalQueues.payment,
				queuedResult.id,
				options?.providerCallbackId,
			);
		}
		return {
			received: true as const,
			matched: true,
			payout_id: queriedPayout.id,
			payout_result_queued: payoutResultQueued,
			result,
		};
	}

	const queriedRefund = issuedQuery.original_conversation_id
		? await context.internalAdapter.findRefundByProviderReference(
				issuedQuery.original_conversation_id,
			)
		: null;
	if (queriedRefund) {
		const reversalStatus = mapDarajaTransactionStatus(
			result.transaction_status,
		);
		const refundResultQueued = Boolean(
			result.result_code === 0 &&
			context.internalQueues &&
			(reversalStatus === TransactionStatus.COMPLETED ||
				reversalStatus === TransactionStatus.FAILED),
		);
		if (refundResultQueued && context.internalQueues) {
			const rawResult = {
				...result,
				callback: body,
			};
			const providerEventId = hashProviderPayload({
				provider: DARAJA_PROVIDER_ID,
				kind: "reversal.status",
				original_conversation_id: issuedQuery.original_conversation_id,
				transaction_status: result.transaction_status,
			});
			const queuedResult = await enqueueRefundResult(
				context.internalQueues,
				{
					refund_id: queriedRefund.id,
					provider: DARAJA_PROVIDER_ID,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					provider_event_id: providerEventId,
					provider_event_payload_hash: hashProviderPayload(rawResult),
					result_code:
						reversalStatus === TransactionStatus.COMPLETED
							? 0
							: (result.transaction_status ?? result.result_code),
					result_description: result.result_desc,
					provider_transaction_id: result.receipt_no ?? result.transaction_id,
					reversed_amount: result.amount,
					...providerCallbackIdField(options?.providerCallbackId),
				},
				{
					jobId: refundStatusResultJobId(
						providerEventId,
						result.originator_conversation_id,
					),
				},
			);
			await recordRepeatedDelivery(
				context,
				context.internalQueues.payment,
				queuedResult.id,
				options?.providerCallbackId,
			);
		}
		return {
			received: true as const,
			matched: true,
			refund_id: queriedRefund.id,
			refund_result_queued: refundResultQueued,
			result,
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

	const eventId = hashProviderPayload({
		provider: DARAJA_PROVIDER_ID,
		kind: "transaction.status.result",
		provider_reference: providerReference,
		transaction_id: transaction.id,
		transaction_status: result.transaction_status,
		result_code: result.result_code,
	});
	const existingEvent = await context.internalAdapter.findProviderEventRecord(
		DARAJA_PROVIDER_ID,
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

	const statusResult = transactionStatusResultFields(
		result,
		options?.providerCallbackId,
	);
	let providerEventRecordId: string | undefined;
	const recordStatusResult = async (
		status: ProviderEventRecordStatus = ProviderEventRecordStatus.PROCESSED,
	) => {
		try {
			const providerEventRecord = await runInSavepoint(() =>
				context.internalAdapter.createProviderEventRecord({
					provider: DARAJA_PROVIDER_ID,
					provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
					event_id: eventId,
					event_type: "transaction.status.result",
					raw_payload: serializeProviderPayload(redactCallbackBody(body)),
					payload_hash: hashProviderPayload(body),
					status,
					processed_at: realClock.now(),
				}),
			);
			providerEventRecordId = providerEventRecord?.id;
		} catch (error) {
			if (!isUniqueConstraintViolation(error)) {
				throw error;
			}
		}
	};

	if (
		transaction.type === Transaction.PAYMENT &&
		REVERSIBLE_TRANSACTION_STATUSES.some(
			(status) => status === transaction.status,
		) &&
		mappedStatus === TransactionStatus.REVERSED
	) {
		const reversal = await settleReversedPayment(
			context,
			transaction,
			statusResult,
			recordStatusResult,
		);
		return {
			received: true as const,
			matched: true,
			transaction_id: transaction.id,
			refund_id: reversal?.refund.id,
			result,
		};
	}

	const updated =
		await context.internalAdapter.updateTransactionStatusIfCurrent(
			transaction.id,
			PROVIDER_REPORT_SOURCES[mappedStatus],
			{
				status: mappedStatus,
				provider_metadata: {
					...transaction.provider_metadata,
					...statusResult,
				},
			},
		);
	if (!updated) {
		context.logger?.warn(
			"Ignoring Daraja transaction status Result: the transaction cannot move to the reported status",
			{
				code: "DARAJA_TRANSACTION_STATUS_RESULT_IGNORED",
				transactionId: transaction.id,
				currentStatus: transaction.status,
				reportedStatus: mappedStatus,
				provider: {
					provider: DARAJA_PROVIDER_ID,
					providerTransactionId: providerReference,
				},
			},
		);
	}
	await recordStatusResult(
		updated
			? ProviderEventRecordStatus.PROCESSED
			: ProviderEventRecordStatus.IGNORED,
	);

	if (!updated) {
		return {
			received: true as const,
			matched: true,
			transaction_id: transaction.id,
			provider_event_record_id: providerEventRecordId,
			result,
			rejection: "transaction_status_not_allowed" as const,
		};
	}

	return {
		received: true as const,
		matched: true,
		transaction_id: transaction.id,
		provider_event_record_id: providerEventRecordId,
		result,
	};
};

// STRUCTURAL: the raw `Result` body is indistinguishable from a status result until correlation succeeds.
export const processReversalResult = async (
	context: DarajaProcessingContext &
		Pick<PaymentContext, "options"> &
		Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
	options?: Pick<DarajaCallbackOptions, "providerCallbackId">,
) => {
	const result = parseTransactionStatusResultBody(body);
	const originatorId = result.originator_conversation_id;

	if (!originatorId || !context.internalQueues) {
		return { received: true as const, matched: false, result };
	}

	const match = await findReversalRequest(
		context.internalAdapter,
		context.options.redis,
		originatorId,
	);

	if (!match) {
		return { received: true as const, matched: false, result };
	}
	const { refund } = match;

	const storedConversationId = match.request?.conversation_id;
	if (storedConversationId && storedConversationId !== result.conversation_id) {
		context.logger?.warn(
			"Ignoring Daraja reversal Result: ConversationID does not match the reversal request",
			{
				provider: {
					provider: DARAJA_PROVIDER_ID,
					providerTransactionId: originatorId,
				},
			},
		);
		return { received: true as const, matched: false, result };
	}

	const rawResult = {
		...result,
		callback: body,
	};
	const providerEventId = hashProviderPayload({
		provider: DARAJA_PROVIDER_ID,
		kind: "reversal.result",
		originator_conversation_id: originatorId,
		result_code: result.result_code,
	});

	const refundResultJob: Parameters<typeof enqueueRefundResult>[1] = {
		refund_id: refund.id,
		provider: DARAJA_PROVIDER_ID,
		provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
		provider_event_id: providerEventId,
		provider_event_payload_hash: hashProviderPayload(rawResult),
		result_code: result.result_code,
		result_description: result.result_desc,
		provider_transaction_id: result.transaction_id,
		reversed_amount: result.amount,
		...providerCallbackIdField(options?.providerCallbackId),
	};
	if (match.retired) {
		refundResultJob.retired_attempt = true;
		refundResultJob.retired_originator_conversation_id = originatorId;
		refundResultJob.retired_reversal_amount = match.request?.reversal_amount;
	}
	const queuedResult = await enqueueRefundResult(
		context.internalQueues,
		refundResultJob,
	);
	await recordRepeatedDelivery(
		context,
		context.internalQueues.payment,
		queuedResult.id,
		options?.providerCallbackId,
	);

	return {
		received: true as const,
		matched: true,
		refund_id: refund.id,
		result,
	};
};

// STRUCTURAL: the C2B validation route's body is `z.unknown()`; the C2B decoder types it.
export const processC2BValidation = async (
	context: DarajaProcessingContext &
		Pick<PaymentContext, "options" | "secret"> &
		Partial<Pick<PaymentContext, "logger">>,
	body: unknown,
) => {
	const callback = parseC2BCallbackBody(body);
	const result = await evaluateC2BValidation(context, callback);
	if (String(result.validation_response.ResultCode) === "0") {
		try {
			await recordC2BValidationBinding(
				context.options.redis,
				context.secret,
				callback,
			);
		} catch (error) {
			context.logger?.warn(
				"Daraja C2B validation binding skipped: Redis call failed; the confirmation is checked without it",
				{
					provider: {
						provider: DARAJA_PROVIDER_ID,
						providerTransactionId: callback.transaction_id,
					},
					error:
						error instanceof Error
							? { name: error.name, message: error.message }
							: { message: String(error) },
				},
			);
		}
	}

	return {
		received: true as const,
		callback,
		...result,
	};
};

export const settlesC2BConfirmation = (
	invoice: Pick<InvoiceResponse, "status" | "amount_due">,
	callback: Pick<ParsedC2BCallback, "transaction_amount">,
) =>
	isWholeShillingAmount(callback.transaction_amount) &&
	(invoice.status === InvoiceStatus.PAID ||
		invoice.status === InvoiceStatus.VOID ||
		((invoice.status === InvoiceStatus.OPEN ||
			invoice.status === InvoiceStatus.UNCOLLECTIBLE) &&
			quantizeToShillingMinorUnits(invoice.amount_due) ===
				callback.transaction_amount));

export const fundsBalanceFromC2BConfirmation = (
	invoice: Pick<InvoiceResponse, "status" | "amount_due">,
	callback: Pick<ParsedC2BCallback, "transaction_amount">,
) =>
	isWholeShillingAmount(callback.transaction_amount) &&
	(invoice.status === InvoiceStatus.OPEN ||
		invoice.status === InvoiceStatus.UNCOLLECTIBLE) &&
	quantizeToShillingMinorUnits(invoice.amount_due) !==
		callback.transaction_amount;

export interface C2BConfirmationMatchOptions {
	holdForVerification?: boolean;
	adapterHint?: ReceiptAdapterHint;
	pushPromptReference?: string;
	pushPromptAttemptId?: string;
	matchKeys?: readonly string[];
	confirmedPayerMsisdn?: string;
}

export interface C2BConfirmationResult {
	received: true;
	callback: ParsedC2BCallback;
	handled: boolean;
	matched: boolean;
	duplicate: boolean;
	rejection?: "short_code_mismatch";
	pending_verification?: true;
	partial?: true;
	receipt_id?: string;
	receipt_unverified?: boolean;
	receipt_conflicting?: boolean;
	match_step?: ReceiptMatchStep;
	match_target?: "payment_intent" | "invoice" | "customer";
	invoice_id?: string;
	customer_id?: string;
	payment_intent_id?: string;
	attempt_id?: string;
	transaction_record_id?: string;
}

// STRUCTURAL: the C2B confirmation route's body is `z.unknown()`; the C2B decoder types it.
export const processC2BConfirmation = async (
	context: DarajaProcessingContext,
	body: unknown,
	options?: C2BConfirmationMatchOptions,
): Promise<C2BConfirmationResult> => {
	const callback = parseC2BCallbackBody(body);

	const shortCode = darajaPaybillShortCode();
	if (
		shortCode === null
			? !options?.holdForVerification
			: callback.business_short_code !== shortCode
	) {
		return {
			received: true as const,
			callback,
			handled: true,
			matched: false,
			duplicate: false,
			rejection: "short_code_mismatch" as const,
		};
	}

	if (options?.holdForVerification) {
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
			DARAJA_PROVIDER_ID,
			DARAJA_NETWORK_ID,
			callback.transaction_id,
		);
	const receiptUnverified = existingReceipt
		? isUnverifiedPaymentReceipt(existingReceipt)
		: false;
	const receiptConflicting = existingReceipt
		? isConflictingC2BReceipt(existingReceipt)
		: false;

	if (
		existingReceipt &&
		(receiptConflicting ||
			existingReceipt.matched_invoice_id ||
			existingReceipt.payment_intent_id)
	) {
		return {
			received: true as const,
			callback,
			handled: true,
			matched: Boolean(existingReceipt.matched_invoice_id),
			duplicate: true,
			receipt_id: existingReceipt.id,
			receipt_unverified: receiptUnverified,
			receipt_conflicting: receiptConflicting,
			invoice_id: existingReceipt.matched_invoice_id ?? undefined,
			payment_intent_id: existingReceipt.payment_intent_id ?? undefined,
			transaction_record_id: existingReceipt.transaction_record_id ?? undefined,
		};
	}

	const match = await matchReceipt(context.internalAdapter, {
		provider: DARAJA_PROVIDER_ID,
		network: DARAJA_NETWORK_ID,
		currency: Currency.KES,
		adapterHint: options?.adapterHint,
		pushPromptReference: options?.pushPromptReference,
		pushPromptAttemptId: options?.pushPromptAttemptId,
		resolvePushPromptIntent: async () => {
			const recordedBy =
				await context.internalAdapter.findPaymentIntentByProviderTransactionId(
					"DARAJA",
					callback.transaction_id,
				);
			const recordedProvider = recordedBy
				? ((await context.internalAdapter.findPaymentIntentPayer(recordedBy.id))
						?.provider ?? DARAJA_PROVIDER_ID)
				: null;
			if (
				recordedBy?.status === PaymentIntentStatus.SUCCEEDED &&
				recordedProvider === DARAJA_PROVIDER_ID
			) {
				return recordedBy.id;
			}
			if (!context.adapter) return null;
			return findStkPaymentIntentForReceipt(
				context.adapter,
				{
					provider_transaction_id: callback.transaction_id,
					payment_reference: callback.bill_ref_number,
					amount: callback.transaction_amount,
					normalized_payer_phone_number:
						callback.normalized_msisdn ?? options?.confirmedPayerMsisdn ?? null,
					payer_is_masked: callback.msisdn_is_masked,
					occurred_at: callback.transaction_at,
				},
				[PaymentIntentStatus.SUCCEEDED],
			);
		},
		matchKeys: [
			...(options?.matchKeys ?? []),
			...(callback.bill_ref_number
				? [
						callback.bill_ref_number,
						callback.bill_ref_number.replace(/\s+/g, "").toUpperCase(),
					]
				: []),
		],
		invoiceReference: callback.invoice_number,
		accountReference: callback.bill_ref_number,
	});

	const existingFields = existingReceipt
		? {
				duplicate: true,
				receipt_id: existingReceipt.id,
				receipt_unverified: receiptUnverified,
			}
		: { duplicate: false };

	if (match.target === "payment_intent") {
		return {
			received: true as const,
			callback,
			handled: false,
			matched: true,
			...existingFields,
			match_step: match.step,
			match_target: "payment_intent" as const,
			payment_intent_id: match.paymentIntent.id,
			attempt_id: match.attempt?.id,
			invoice_id:
				match.invoice?.id ?? match.paymentIntent.invoice_id ?? undefined,
		};
	}

	if (match.target === "invoice") {
		if (settlesC2BConfirmation(match.invoice, callback)) {
			return {
				received: true as const,
				callback,
				handled: false,
				matched: true,
				...existingFields,
				match_step: match.step,
				match_target: "invoice" as const,
				invoice_id: match.invoice.id,
				payment_intent_id: match.invoice.payment_intent_id ?? undefined,
			};
		}
		if (fundsBalanceFromC2BConfirmation(match.invoice, callback)) {
			return {
				received: true as const,
				callback,
				handled: false,
				matched: true,
				partial: true as const,
				...existingFields,
				match_step: match.step,
				match_target: "invoice" as const,
				invoice_id: match.invoice.id,
			};
		}
	}

	if (
		match.target === "customer" &&
		isPayableTopUpAmount(callback.transaction_amount)
	) {
		return {
			received: true as const,
			callback,
			handled: false,
			matched: true,
			...existingFields,
			match_step: match.step,
			match_target: "customer" as const,
			customer_id: match.customer.id,
		};
	}

	if (existingReceipt) {
		return {
			received: true as const,
			callback,
			handled: true,
			matched: false,
			duplicate: true,
			receipt_id: existingReceipt.id,
			receipt_unverified: receiptUnverified,
			receipt_conflicting: false,
			match_step: "unmatched" as const,
			invoice_id: undefined,
			payment_intent_id: undefined,
			transaction_record_id: existingReceipt.transaction_record_id ?? undefined,
		};
	}

	return {
		received: true as const,
		callback,
		handled: false,
		matched: false,
		duplicate: false,
		match_step: "unmatched" as const,
	};
};

const processInterimResult = async (
	context: DarajaProcessingContext & Partial<Pick<PaymentContext, "logger">>,
	result: ParsedTransactionStatusResult,
): Promise<ProcessDarajaCallbackResult> => {
	const refund = result.originator_conversation_id
		? await context.internalAdapter.findRefundByProviderReference(
				result.originator_conversation_id,
			)
		: null;
	context.logger?.info(
		`Daraja Result with ResultType ${result.result_type} is not final; changing nothing`,
		{
			provider: {
				provider: DARAJA_PROVIDER_ID,
				providerTransactionId: result.originator_conversation_id,
			},
		},
	);
	const interimOutcome: Extract<
		ProcessDarajaCallbackResult,
		{ kind: "interim_result" }
	> = {
		kind: "interim_result",
		received: true,
		result,
	};
	if (refund) interimOutcome.refund_id = refund.id;
	return interimOutcome;
};

const issuedRequestFor = async (
	context: Pick<PaymentContext, "options">,
	originatorConversationId: string,
) =>
	originatorConversationId
		? findIssuedRequest(context.options.redis, originatorConversationId)
		: null;

const refuseConversationMismatch = (
	context: Pick<PaymentContext, "logger">,
	label: string,
	originatorConversationId: string,
) =>
	context.logger?.warn(
		`Ignoring Daraja ${label} Result: ConversationID does not match the request`,
		{
			provider: {
				provider: DARAJA_PROVIDER_ID,
				providerTransactionId: originatorConversationId,
			},
		},
	);

const payoutResultCodeFromStatus = (
	transactionStatus: string | undefined,
	resultCode: number | string,
): number | string | null => {
	const mapped = mapDarajaTransactionStatus(transactionStatus);
	if (mapped === TransactionStatus.COMPLETED) return 0;
	if (mapped === TransactionStatus.FAILED) {
		return transactionStatus ?? resultCode;
	}
	return null;
};

// STRUCTURAL: parses the raw Daraja B2C Result callback body via parseB2CResult.
const processB2CResult = async (
	context: PaymentContext & { requestId?: string },
	issued: IssuedRequest,
	body: unknown,
	options?: Pick<DarajaCallbackOptions, "providerCallbackId">,
): Promise<ProcessDarajaCallbackResult> => {
	const result = parseB2CResult(body);
	if (
		issued.conversation_id &&
		issued.conversation_id !== result.conversation_id
	) {
		refuseConversationMismatch(
			context,
			"B2C",
			result.originator_conversation_id,
		);
		return {
			kind: "b2c_result",
			received: true,
			matched: false,
			interim: false,
			result,
			rejection: "conversation_mismatch",
		};
	}

	const interim = result.result_type !== 0;
	if (interim) {
		return {
			kind: "b2c_result",
			received: true,
			matched: true,
			interim,
			result,
		};
	}

	const floatRecorded = await recordB2CAccountFunds(
		context.options.redis,
		result,
	);
	if (floatRecorded) {
		await publishAccountBalanceUpdated(context, floatRecorded);
	}

	const payout =
		await context.internalAdapter.findPayoutByOriginatorConversationId(
			result.originator_conversation_id,
		);
	if (payout && context.internalQueues) {
		const providerEventId = hashProviderPayload({
			provider: DARAJA_PROVIDER_ID,
			kind: "payout.result",
			originator_conversation_id: result.originator_conversation_id,
			result_code: result.result_code,
		});
		const queued = await enqueuePayoutResult(context.internalQueues, {
			payout_id: payout.id,
			provider: DARAJA_PROVIDER_ID,
			provider_account_id: DARAJA_PROVIDER_ACCOUNT_ID,
			provider_event_id: providerEventId,
			provider_event_payload_hash: hashProviderPayload({
				...result,
				callback: body,
			}),
			source: "result",
			result_code: result.result_code,
			result_description: result.result_desc,
			provider_transaction_id: result.transaction_receipt,
			paid_amount: result.amount,
			receiver_party_public_name: result.receiver_party_public_name,
			utility_account_funds: result.utility_account_funds,
			working_account_funds: result.working_account_funds,
			charges_paid_account_funds: result.charges_paid_account_funds,
			completed_at: result.completed_at,
			...providerCallbackIdField(options?.providerCallbackId),
		});
		await recordRepeatedDelivery(
			context,
			context.internalQueues.payment,
			queued.id,
			options?.providerCallbackId,
		);
	}

	const b2cOutcome: Extract<
		ProcessDarajaCallbackResult,
		{ kind: "b2c_result" }
	> = {
		kind: "b2c_result",
		received: true,
		matched: true,
		interim,
		result,
	};
	if (payout) b2cOutcome.payout_id = payout.id;
	return b2cOutcome;
};

// STRUCTURAL: parses the raw Daraja Account Balance Result callback body via parseAccountBalanceResult.
const processAccountBalanceResult = async (
	context: PaymentContext & { requestId?: string },
	issued: IssuedRequest,
	body: unknown,
): Promise<ProcessDarajaCallbackResult> => {
	const result = parseAccountBalanceResult(body);
	const app = issued.app ?? "primary";
	if (
		issued.conversation_id &&
		issued.conversation_id !== result.conversation_id
	) {
		refuseConversationMismatch(
			context,
			"Account Balance",
			result.originator_conversation_id,
		);
		return {
			kind: "account_balance_result",
			received: true,
			matched: false,
			interim: false,
			app,
			result,
			rejection: "conversation_mismatch",
		};
	}

	const interim = result.result_type !== 0;
	if (result.success && !interim) {
		const recorded = await recordLastAccountBalance(
			context.options.redis,
			app,
			result,
		);
		await publishAccountBalanceUpdated(context, recorded);
	}
	return {
		kind: "account_balance_result",
		received: true,
		matched: true,
		interim,
		app,
		result,
	};
};

// STRUCTURAL: parses the raw Daraja Result callback body via parseTransactionStatusResultBody to route by issued request kind.
const processIssuedResult = async (
	context: PaymentContext & { requestId?: string },
	body: unknown,
	options?: Pick<DarajaCallbackOptions, "providerCallbackId">,
): Promise<ProcessDarajaCallbackResult | null> => {
	const { originator_conversation_id } = parseTransactionStatusResultBody(body);
	const issued = await issuedRequestFor(context, originator_conversation_id);
	switch (issued?.kind) {
		case "b2c":
			return processB2CResult(context, issued, body, options);
		case "account_balance":
			return processAccountBalanceResult(context, issued, body);
		default:
			return null;
	}
};

const timeoutBodySchema = z.object({
	OriginatorConversationID: z.string().trim().min(1).optional(),
	Result: z
		.object({
			OriginatorConversationID: z.string().trim().min(1).optional(),
		})
		.optional(),
});

const processIssuedTimeout = async (
	context: Pick<
		PaymentContext,
		"options" | "internalAdapter" | "internalQueues"
	>,
	body: unknown,
): Promise<ProcessDarajaCallbackResult | null> => {
	const parsed = timeoutBodySchema.safeParse(body);
	const originatorConversationId =
		parsed.data?.OriginatorConversationID ??
		parsed.data?.Result?.OriginatorConversationID;
	if (!originatorConversationId) return null;
	const issued = await issuedRequestFor(context, originatorConversationId);
	switch (issued?.kind) {
		case "b2c": {
			const payout =
				await context.internalAdapter.findPayoutByOriginatorConversationId(
					originatorConversationId,
				);
			if (payout && context.internalQueues) {
				await enqueuePayoutCheckJob(context.internalQueues, {
					payout_id: payout.id,
				});
			}
			const timeoutOutcome: Extract<
				ProcessDarajaCallbackResult,
				{ kind: "b2c_timeout" }
			> = {
				kind: "b2c_timeout",
				received: true,
				matched: true,
				originator_conversation_id: originatorConversationId,
			};
			if (payout) timeoutOutcome.payout_id = payout.id;
			return timeoutOutcome;
		}
		case "account_balance":
			return {
				kind: "account_balance_timeout",
				received: true,
				matched: true,
				app: issued.app ?? "primary",
				originator_conversation_id: originatorConversationId,
			};
		default:
			return null;
	}
};

// STRUCTURAL: the router peeks at the raw body's envelope key to choose a decoder.
export const processDarajaCallback = async (
	context: PaymentContext & { requestId?: string },
	body: unknown,
	options?: DarajaCallbackOptions,
): Promise<ProcessDarajaCallbackResult> => {
	switch (darajaCallbackEnvelope(body)) {
		case "stk": {
			const result = await processStkCallback(context, body, options);
			return {
				kind: "stk",
				...result,
			};
		}
		case "result": {
			const issued = await processIssuedResult(context, body, options);
			if (issued) return issued;

			const parsed = parseTransactionStatusResultBody(body);
			if (parsed.result_type !== 0) {
				return processInterimResult(context, parsed);
			}

			const reversal = await processReversalResult(context, body, options);
			if (reversal.matched) {
				return {
					kind: "reversal",
					...reversal,
				};
			}

			const result = await processTransactionStatusResult(
				context,
				body,
				options,
			);
			return {
				kind: "transaction_status",
				...result,
			};
		}
		case "c2b": {
			const result = await processC2BValidation(context, body);
			return {
				kind: "c2b",
				...result,
			};
		}
		case "unknown": {
			const issuedTimeout = await processIssuedTimeout(context, body);
			if (issuedTimeout) return issuedTimeout;
			return {
				kind: "transaction_status_timeout",
				received: true,
				timeout: normalizeTransactionStatusTimeout(body),
			};
		}
	}
};

const receiptTransactionTypeSchema = z.object({
	transaction_type: z.string().min(1),
});

const buildC2BConfirmationFromReceipt = (
	receipt: PaymentReceiptRecord,
): C2BCallbackBody => ({
	TransactionType:
		receiptTransactionTypeSchema.safeParse(receipt.raw.callback).data
			?.transaction_type ?? "Pay Bill",
	TransID: receipt.provider_transaction_id,
	TransTime: receipt.provider_transaction_time,
	TransAmount: minorUnitsToShillingText(receipt.amount),
	BusinessShortCode: receipt.account,
	BillRefNumber: receipt.payment_reference,
	InvoiceNumber: receipt.receiver_reference ?? "",
	OrgAccountBalance: receipt.account_balance_snapshot ?? "",
	ThirdPartyTransID: receipt.external_reference ?? "",
	MSISDN: receipt.payer_phone_number,
	FirstName: receipt.payer_first_name ?? "",
	MiddleName: receipt.payer_middle_name ?? "",
	LastName: receipt.payer_last_name ?? "",
});

export const buildC2BConfirmationFromPull = (
	pull: ParsedPullTransaction,
	options?: { shortCode?: string; nowMs?: number },
): C2BCallbackBody => ({
	TransactionType: "Pay Bill",
	TransID: pull.transaction_id,
	TransTime: formatDarajaTimestamp(
		pull.transaction_at ?? options?.nowMs ?? realClock.now().getTime(),
	),
	TransAmount: minorUnitsToShillingText(pull.amount),
	BusinessShortCode: normalizeShortCode(
		options?.shortCode ?? configuredDarajaShortCode(),
	),
	BillRefNumber: pull.bill_ref_number,
	InvoiceNumber: "",
	OrgAccountBalance: "",
	ThirdPartyTransID: "",
	MSISDN: pull.msisdn,
	FirstName: "",
	MiddleName: "",
	LastName: "",
});

export const matchPulledTransaction = async (
	context: DarajaProcessingContext,
	pull: ParsedPullTransaction,
	options?: { shortCode?: string },
) =>
	processC2BConfirmation(context, buildC2BConfirmationFromPull(pull, options));

export const c2bValidationOutcome = (
	callback: Pick<ParsedC2BCallback, "transaction_id" | "transaction_amount">,
	response: Pick<C2BValidationResponseBody, "ResultCode">,
): CallbackLogOutcome => {
	const accepted = String(response.ResultCode) === "0";
	return {
		kind: DarajaCallbackKind.C2B_VALIDATION,
		outcome: accepted
			? ProviderCallbackOutcome.PROCESSED
			: ProviderCallbackOutcome.REFUSED,
		outcome_code: accepted ? null : response.ResultCode,
		provider_code: response.ResultCode,
		provider_reference: callback.transaction_id,
		amount: callback.transaction_amount,
	};
};

const timeoutOriginator = z
	.object({ OriginatorConversationID: z.string() })
	.transform((timeout) => timeout.OriginatorConversationID);

export const darajaCallbackOutcome = (
	result: ProcessDarajaCallbackResult,
): CallbackLogOutcome => {
	switch (result.kind) {
		case "stk": {
			const fields = {
				kind: DarajaCallbackKind.STK,
				provider_code: result.callback.result_code,
				provider_reference: result.callback.checkout_request_id,
				receipt_number: result.callback.provider_receipt_number,
				amount: result.callback.amount,
				payment_intent_id: result.payment_intent_id,
			};
			if (result.matched) {
				return { ...fields, outcome: ProviderCallbackOutcome.RECEIVED };
			}
			return result.rejection
				? {
						...fields,
						outcome: ProviderCallbackOutcome.UNMATCHED,
						outcome_code: result.rejection,
					}
				: {
						...fields,
						outcome: ProviderCallbackOutcome.DROPPED,
						outcome_code: "queue_unavailable",
					};
		}
		case "reversal":
			return {
				kind: DarajaCallbackKind.REVERSAL,
				outcome: ProviderCallbackOutcome.RECEIVED,
				provider_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				amount: result.result.amount,
				refund_id: result.refund_id,
			};
		case "transaction_status": {
			const fields = {
				kind: DarajaCallbackKind.TRANSACTION_STATUS,
				provider_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				amount: result.result.amount,
				refund_id: result.refund_id,
				provider_event_record_id: result.provider_event_record_id,
			};
			if (result.rejection === "unknown_originator_conversation") {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.REFUSED,
					outcome_code: result.rejection,
				};
			}
			if (result.duplicate) {
				return { ...fields, outcome: ProviderCallbackOutcome.DUPLICATE };
			}
			if (result.refund_result_queued || result.payout_result_queued) {
				return { ...fields, outcome: ProviderCallbackOutcome.RECEIVED };
			}
			return {
				...fields,
				outcome: result.matched
					? ProviderCallbackOutcome.PROCESSED
					: ProviderCallbackOutcome.UNMATCHED,
			};
		}
		case "c2b":
			return c2bValidationOutcome(result.callback, result.validation_response);
		case "c2b_confirmation":
			return {
				kind: DarajaCallbackKind.C2B_CONFIRMATION,
				outcome: result.duplicate
					? ProviderCallbackOutcome.DUPLICATE
					: result.matched
						? ProviderCallbackOutcome.PROCESSED
						: ProviderCallbackOutcome.UNMATCHED,
				provider_reference: result.callback.transaction_id,
				receipt_number: result.callback.transaction_id,
				amount: result.callback.transaction_amount,
				payment_intent_id: result.payment_intent_id,
				payment_receipt_id: result.receipt_id,
			};
		case "transaction_status_timeout":
			return {
				kind: DarajaCallbackKind.TRANSACTION_STATUS_TIMEOUT,
				outcome: ProviderCallbackOutcome.UNMATCHED,
				provider_reference:
					timeoutOriginator.safeParse(result.timeout).data ?? null,
			};
		case "b2c_result": {
			const fields = {
				kind: DarajaCallbackKind.B2C_RESULT,
				provider_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number: result.result.transaction_receipt,
				amount: result.result.amount,
			};
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			return result.interim
				? {
						...fields,
						outcome: ProviderCallbackOutcome.INTERIM_RESULT,
						outcome_code: `result_type_${result.result.result_type}`,
					}
				: { ...fields, outcome: ProviderCallbackOutcome.PROCESSED };
		}
		case "b2c_timeout":
			return {
				kind: DarajaCallbackKind.B2C_RESULT,
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "timeout",
				provider_reference: result.originator_conversation_id,
			};
		case "account_balance_result": {
			const fields = {
				kind: DarajaCallbackKind.ACCOUNT_BALANCE_RESULT,
				provider_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
			};
			if (result.rejection) {
				return {
					...fields,
					outcome: ProviderCallbackOutcome.UNMATCHED,
					outcome_code: result.rejection,
				};
			}
			return result.interim
				? {
						...fields,
						outcome: ProviderCallbackOutcome.INTERIM_RESULT,
						outcome_code: `result_type_${result.result.result_type}`,
					}
				: { ...fields, outcome: ProviderCallbackOutcome.PROCESSED };
		}
		case "account_balance_timeout":
			return {
				kind: DarajaCallbackKind.ACCOUNT_BALANCE_RESULT,
				outcome: ProviderCallbackOutcome.PROCESSED,
				outcome_code: "timeout",
				provider_reference: result.originator_conversation_id,
			};
		case "interim_result":
			return {
				kind: result.refund_id
					? DarajaCallbackKind.REVERSAL
					: DarajaCallbackKind.TRANSACTION_STATUS,
				outcome: ProviderCallbackOutcome.INTERIM_RESULT,
				outcome_code: `result_type_${result.result.result_type}`,
				provider_code: result.result.result_code,
				provider_reference: result.result.originator_conversation_id,
				receipt_number:
					result.result.receipt_no ?? result.result.transaction_id,
				refund_id: result.refund_id,
			};
	}
};
