import { createHash } from "node:crypto";

import {
	resolveC2BUrls,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
} from "./callbacks";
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
import { resolveSecurityCredential } from "./credentials";
import {
	bindEndpoints,
	type CallOptions,
	type ClientOptions,
	refuseWith,
	throwCollectionError,
} from "./endpoint";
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
} from "./messages";
import {
	PAYOUT_PATH,
	REVERSAL_PATH,
	refreshablePaths,
} from "./request.machine";
import {
	type Application,
	type ConnectionSettings,
	generatePassword,
	getAppShortCode,
	type StkTarget,
} from "./settings";
import {
	minorUnitsToWholeShillings,
	normalizePhoneNumber,
	normalizeShortCode,
	formatTimestamp,
} from "./values";

const B2C_APP: Application = "b2c";

const stkAccountReference = (reference: string) =>
	/^[A-Za-z0-9]{1,12}$/.test(reference)
		? reference
		: createHash("sha256").update(reference).digest("hex").slice(0, 12);

const truncateCodePoints = (text: string, max: number): string =>
	Array.from(text).slice(0, max).join("");

const reversalText = (value: string | undefined): string => {
	const text = truncateCodePoints((value ?? "").trim(), 100);
	return Array.from(text).length < 2 ? "Refund" : text;
};

const stkTarget = (target: StkTarget) =>
	target.transactionType === "till"
		? {
				transactionType: "CustomerBuyGoodsOnline",
				tillNumber: target.tillNumber,
			}
		: { transactionType: "CustomerPayBillOnline", tillNumber: null };

export const createDarajaClient = (config: ClientOptions) => {
	const getSettings = config.settings;
	const defineEndpoint = bindEndpoints(config);
	const getInitiatorCredentials = (
		settings: ConnectionSettings,
		operation: "balance" | "refund" | "payout",
	) => {
		const initiator = settings[operation]?.initiator;
		return {
			name: initiator?.name.trim(),
			credential: resolveSecurityCredential(
				undefined,
				initiator,
				settings.environment,
			),
		};
	};
	const stkCredentials = (settings: ConnectionSettings) => {
		const timestamp = formatTimestamp(config.now().getTime());
		return {
			BusinessShortCode: settings.collect.businessShortCode,
			Password: generatePassword(settings.collect, timestamp),
			Timestamp: timestamp,
		};
	};

	const stkPush = defineEndpoint<STKPushRequest, STKPushResponse>({
		path: refreshablePaths.stkPush,
		request: stkPushRequestSchema,
		response: stkPushResponseSchema,
		markUnsent: true,
		payload(input) {
			const settings = getSettings();
			const credentials = stkCredentials(settings);
			const phoneNumber = normalizePhoneNumber(input.phone_number);
			const baseCallbackUrl = config.callbackURL();
			const callbackUrl = input.callback_token
				? `${baseCallbackUrl}?t=${encodeURIComponent(input.callback_token)}`
				: baseCallbackUrl;
			const target = stkTarget(settings.stkTarget);
			return {
				...credentials,
				TransactionType: target.transactionType,
				Amount: minorUnitsToWholeShillings(input.amount),
				PartyA: phoneNumber,
				PartyB: target.tillNumber ?? settings.collect.businessShortCode,
				PhoneNumber: phoneNumber,
				CallBackURL: callbackUrl,
				AccountReference: stkAccountReference(input.account_reference),
				TransactionDesc: truncateCodePoints(
					input.transaction_desc ?? "Payment",
					13,
				),
			};
		},
		check(reply) {
			if (reply.ResponseCode !== "0") throwCollectionError(reply.ResponseCode);
		},
	});

	const stkQuery = defineEndpoint<STKQueryRequest, STKQueryResponse>({
		path: refreshablePaths.stkQuery,
		request: stkQueryRequestSchema,
		response: stkQueryResponseSchema,
		payload(input) {
			const settings = getSettings();
			const credentials = stkCredentials(settings);
			return {
				...credentials,
				CheckoutRequestID: input.checkout_request_id,
			};
		},
	});

	const registerC2BUrls = defineEndpoint<
		C2BRegisterUrlsRequest,
		C2BRegisterUrlsResponse
	>({
		path: refreshablePaths.registerC2BUrls,
		request: c2bRegisterUrlsRequestSchema,
		response: c2bAckResponseSchema,
		payload(input) {
			const urls = resolveC2BUrls(config.publicBaseURL(), input);
			return {
				ShortCode: normalizeShortCode(
					input.short_code ?? getSettings().collect.businessShortCode,
				),
				ResponseType: input.response_type,
				ConfirmationURL: urls.confirmation_url,
				ValidationURL: urls.validation_url,
			};
		},
	});

	const simulateC2B = defineEndpoint<C2BSimulateRequest, C2BSimulateResponse>({
		path: refreshablePaths.simulateC2B,
		request: c2bSimulateRequestSchema,
		response: c2bAckResponseSchema,
		payload(input) {
			return {
				ShortCode: Number(
					normalizeShortCode(
						input.short_code ?? getSettings().collect.businessShortCode,
					),
				),
				CommandID: input.command_id,
				Amount: minorUnitsToWholeShillings(input.amount),
				Msisdn: Number(normalizePhoneNumber(input.msisdn)),
				BillRefNumber: input.bill_ref_number ?? "",
			};
		},
	});

	const registerPullUrls = defineEndpoint<
		PullRegisterUrlsRequest,
		PullRegisterUrlsResponse
	>({
		path: refreshablePaths.registerPull,
		request: pullRegisterUrlsRequestSchema,
		response: pullRegisterUrlsResponseSchema,
		payload(input) {
			return {
				ShortCode: normalizeShortCode(
					input.short_code ?? getSettings().collect.businessShortCode,
				),
				RequestType: "Pull",
				NominatedNumber: input.nominated_number,
				CallBackURL: input.callback_url,
			};
		},
	});

	const pullTransactions = defineEndpoint<
		PullTransactionsRequest,
		PullTransactionsResponse
	>({
		path: refreshablePaths.pullTransactions,
		request: pullTransactionsRequestSchema,
		response: pullTransactionsResponseSchema,
		payload(input) {
			return {
				ShortCode: normalizeShortCode(
					input.short_code ?? getSettings().collect.businessShortCode,
				),
				StartDate: input.start_date,
				EndDate: input.end_date,
				OffSetValue: String(input.offset ?? 0),
			};
		},
	});

	const transactionStatusQuery = defineEndpoint<
		TransactionStatusQueryRequest,
		TransactionStatusQueryResponse,
		CallOptions & { app?: Application }
	>({
		path: refreshablePaths.transactionStatusQuery,
		request: transactionStatusQueryRequestSchema,
		response: conversationAckResponseSchema,
		app: (_, options) => options.app ?? "primary",
		payload(input, app) {
			const settings = getSettings();
			const urls = resolveTransactionStatusUrls(config.publicBaseURL(), input);
			const initiator = getInitiatorCredentials(
				settings,
				app === "b2c" ? "payout" : "refund",
			);
			const payload = {
				Initiator: input.initiator ?? initiator.name,
				SecurityCredential: input.security_credential ?? initiator.credential,
				CommandID: "TransactionStatusQuery",
				TransactionID: input.transaction_id ?? "",
				OriginalConversationID: input.original_conversation_id ?? "",
				PartyA:
					input.party_a ??
					normalizeShortCode(settings.collect.businessShortCode),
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
			return payload;
		},
	});

	const reversalRequest = defineEndpoint<ReversalRequest, ReversalResponse>({
		path: REVERSAL_PATH,
		request: reversalRequestSchema,
		response: conversationAckResponseSchema,
		markUnsent: true,
		payload(input) {
			const settings = getSettings();
			const urls = resolveReversalUrls(config.publicBaseURL(), input);
			const receiverParty = normalizeShortCode(
				input.receiver_party ?? settings.collect.businessShortCode,
			);
			const initiator = getInitiatorCredentials(settings, "refund");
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
		},
	});

	const b2cPayment = defineEndpoint<B2CPaymentRequest, B2CPaymentResponse>({
		path: PAYOUT_PATH,
		request: b2cPaymentRequestSchema,
		response: conversationAckResponseSchema,
		markUnsent: true,
		app: () => B2C_APP,
		payload(input, app) {
			const settings = getSettings();
			const urls = resolveReversalUrls(config.publicBaseURL(), input);
			const initiator = getInitiatorCredentials(settings, "payout");
			const built = {
				OriginatorConversationID: input.originator_conversation_id,
				InitiatorName: initiator.name,
				SecurityCredential: initiator.credential,
				CommandID: input.command_id,
				Amount: minorUnitsToWholeShillings(input.amount),
				PartyA: normalizeShortCode(getAppShortCode(settings, app)),
				PartyB: normalizePhoneNumber(input.phone_number),
				Remarks: input.remarks,
				QueueTimeOutURL: urls.timeout_url,
				ResultURL: urls.result_url,
				...(input.occasion && { Occasion: input.occasion }),
			};
			if (!built.InitiatorName || !built.SecurityCredential) {
				throw new Error(
					"Daraja B2C requires an initiator name and a security credential.",
				);
			}
			return built;
		},
		check(reply) {
			if (reply.ResponseCode !== "0") refuseWith("payout", reply.ResponseCode);
		},
	});

	const accountBalance = defineEndpoint<
		AccountBalanceRequest,
		AccountBalanceResponse
	>({
		path: refreshablePaths.accountBalance,
		request: accountBalanceRequestSchema,
		response: conversationAckResponseSchema,
		markUnsent: true,
		app: (input) => input.app ?? "primary",
		payload(input, app) {
			const settings = getSettings();
			const urls = resolveReversalUrls(config.publicBaseURL(), input);
			const initiator = getInitiatorCredentials(
				settings,
				app === "b2c" ? "payout" : "balance",
			);
			const built = {
				Initiator: initiator.name,
				SecurityCredential: initiator.credential,
				CommandID: "AccountBalance",
				PartyA: normalizeShortCode(getAppShortCode(settings, app)),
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
			return built;
		},
		check(reply) {
			if (reply.ResponseCode !== "0") refuseWith("balance", reply.ResponseCode);
		},
	});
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

export {
	CALL_TIMEOUT_MS as DARAJA_CALL_TIMEOUT_MS,
	INVALID_RESPONSE_CODE as DARAJA_INVALID_RESPONSE_CODE,
	type CallOptions as DarajaCallOptions,
	type ClientOptions as DarajaClientOptions,
	type TransportResponse as DarajaFetchResponse,
	throwCollectionError as DarajaProviderError,
	type TransportRequest as DarajaRequest,
} from "./endpoint";
export { createTransport as createDarajaTransport } from "./transport";
