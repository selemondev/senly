import { ApiError, createProviderError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { ENV } from "@senly/std-env";
import type { Status } from "better-call";

import { minorUnitsToShillings } from "@/core/payments/money-scale";
import { $fetch as defaultFetch } from "@/core/utils/fetch";

import {
	buildC2BValidationResponse,
	c2bRegisterUrlsRequestSchema,
	c2bSimulateRequestSchema,
	parseC2BCallbackBody,
	parsePullTransactionsResponse,
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
	pullRegisterUrlsRequestSchema,
	pullTransactionsRequestSchema,
	reversalRequestSchema,
	stkPushRequestSchema,
	stkQueryRequestSchema,
	transactionStatusQueryRequestSchema,
} from "./contracts";
import { resolveSecurityCredential } from "./security-credential";
import type {
	C2BRegisterUrlsRequest,
	C2BRegisterUrlsResponse,
	C2BSimulateRequest,
	C2BSimulateResponse,
	PullRegisterUrlsRequest,
	PullRegisterUrlsResponse,
	PullTransactionsRequest,
	PullTransactionsResponse,
	ReversalRequest,
	ReversalResponse,
	STKPushRequest,
	STKPushResponse,
	STKQueryRequest,
	STKQueryResponse,
	TransactionStatusQueryRequest,
	TransactionStatusQueryResponse,
} from "./types";
import {
	generatePassword,
	generateTimestamp,
	normalizePhoneNumber,
	normalizeShortCode,
	resolveC2BUrls,
	resolveCallbackUrl,
	resolvePublicBaseUrl,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
} from "./utils";
export const DarajaProviderError = (
	rawCode: string | number,
	status?: number,
): never => {
	const { error } = createProviderError(PaymentProviders.DARAJA, rawCode);
	throw new ApiError(
		error.message,
		error.code,
		(status ?? error.statusCode) as Status,
		{ type: error.type, details: error.details },
	);
};
export const createDarajaClient = (config?: {
	baseURL?: string;
	/** Read per request, ahead of `baseURL`: the handler may infer it from the first request. */
	getBaseURL?: () => string | undefined;
	/** Read per request: the dev tunnel connects after the client is built. */
	getTunnelURL?: () => string | undefined;
	/** Injectable for tests; defaults to the shared Daraja `$fetch`. */
	fetch?: typeof defaultFetch;
}) => {
	const $fetch = config?.fetch ?? defaultFetch;
	const baseURL = () => config?.getBaseURL?.() ?? config?.baseURL;
	const stkPush = async (request: STKPushRequest): Promise<STKPushResponse> => {
		const input = stkPushRequestSchema.parse(request);
		const timestamp = generateTimestamp();
		const password = generatePassword(timestamp);
		const phoneNumber = normalizePhoneNumber(input.phone_number);
		const baseCallbackUrl = resolveCallbackUrl(
			baseURL(),
			config?.getTunnelURL?.(),
		);
		// Opt-in per-transaction token as a query param on the CallBackURL. The
		// callback route re-derives and verifies it (defense-in-depth on top of the
		// IP allowlist). Absent token → unchanged URL.
		const callbackUrl = input.callback_token
			? `${baseCallbackUrl}?t=${encodeURIComponent(input.callback_token)}`
			: baseCallbackUrl;

		const payload = {
			BusinessShortCode: ENV.DARAJA_BUSINESS_SHORT_CODE,
			Password: password,
			Timestamp: timestamp,
			TransactionType: "CustomerPayBillOnline",
			// Internal amounts are minor units (cents); M-PESA takes whole shillings.
			Amount: minorUnitsToShillings(request.amount),
			PartyA: phoneNumber,
			PartyB: ENV.DARAJA_BUSINESS_SHORT_CODE,
			PhoneNumber: phoneNumber,
			CallBackURL: callbackUrl,
			AccountReference: input.account_reference.slice(0, 12),
			TransactionDesc: (input.transaction_desc ?? "Payment").slice(0, 13),
		};

		const response = await $fetch(`/mpesa/stkpush/v1/processrequest`, {
			method: "POST",
			body: JSON.stringify(payload),
		});
		if (!response.data || response.error?.status) {
			DarajaProviderError(response.error!.status, response.error?.status);
		}

		return response.data as STKPushResponse;
	};

	/** Query an STK Push's status; use when its callback never arrived. */
	const stkQuery = async (
		request: STKQueryRequest,
	): Promise<STKQueryResponse> => {
		const input = stkQueryRequestSchema.parse(request);
		const timestamp = generateTimestamp();
		const password = generatePassword(timestamp);

		const payload = {
			BusinessShortCode: ENV.DARAJA_BUSINESS_SHORT_CODE,
			Password: password,
			Timestamp: timestamp,
			CheckoutRequestID: input.checkout_request_id,
		};

		const response = await $fetch(`/mpesa/stkpushquery/v1/query`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(response.error!.status, response.error?.status);
		}

		return response.data as STKQueryResponse;
	};

	const registerC2BUrls = async (
		request: C2BRegisterUrlsRequest,
	): Promise<C2BRegisterUrlsResponse> => {
		const input = c2bRegisterUrlsRequestSchema.parse(request);
		const urls = resolveC2BUrls(
			resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
			input,
		);
		const payload = {
			ShortCode: normalizeShortCode(input.short_code),
			ResponseType: input.response_type,
			ConfirmationURL: urls.confirmation_url,
			ValidationURL: urls.validation_url,
		};

		const response = await $fetch(`/mpesa/c2b/v2/registerurl`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as C2BRegisterUrlsResponse;
	};

	const simulateC2B = async (
		request: C2BSimulateRequest,
	): Promise<C2BSimulateResponse> => {
		const input = c2bSimulateRequestSchema.parse(request);
		const payload = {
			ShortCode: Number(normalizeShortCode(input.short_code)),
			CommandID: input.command_id,
			// Internal amounts are minor units (cents); M-PESA takes whole shillings.
			Amount: minorUnitsToShillings(input.amount),
			Msisdn: Number(normalizePhoneNumber(input.msisdn)),
			BillRefNumber: input.bill_ref_number ?? "",
		};

		const response = await $fetch(`/mpesa/c2b/v2/simulate`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as C2BSimulateResponse;
	};

	/** One-time registration of the Pull callback for a live C2B shortcode. */
	const registerPullUrls = async (
		request: PullRegisterUrlsRequest,
	): Promise<PullRegisterUrlsResponse> => {
		const input = pullRegisterUrlsRequestSchema.parse(request);
		const payload = {
			ShortCode: normalizeShortCode(input.short_code),
			RequestType: "Pull",
			NominatedNumber: input.nominated_number,
			CallBackURL: input.callback_url,
		};

		const response = await $fetch(`/pulltransactions/v1/register`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as PullRegisterUrlsResponse;
	};

	/**
	 * Query one page of pulled C2B transactions. The window is capped at 48h by
	 * Daraja; `offset` is row-offset pagination — loop, incrementing it, until a
	 * page returns fewer rows than the page size (or ResponseCode 1001 = empty).
	 */
	const pullTransactions = async (
		request: PullTransactionsRequest,
	): Promise<PullTransactionsResponse> => {
		const input = pullTransactionsRequestSchema.parse(request);
		const payload = {
			ShortCode: normalizeShortCode(input.short_code),
			StartDate: input.start_date,
			EndDate: input.end_date,
			OffSetValue: String(input.offset ?? 0),
		};

		const response = await $fetch(`/pulltransactions/v1/query`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as PullTransactionsResponse;
	};

	const transactionStatusQuery = async (
		request: TransactionStatusQueryRequest,
	): Promise<TransactionStatusQueryResponse> => {
		const input = transactionStatusQueryRequestSchema.parse(request);
		const urls = resolveTransactionStatusUrls(
			resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
			input,
		);
		const payload = {
			Initiator: input.initiator ?? ENV.DARAJA_INITIATOR_NAME,
			SecurityCredential: resolveSecurityCredential(input.security_credential),
			CommandID: "TransactionStatusQuery",
			TransactionID: input.transaction_id ?? "",
			OriginalConversationID: input.original_conversation_id ?? "",
			PartyA: input.party_a ?? normalizeShortCode(),
			IdentifierType: input.identifier_type ?? "4",
			ResultURL: urls.result_url,
			QueueTimeoutURL: urls.timeout_url,
			Remarks: input.remarks ?? "OK",
			Occasion: input.occasion ?? "OK",
		};

		if (!payload.Initiator || !payload.SecurityCredential) {
			throw new Error(
				"Daraja transaction status requires initiator and security credential.",
			);
		}

		if (!payload.TransactionID && !payload.OriginalConversationID) {
			throw new Error(
				"Provide transaction_id or original_conversation_id for Daraja transaction status query.",
			);
		}

		const response = await $fetch(`/mpesa/transactionstatus/v1/query`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as TransactionStatusQueryResponse;
	};

	/**
	 * Initiate a Daraja Reversal (refund) of a completed transaction.
	 *
	 * The response is only an acknowledgement — the authoritative outcome arrives
	 * asynchronously at ResultURL as a `Result` payload (same shape as the
	 * transaction-status result), correlated back to the refund via the returned
	 * OriginatorConversationID/ConversationID.
	 */
	const reversalRequest = async (
		request: ReversalRequest,
	): Promise<ReversalResponse> => {
		const input = reversalRequestSchema.parse(request);
		const urls = resolveReversalUrls(
			resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
			{
				result_url: input.result_url,
				timeout_url: input.timeout_url,
			},
		);
		const receiverParty = normalizeShortCode(input.receiver_party);

		const payload = {
			Initiator: ENV.DARAJA_INITIATOR_NAME,
			SecurityCredential: resolveSecurityCredential(),
			CommandID: "TransactionReversal",
			TransactionID: input.transaction_id,
			// Internal amounts are minor units (cents); M-PESA takes whole shillings.
			Amount: minorUnitsToShillings(input.amount),
			ReceiverParty: receiverParty,
			// Daraja misspells this parameter name; it must be sent verbatim.
			RecieverIdentifierType: "11",
			ResultURL: urls.result_url,
			QueueTimeOutURL: urls.timeout_url,
			Remarks: (input.remarks ?? "Refund").slice(0, 100),
			Occasion: (input.occasion ?? "Refund").slice(0, 100),
		};

		if (!payload.Initiator || !payload.SecurityCredential) {
			throw new Error(
				"Daraja reversal requires initiator and security credential.",
			);
		}

		const response = await $fetch(`/mpesa/reversal/v1/request`, {
			method: "POST",
			body: JSON.stringify(payload),
		});

		if (!response.data || response.error?.status) {
			DarajaProviderError(
				response.error?.status ?? "500.003.1001",
				response.error?.status,
			);
		}

		return response.data as ReversalResponse;
	};

	return {
		stkPush,
		stkQuery,
		registerC2BUrls,
		simulateC2B,
		registerPullUrls,
		pullTransactions,
		transactionStatusQuery,
		reversalRequest,
		parsePullTransactions: parsePullTransactionsResponse,
		parseCallback: parseStkCallbackBody,
		parseC2BCallback: parseC2BCallbackBody,
		buildC2BValidationResponse,
		parseTransactionStatusResult: parseTransactionStatusResultBody,
		normalizePhoneNumber,
	};
};
