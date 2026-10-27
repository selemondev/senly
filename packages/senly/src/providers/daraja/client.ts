import { ApiError, createProviderError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { ENV } from "@senly/std-env";
import type { Status } from "better-call";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { minorUnitsToShillings } from "@/core/payments/money-scale";
import { $fetch as defaultFetch } from "@/core/utils/fetch";

import {
	buildC2BValidationResponse,
	c2bAckResponseSchema,
	c2bRegisterUrlsRequestSchema,
	c2bSimulateRequestSchema,
	conversationAckResponseSchema,
	parseC2BCallbackBody,
	parsePullTransactionsResponse,
	parseStkCallbackBody,
	parseTransactionStatusResultBody,
	pullRegisterUrlsRequestSchema,
	pullRegisterUrlsResponseSchema,
	pullTransactionsRequestSchema,
	pullTransactionsResponseSchema,
	reversalRequestSchema,
	stkPushRequestSchema,
	stkPushResponseSchema,
	stkQueryRequestSchema,
	stkQueryResponseSchema,
	transactionStatusQueryRequestSchema,
} from "./contracts";
import { DARAJA_INVALID_RESPONSE_CODE } from "./initiation-outcome";
import { resolveSecurityCredential } from "./security-credential";
import { formatDarajaTimestamp } from "./time";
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
	providerMessage?: string,
): never => {
	const { error } = createProviderError(PaymentProviders.DARAJA, rawCode);
	throw new ApiError(
		providerMessage ?? error.message,
		error.code,
		(status ?? error.statusCode) as Status,
		{ type: error.type, details: error.details },
	);
};

const darajaErrorBodySchema = z.object({
	errorCode: z.string().trim().min(1).optional().catch(undefined),
	errorMessage: z.string().trim().min(1).optional().catch(undefined),
});

// Daraja sends 400.002.02 for any invalid field, such as the CallBackURL or the Amount.
const INVALID_FIELD_CODE = "400.002.02";
const INVALID_PAYLOAD_CODE = "400.002.05";
const PHONE_FIELD = /phone|party\s?a/i;

export const createDarajaClient = (config?: {
	baseURL?: string;
	/** Read per request, ahead of `baseURL`: the handler may infer it from the first request. */
	getBaseURL?: () => string | undefined;
	/** Read per request: the dev tunnel connects after the client is built. */
	getTunnelURL?: () => string | undefined;
	fetch?: typeof defaultFetch;
	/** Used ahead of `DARAJA_INITIATOR_NAME` / the security credential env vars; `credential` is pre-encrypted. */
	initiator?: { name: string; credential: string };
}) => {
	const $fetch = config?.fetch ?? defaultFetch;
	const baseURL = () => config?.getBaseURL?.() ?? config?.baseURL;
	const post = async <Schema extends z.ZodType>(
		path: string,
		payload: unknown,
		schema: Schema,
	): Promise<z.output<Schema>> => {
		const response = await $fetch(path, {
			method: "POST",
			body: JSON.stringify(payload),
		});
		if (response.error) {
			const { errorCode, errorMessage } = darajaErrorBodySchema.parse(
				response.error,
			);
			const invalidNonPhoneField =
				errorCode === INVALID_FIELD_CODE &&
				errorMessage !== undefined &&
				!PHONE_FIELD.test(errorMessage);
			DarajaProviderError(
				invalidNonPhoneField
					? INVALID_PAYLOAD_CODE
					: (errorCode ?? response.error.status ?? "500.003.1001"),
				response.error.status,
				errorMessage,
			);
		}
		const parsed = schema.safeParse(response.data);
		if (!parsed.success) {
			throw new ApiError(
				`Daraja sent an unreadable response to ${path}.`,
				DARAJA_INVALID_RESPONSE_CODE,
				502,
				{
					type: "PROVIDER_ERROR",
					details: {
						path,
						issues: parsed.error.issues.map(
							(issue) => `${issue.path.join(".") || "body"}: ${issue.message}`,
						),
					},
				},
			);
		}
		return parsed.data;
	};

	const stkPush = async (request: STKPushRequest): Promise<STKPushResponse> => {
		const input = stkPushRequestSchema.parse(request);
		const timestamp = formatDarajaTimestamp(realClock.now().getTime());
		const password = generatePassword(timestamp);
		const phoneNumber = normalizePhoneNumber(input.phone_number);
		const baseCallbackUrl = resolveCallbackUrl(
			baseURL(),
			config?.getTunnelURL?.(),
		);
		// Opt-in token on the CallBackURL; the callback route verifies it on top of the IP allowlist.
		const callbackUrl = input.callback_token
			? `${baseCallbackUrl}?t=${encodeURIComponent(input.callback_token)}`
			: baseCallbackUrl;

		const payload = {
			BusinessShortCode: ENV.DARAJA_BUSINESS_SHORT_CODE,
			Password: password,
			Timestamp: timestamp,
			TransactionType: "CustomerPayBillOnline",
			Amount: minorUnitsToShillings(request.amount),
			PartyA: phoneNumber,
			PartyB: ENV.DARAJA_BUSINESS_SHORT_CODE,
			PhoneNumber: phoneNumber,
			CallBackURL: callbackUrl,
			AccountReference: input.account_reference.slice(0, 12),
			TransactionDesc: (input.transaction_desc ?? "Payment").slice(0, 13),
		};

		const ack = await post(
			"/mpesa/stkpush/v1/processrequest",
			payload,
			stkPushResponseSchema,
		);
		if (ack.ResponseCode !== "0") {
			DarajaProviderError(ack.ResponseCode);
		}
		return ack;
	};

	const stkQuery = async (
		request: STKQueryRequest,
	): Promise<STKQueryResponse> => {
		const input = stkQueryRequestSchema.parse(request);
		const timestamp = formatDarajaTimestamp(realClock.now().getTime());
		const password = generatePassword(timestamp);

		const payload = {
			BusinessShortCode: ENV.DARAJA_BUSINESS_SHORT_CODE,
			Password: password,
			Timestamp: timestamp,
			CheckoutRequestID: input.checkout_request_id,
		};

		return post(
			"/mpesa/stkpushquery/v1/query",
			payload,
			stkQueryResponseSchema,
		);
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

		return post("/mpesa/c2b/v2/registerurl", payload, c2bAckResponseSchema);
	};

	const simulateC2B = async (
		request: C2BSimulateRequest,
	): Promise<C2BSimulateResponse> => {
		const input = c2bSimulateRequestSchema.parse(request);
		const payload = {
			ShortCode: Number(normalizeShortCode(input.short_code)),
			CommandID: input.command_id,
			Amount: minorUnitsToShillings(input.amount),
			Msisdn: Number(normalizePhoneNumber(input.msisdn)),
			BillRefNumber: input.bill_ref_number ?? "",
		};

		return post("/mpesa/c2b/v2/simulate", payload, c2bAckResponseSchema);
	};

	/** One-time registration for a live C2B shortcode. */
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

		return post(
			"/pulltransactions/v1/register",
			payload,
			pullRegisterUrlsResponseSchema,
		);
	};

	/** Daraja caps the window at 48h; page by row `offset` until a short page or ResponseCode 1001. */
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

		return post(
			"/pulltransactions/v1/query",
			payload,
			pullTransactionsResponseSchema,
		);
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
			Initiator:
				input.initiator ?? config?.initiator?.name ?? ENV.DARAJA_INITIATOR_NAME,
			SecurityCredential: resolveSecurityCredential(
				input.security_credential ?? config?.initiator?.credential,
			),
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

		return post(
			"/mpesa/transactionstatus/v1/query",
			payload,
			conversationAckResponseSchema,
		);
	};

	/** Returns only an acknowledgement; the outcome arrives later at ResultURL, matched by the conversation ids. */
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
			Initiator: config?.initiator?.name ?? ENV.DARAJA_INITIATOR_NAME,
			SecurityCredential: resolveSecurityCredential(
				config?.initiator?.credential,
			),
			CommandID: "TransactionReversal",
			TransactionID: input.transaction_id,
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

		return post(
			"/mpesa/reversal/v1/request",
			payload,
			conversationAckResponseSchema,
		);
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
