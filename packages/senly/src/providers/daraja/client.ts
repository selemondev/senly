import type { RequestContext } from "@better-fetch/fetch";
import {
	ApiError,
	MPESA_ERROR_SOURCE,
	type PaymentErrorDefinition,
	providerPaymentError,
} from "@senly/errors";
import type { ErrorGuidance } from "@senly/errors/types";
import type { Status } from "better-call";
import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { noopTracing, SPAN_KIND, type Tracing } from "@/core/tracing";
import {
	$b2cFetch as defaultB2CFetch,
	$fetch as defaultFetch,
} from "@/core/utils/fetch";

import { type DarajaApp, darajaAppShortCode, darajaInitiator } from "./apps";
import { DARAJA_CALL_TIMEOUT_MS } from "./constant";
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
import { minorUnitsToWholeShillings } from "./money-scale";
import { resolveSecurityCredential } from "./security-credential";
import {
	type DarajaSettings,
	type DarajaStkTarget,
	requireDarajaSettings,
} from "./settings";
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
const guidanceOf = (definition: PaymentErrorDefinition): ErrorGuidance => ({
	action: definition.action,
	agent: definition.agent,
});

export const DarajaProviderError = (
	rawCode: string | number,
	status?: number,
	providerMessage?: string,
): never => {
	const { error, definition } = providerPaymentError(
		"collect",
		rawCode,
		realClock.now(),
		MPESA_ERROR_SOURCE,
	);
	const refusal = new ApiError(
		providerMessage ?? error.message,
		error.code,
		// SAFETY: every payment error statusCode is a literal HTTP status that better-call's Status union lists.
		(status ?? definition.statusCode) as Status,
		{
			type: definition.type,
			action: error.action,
			url: error.url,
			provider_code: error.provider_code,
		},
	);
	refusal.guidance = guidanceOf(definition);
	throw refusal;
};

const B2C_APP: DarajaApp = "b2c";

const refuseWith = (
	context: "payout" | "balance",
	resultCode: string,
): never => {
	const { error, definition } = providerPaymentError(
		context,
		resultCode,
		realClock.now(),
		MPESA_ERROR_SOURCE,
	);
	const refusal = new ApiError(error.message, error.code, 502, {
		type: error.type,
		action: error.action,
		url: error.url,
		provider_code: error.provider_code,
	});
	refusal.guidance = guidanceOf(definition);
	throw refusal;
};

const refuseB2CPayment = (resultCode: string): never =>
	refuseWith("payout", resultCode);

const refuseAccountBalanceQuery = (resultCode: string): never =>
	refuseWith("balance", resultCode);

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

const stkTarget = (target: DarajaStkTarget) =>
	target.transactionType === "till"
		? {
				transactionType: "CustomerBuyGoodsOnline",
				tillNumber: target.tillNumber,
			}
		: { transactionType: "CustomerPayBillOnline", tillNumber: null };

export interface DarajaCallOptions {
	signal: AbortSignal;
}

type DarajaPayload = Readonly<Record<string, string | number | undefined>>;

const untilAborted = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
	if (signal.aborted) return Promise.reject(signal.reason);
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	const onAbort = () => reject(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	work.then(resolve, reject);
	return promise.finally(() => signal.removeEventListener("abort", onAbort));
};

export type DarajaFetchResponse = {
	data: unknown;
	error: { status: number } | null;
};

export type DarajaFetch = (
	path: string,
	init: {
		method: "POST";
		body: string;
		onRequest: (context: RequestContext) => RequestContext;
	},
) => Promise<DarajaFetchResponse>;

export const createDarajaClient = (config?: {
	baseURL?: string;
	getBaseURL?: () => string | undefined;
	getTunnelURL?: () => string | undefined;
	fetch?: DarajaFetch;
	settings?: () => DarajaSettings;
	tracing?: Tracing;
}) => {
	const fetchFor = (app: DarajaApp): DarajaFetch =>
		config?.fetch ?? (app === B2C_APP ? defaultB2CFetch : defaultFetch);
	const tracing = config?.tracing ?? noopTracing;
	const settingsOf = config?.settings ?? requireDarajaSettings;
	const baseURL = () => config?.getBaseURL?.() ?? config?.baseURL;
	const initiatorFor = (settings: DarajaSettings, app: DarajaApp) => {
		const initiator = darajaInitiator(settings, app);
		return {
			name: initiator?.name,
			credential: resolveSecurityCredential(
				undefined,
				initiator,
				settings.environment,
			),
		};
	};
	const post = <Schema extends z.ZodType>(
		path: string,
		payload: DarajaPayload,
		schema: Schema,
		signal: AbortSignal,
		app: DarajaApp = "primary",
	): Promise<z.output<Schema>> =>
		untilAborted(send(path, payload, schema, signal, app), signal);
	const send = <Schema extends z.ZodType>(
		path: string,
		payload: DarajaPayload,
		schema: Schema,
		signal: AbortSignal,
		app: DarajaApp,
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
						signal: AbortSignal.any([
							signal,
							AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
						]),
						callDeadline,
					}),
				});
				if (response.error) {
					const { errorCode, errorMessage } = darajaErrorBodySchema.parse(
						response.error,
					);
					const responseStatus = z.number().safeParse(response.error.status);
					if (responseStatus.success)
						span.setAttribute("http.response.status_code", responseStatus.data);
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

	const stkPush = async (
		request: STKPushRequest,
		{ signal }: DarajaCallOptions,
	): Promise<STKPushResponse> => {
		const payload = beforeSend(() => {
			const settings = settingsOf();
			const input = stkPushRequestSchema.parse(request);
			const timestamp = formatDarajaTimestamp(realClock.now().getTime());
			const password = generatePassword(settings.collect, timestamp);
			const phoneNumber = normalizePhoneNumber(input.phone_number);
			const baseCallbackUrl = resolveCallbackUrl(
				baseURL(),
				config?.getTunnelURL?.(),
			);
			const callbackUrl = input.callback_token
				? `${baseCallbackUrl}?t=${encodeURIComponent(input.callback_token)}`
				: baseCallbackUrl;
			const target = stkTarget(settings.stkTarget);

			return {
				BusinessShortCode: settings.collect.businessShortCode,
				Password: password,
				Timestamp: timestamp,
				TransactionType: target.transactionType,
				Amount: minorUnitsToWholeShillings(request.amount),
				PartyA: phoneNumber,
				PartyB: target.tillNumber ?? settings.collect.businessShortCode,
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
			signal,
		);
		if (ack.ResponseCode !== "0") {
			DarajaProviderError(ack.ResponseCode);
		}
		return ack;
	};

	const stkQuery = async (
		request: STKQueryRequest,
		{ signal }: DarajaCallOptions,
	): Promise<STKQueryResponse> => {
		const settings = settingsOf();
		const input = stkQueryRequestSchema.parse(request);
		const timestamp = formatDarajaTimestamp(realClock.now().getTime());
		const password = generatePassword(settings.collect, timestamp);

		const payload = {
			BusinessShortCode: settings.collect.businessShortCode,
			Password: password,
			Timestamp: timestamp,
			CheckoutRequestID: input.checkout_request_id,
		};

		return post(
			"/mpesa/stkpushquery/v1/query",
			payload,
			stkQueryResponseSchema,
			signal,
		);
	};

	const registerC2BUrls = async (
		request: C2BRegisterUrlsRequest,
		{ signal }: DarajaCallOptions,
	): Promise<C2BRegisterUrlsResponse> => {
		const input = c2bRegisterUrlsRequestSchema.parse(request);
		const urls = resolveC2BUrls(
			resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
			input,
		);
		const payload = {
			ShortCode: normalizeShortCode(
				input.short_code ?? settingsOf().collect.businessShortCode,
			),
			ResponseType: input.response_type,
			ConfirmationURL: urls.confirmation_url,
			ValidationURL: urls.validation_url,
		};

		return post(
			"/mpesa/c2b/v2/registerurl",
			payload,
			c2bAckResponseSchema,
			signal,
		);
	};

	const simulateC2B = async (
		request: C2BSimulateRequest,
		{ signal }: DarajaCallOptions,
	): Promise<C2BSimulateResponse> => {
		const input = c2bSimulateRequestSchema.parse(request);
		const payload = {
			ShortCode: Number(
				normalizeShortCode(
					input.short_code ?? settingsOf().collect.businessShortCode,
				),
			),
			CommandID: input.command_id,
			Amount: minorUnitsToWholeShillings(input.amount),
			Msisdn: Number(normalizePhoneNumber(input.msisdn)),
			BillRefNumber: input.bill_ref_number ?? "",
		};

		return post(
			"/mpesa/c2b/v2/simulate",
			payload,
			c2bAckResponseSchema,
			signal,
		);
	};

	const registerPullUrls = async (
		request: PullRegisterUrlsRequest,
		{ signal }: DarajaCallOptions,
	): Promise<PullRegisterUrlsResponse> => {
		const input = pullRegisterUrlsRequestSchema.parse(request);
		const payload = {
			ShortCode: normalizeShortCode(
				input.short_code ?? settingsOf().collect.businessShortCode,
			),
			RequestType: "Pull",
			NominatedNumber: input.nominated_number,
			CallBackURL: input.callback_url,
		};

		return post(
			"/pulltransactions/v1/register",
			payload,
			pullRegisterUrlsResponseSchema,
			signal,
		);
	};

	const pullTransactions = async (
		request: PullTransactionsRequest,
		{ signal }: DarajaCallOptions,
	): Promise<PullTransactionsResponse> => {
		const input = pullTransactionsRequestSchema.parse(request);
		const payload = {
			ShortCode: normalizeShortCode(
				input.short_code ?? settingsOf().collect.businessShortCode,
			),
			StartDate: input.start_date,
			EndDate: input.end_date,
			OffSetValue: String(input.offset ?? 0),
		};

		return post(
			"/pulltransactions/v1/query",
			payload,
			pullTransactionsResponseSchema,
			signal,
		);
	};

	const transactionStatusQuery = async (
		request: TransactionStatusQueryRequest,
		{ signal }: DarajaCallOptions,
	): Promise<TransactionStatusQueryResponse> => {
		const settings = settingsOf();
		const input = transactionStatusQueryRequestSchema.parse(request);
		const urls = resolveTransactionStatusUrls(
			resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
			input,
		);
		const initiator = initiatorFor(settings, "primary");
		const payload = {
			Initiator: input.initiator ?? initiator.name,
			SecurityCredential: input.security_credential ?? initiator.credential,
			CommandID: "TransactionStatusQuery",
			TransactionID: input.transaction_id ?? "",
			OriginalConversationID: input.original_conversation_id ?? "",
			PartyA:
				input.party_a ?? normalizeShortCode(settings.collect.businessShortCode),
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
			signal,
		);
	};

	const reversalRequest = async (
		request: ReversalRequest,
		{ signal }: DarajaCallOptions,
	): Promise<ReversalResponse> => {
		const payload = beforeSend(() => {
			const settings = settingsOf();
			const input = reversalRequestSchema.parse(request);
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{
					result_url: input.result_url,
					timeout_url: input.timeout_url,
				},
			);
			const receiverParty = normalizeShortCode(
				input.receiver_party ?? settings.collect.businessShortCode,
			);
			const initiator = initiatorFor(settings, "primary");

			const built = {
				Initiator: initiator.name,
				SecurityCredential: initiator.credential,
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
			signal,
		);
	};

	const b2cPayment = async (
		request: B2CPaymentRequest,
		{ signal }: DarajaCallOptions,
	): Promise<B2CPaymentResponse> => {
		const payload = beforeSend(() => {
			const settings = settingsOf();
			const input = b2cPaymentRequestSchema.parse(request);
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{ result_url: input.result_url, timeout_url: input.timeout_url },
			);
			const initiator = initiatorFor(settings, B2C_APP);
			type B2CPaymentPayload = {
				OriginatorConversationID: string;
				InitiatorName: string | undefined;
				SecurityCredential: string | undefined;
				CommandID: B2CPaymentRequest["command_id"];
				Amount: number;
				PartyA: string;
				PartyB: string;
				Remarks: string;
				QueueTimeOutURL: string;
				ResultURL: string;
				Occasion?: string;
			};
			const built: B2CPaymentPayload = {
				OriginatorConversationID: input.originator_conversation_id,
				InitiatorName: initiator.name,
				SecurityCredential: initiator.credential,
				CommandID: input.command_id,
				Amount: minorUnitsToWholeShillings(input.amount),
				PartyA: normalizeShortCode(darajaAppShortCode(settings, B2C_APP)),
				PartyB: normalizePhoneNumber(input.phone_number),
				Remarks: input.remarks,
				QueueTimeOutURL: urls.timeout_url,
				ResultURL: urls.result_url,
			};
			if (input.occasion) built.Occasion = input.occasion;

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
			signal,
			B2C_APP,
		);
		if (ack.ResponseCode !== "0") refuseB2CPayment(ack.ResponseCode);
		return ack;
	};

	const accountBalance = async (
		request: AccountBalanceRequest,
		{ signal }: DarajaCallOptions,
	): Promise<AccountBalanceResponse> => {
		const { app, payload } = beforeSend(() => {
			const settings = settingsOf();
			const input = accountBalanceRequestSchema.parse(request);
			const app = input.app ?? "primary";
			const urls = resolveReversalUrls(
				resolvePublicBaseUrl(baseURL(), config?.getTunnelURL?.()),
				{ result_url: input.result_url, timeout_url: input.timeout_url },
			);
			const initiator = initiatorFor(settings, app);
			const built = {
				Initiator: initiator.name,
				SecurityCredential: initiator.credential,
				CommandID: "AccountBalance",
				PartyA: normalizeShortCode(darajaAppShortCode(settings, app)),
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
			signal,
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
