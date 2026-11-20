import {
	ApiError,
	createAccountBalanceError,
	createPayoutError,
	createProviderError,
	SenlyError,
} from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import type { Status } from "better-call";
import * as z from "zod";

import { DARAJA_CALL_TIMEOUT_MS } from "@/core/circuit-breaker";
import { realClock } from "@/core/context/clock";
import { minorUnitsToWholeShillings } from "@/core/payments/money-scale";
import { noopTracing, SPAN_KIND, type Tracing } from "@/core/tracing";
import type { DarajaOptions } from "@/core/types/init";
import {
	$b2cFetch as defaultB2CFetch,
	$fetch as defaultFetch,
} from "@/core/utils/fetch";

import {
	type DarajaApp,
	darajaAppShortCode,
	darajaInitiatorName,
} from "./apps";
import {
	accountBalanceRequestSchema,
	b2cPaymentRequestSchema,
	buildC2BValidationResponse,
	c2bAckResponseSchema,
	c2bRegisterUrlsRequestSchema,
	c2bSimulateRequestSchema,
	conversationAckResponseSchema,
	parseAccountBalanceResult,
	parseB2CResult,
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
import {
	DARAJA_INVALID_RESPONSE_CODE,
	markRequestNotSent,
} from "./initiation-outcome";
import { resolveSecurityCredential } from "./security-credential";
import { darajaSettings } from "./settings";
import { formatDarajaTimestamp } from "./time";
import type {
	AccountBalanceRequest,
	AccountBalanceResponse,
	B2CPaymentRequest,
	B2CPaymentResponse,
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
		{
			type: error.type,
			action: error.action,
			url: error.url,
			provider_code: error.provider_code,
		},
	);
};

const B2C_APP: DarajaApp = "b2c";

const refuseB2CPayment = (resultCode: string): never => {
	const refusal = createPayoutError(
		PaymentProviders.DARAJA,
		resultCode,
		realClock.now(),
	);
	throw new ApiError(refusal.message, refusal.code, 502, {
		type: refusal.type,
		action: refusal.action,
		url: refusal.url,
		provider_code: refusal.provider_code,
	});
};

const refuseAccountBalanceQuery = (resultCode: string): never => {
	const refusal = createAccountBalanceError(
		PaymentProviders.DARAJA,
		resultCode,
		realClock.now(),
	);
	throw new ApiError(refusal.message, refusal.code, 502, {
		type: refusal.type,
		action: refusal.action,
		url: refusal.url,
		provider_code: refusal.provider_code,
	});
};

const darajaErrorBodySchema = z.object({
	errorCode: z.string().trim().min(1).optional().catch(undefined),
	errorMessage: z.string().trim().min(1).optional().catch(undefined),
});

const darajaCodesSchema = z.object({
	ResponseCode: z.coerce.string().optional().catch(undefined),
	ResultCode: z.coerce.string().optional().catch(undefined),
});

const INVALID_FIELD_CODE = "400.002.02";
const INVALID_PAYLOAD_CODE = "400.002.05";
const PHONE_FIELD = /phone|party\s?a/i;
const SUBSCRIBER_OR_MERCHANT_CODE = "500.001.1001";
const INVALID_CREDENTIALS_CODE = "400.008.01";
const URLS_ALREADY_REGISTERED_CODE = "urls_already_registered";
const INTERNAL_SERVER_ERROR_CODE = "500.003.1001";
const DUPLICATE_REQUEST_CODE = "500.002.1001";
const SERVICE_UNAVAILABLE_CODE = "500.003.02";
const SERVICE_UNAVAILABLE_MESSAGE = /temporarily unavailable/i;
const URLS_ALREADY_REGISTERED_MESSAGE = /urls are already registered/i;
const CREDENTIAL_MESSAGE = /wrong credentials|merchant does not exist/i;
const RATE_LIMITED_CODE = "429";

const registryCodeFor = (
	errorCode: string | undefined,
	errorMessage: string | undefined,
): string | undefined => {
	if (errorMessage === undefined) return errorCode;
	if (errorCode === INVALID_FIELD_CODE && !PHONE_FIELD.test(errorMessage)) {
		return INVALID_PAYLOAD_CODE;
	}
	if (
		errorCode === SUBSCRIBER_OR_MERCHANT_CODE &&
		CREDENTIAL_MESSAGE.test(errorMessage)
	) {
		return INVALID_CREDENTIALS_CODE;
	}
	if (
		errorCode === DUPLICATE_REQUEST_CODE &&
		SERVICE_UNAVAILABLE_MESSAGE.test(errorMessage)
	) {
		return SERVICE_UNAVAILABLE_CODE;
	}
	if (
		errorCode === INTERNAL_SERVER_ERROR_CODE &&
		URLS_ALREADY_REGISTERED_MESSAGE.test(errorMessage)
	) {
		return URLS_ALREADY_REGISTERED_CODE;
	}
	return errorCode;
};

const clipToCodePoints = (text: string, max: number): string =>
	Array.from(text).slice(0, max).join("");

const reversalText = (value: string | undefined): string => {
	const text = clipToCodePoints((value ?? "").trim(), 100);
	return Array.from(text).length < 2 ? "Refund" : text;
};

const beforeSend = <T>(build: () => T): T => {
	try {
		return build();
	} catch (cause) {
		markRequestNotSent(cause);
		throw cause;
	}
};

const TILL_NUMBER = /^\d{5,10}$/;

const stkTarget = (options: DarajaOptions | undefined) => {
	if (options?.transactionType !== "till") {
		return { transactionType: "CustomerPayBillOnline", tillNumber: null };
	}
	if (!TILL_NUMBER.test(options.tillNumber)) {
		throw new SenlyError(
			`daraja.tillNumber "${options.tillNumber}" is invalid: use the 5 to 10 digit till number of the M-PESA Buy Goods account.`,
		);
	}
	return {
		transactionType: "CustomerBuyGoodsOnline",
		tillNumber: options.tillNumber,
	};
};

export const createDarajaClient = (config?: {
	baseURL?: string;
	getBaseURL?: () => string | undefined;
	getTunnelURL?: () => string | undefined;
	fetch?: typeof defaultFetch;
	initiator?: { name: string; credential: string };
	tracing?: Tracing;
	stk?: DarajaOptions;
}) => {
	const fetchFor = (app: DarajaApp) =>
		config?.fetch ?? (app === B2C_APP ? defaultB2CFetch : defaultFetch);
	const tracing = config?.tracing ?? noopTracing;
	const target = stkTarget(config?.stk);
	const baseURL = () => config?.getBaseURL?.() ?? config?.baseURL;
	const post = <Schema extends z.ZodType>(
		path: string,
		payload: unknown,
		schema: Schema,
		app: DarajaApp = "primary",
	): Promise<z.output<Schema>> =>
		tracing.run(
			`Daraja POST ${path}`,
			{
				kind: SPAN_KIND.CLIENT,
				attributes: { "http.request.method": "POST", "url.path": path },
			},
			async (span) => {
				const callDeadline =
					realClock.now().getTime() + DARAJA_CALL_TIMEOUT_MS - 2_000;
				const response = await fetchFor(app)(path, {
					method: "POST",
					body: JSON.stringify(payload),
					onRequest: (context) => ({
						...context,
						signal: AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
						callDeadline,
					}),
				});
				if (response.error) {
					const { errorCode, errorMessage } = darajaErrorBodySchema.parse(
						response.error,
					);
					if (typeof response.error.status === "number")
						span.setAttribute(
							"http.response.status_code",
							response.error.status,
						);
					if (errorCode)
						span.setAttribute("senly.daraja.error_code", errorCode);
					const registryCode =
						errorCode === undefined && response.error.status === 403
							? RATE_LIMITED_CODE
							: registryCodeFor(errorCode, errorMessage);
					DarajaProviderError(
						registryCode ?? response.error.status ?? "500.003.1001",
						registryCode === errorCode ? response.error.status : undefined,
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
									(issue) =>
										`${issue.path.join(".") || "body"}: ${issue.message}`,
								),
							},
						},
					);
				}
				const codes = darajaCodesSchema.parse(parsed.data);
				if (codes.ResponseCode !== undefined)
					span.setAttribute("senly.daraja.response_code", codes.ResponseCode);
				if (codes.ResultCode !== undefined)
					span.setAttribute("senly.daraja.result_code", codes.ResultCode);
				return parsed.data;
			},
		);

	const stkPush = async (request: STKPushRequest): Promise<STKPushResponse> => {
		const payload = beforeSend(() => {
			const input = stkPushRequestSchema.parse(request);
			const timestamp = formatDarajaTimestamp(realClock.now().getTime());
			const password = generatePassword(timestamp);
			const phoneNumber = normalizePhoneNumber(input.phone_number);
			const baseCallbackUrl = resolveCallbackUrl(
				baseURL(),
				config?.getTunnelURL?.(),
			);
			const callbackUrl = input.callback_token
				? `${baseCallbackUrl}?t=${encodeURIComponent(input.callback_token)}`
				: baseCallbackUrl;

			return {
				BusinessShortCode: darajaSettings().businessShortCode,
				Password: password,
				Timestamp: timestamp,
				TransactionType: target.transactionType,
				Amount: minorUnitsToWholeShillings(request.amount),
				PartyA: phoneNumber,
				PartyB: target.tillNumber ?? darajaSettings().businessShortCode,
				PhoneNumber: phoneNumber,
				CallBackURL: callbackUrl,
				AccountReference: clipToCodePoints(input.account_reference, 12),
				TransactionDesc: clipToCodePoints(
					input.transaction_desc ?? "Payment",
					13,
				),
			};
		});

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
			BusinessShortCode: darajaSettings().businessShortCode,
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
			Amount: minorUnitsToWholeShillings(input.amount),
			Msisdn: Number(normalizePhoneNumber(input.msisdn)),
			BillRefNumber: input.bill_ref_number ?? "",
		};

		return post("/mpesa/c2b/v2/simulate", payload, c2bAckResponseSchema);
	};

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
				input.initiator ??
				config?.initiator?.name ??
				darajaSettings().initiatorName,
			SecurityCredential: resolveSecurityCredential(
				input.security_credential ?? config?.initiator?.credential,
			),
			CommandID: "TransactionStatusQuery",
			TransactionID: input.transaction_id ?? "",
			OriginalConversationID: input.original_conversation_id ?? "",
			PartyA: input.party_a ?? normalizeShortCode(),
			IdentifierType: input.identifier_type ?? "4",
			ResultURL: urls.result_url,
			QueueTimeOutURL: urls.timeout_url,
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

	const reversalRequest = async (
		request: ReversalRequest,
	): Promise<ReversalResponse> => {
		const payload = beforeSend(() => {
			const input = reversalRequestSchema.parse(request);
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{
					result_url: input.result_url,
					timeout_url: input.timeout_url,
				},
			);
			const receiverParty = normalizeShortCode(input.receiver_party);

			const built = {
				Initiator: config?.initiator?.name ?? darajaSettings().initiatorName,
				SecurityCredential: resolveSecurityCredential(
					config?.initiator?.credential,
				),
				CommandID: "TransactionReversal",
				TransactionID: input.transaction_id,
				Amount: minorUnitsToWholeShillings(input.amount),
				ReceiverParty: receiverParty,
				RecieverIdentifierType: "11",
				ResultURL: urls.result_url,
				QueueTimeOutURL: urls.timeout_url,
				Remarks: reversalText(input.remarks),
				Occasion: reversalText(input.occasion),
			};

			if (!built.Initiator || !built.SecurityCredential) {
				throw new Error(
					"Daraja reversal requires initiator and security credential.",
				);
			}
			return built;
		});

		return post(
			"/mpesa/reversal/v1/request",
			payload,
			conversationAckResponseSchema,
		);
	};

	const b2cPayment = async (
		request: B2CPaymentRequest,
	): Promise<B2CPaymentResponse> => {
		const payload = beforeSend(() => {
			const input = b2cPaymentRequestSchema.parse(request);
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{ result_url: input.result_url, timeout_url: input.timeout_url },
			);
			const built = {
				OriginatorConversationID: input.originator_conversation_id,
				InitiatorName: config?.initiator?.name ?? darajaInitiatorName(B2C_APP),
				SecurityCredential: resolveSecurityCredential(
					config?.initiator?.credential,
					B2C_APP,
				),
				CommandID: input.command_id,
				Amount: minorUnitsToWholeShillings(input.amount),
				PartyA: normalizeShortCode(darajaAppShortCode(B2C_APP)),
				PartyB: normalizePhoneNumber(input.phone_number),
				Remarks: input.remarks,
				QueueTimeOutURL: urls.timeout_url,
				ResultURL: urls.result_url,
				...(input.occasion ? { Occasion: input.occasion } : {}),
			};

			if (!built.InitiatorName || !built.SecurityCredential) {
				throw new Error(
					"Daraja B2C requires an initiator name and a security credential.",
				);
			}
			return built;
		});

		const ack = await post(
			"/mpesa/b2c/v3/paymentrequest",
			payload,
			conversationAckResponseSchema,
			B2C_APP,
		);
		if (ack.ResponseCode !== "0") refuseB2CPayment(ack.ResponseCode);
		return ack;
	};

	const accountBalance = async (
		request: AccountBalanceRequest = {},
	): Promise<AccountBalanceResponse> => {
		const { app, payload } = beforeSend(() => {
			const input = accountBalanceRequestSchema.parse(request);
			const app = input.app ?? "primary";
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{ result_url: input.result_url, timeout_url: input.timeout_url },
			);
			const built = {
				Initiator: config?.initiator?.name ?? darajaInitiatorName(app),
				SecurityCredential: resolveSecurityCredential(
					config?.initiator?.credential,
					app,
				),
				CommandID: "AccountBalance",
				PartyA: normalizeShortCode(darajaAppShortCode(app)),
				IdentifierType: "4",
				Remarks: input.remarks ?? "Account balance",
				QueueTimeOutURL: urls.timeout_url,
				ResultURL: urls.result_url,
			};

			if (!built.Initiator || !built.SecurityCredential) {
				throw new Error(
					"Daraja account balance requires an initiator name and a security credential.",
				);
			}
			return { app, payload: built };
		});

		const ack = await post(
			"/mpesa/accountbalance/v1/query",
			payload,
			conversationAckResponseSchema,
			app,
		);
		if (ack.ResponseCode !== "0") refuseAccountBalanceQuery(ack.ResponseCode);
		return ack;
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
		b2cPayment,
		accountBalance,
		parsePullTransactions: parsePullTransactionsResponse,
		parseCallback: parseStkCallbackBody,
		parseC2BCallback: parseC2BCallbackBody,
		buildC2BValidationResponse,
		parseTransactionStatusResult: parseTransactionStatusResultBody,
		parseB2CResult,
		parseAccountBalanceResult,
		normalizePhoneNumber,
	};
};
