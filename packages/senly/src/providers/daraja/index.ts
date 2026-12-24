import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
	ApiError,
	MPESA_PROVIDER_ERRORS,
	ProviderUnavailableError,
	SenlyError,
} from "@senly/errors";
import { createProviderLog } from "@senly/logger";
import { TransactionStatus } from "@senly/shared";
import * as z from "zod";

import {
	type BalancePort,
	type CollectPort,
	defineInboundPort,
	type Facts,
	fromMinorUnits,
	type InboundRequest,
	type InboundResponse,
	type InboundResult,
	type LookupResult,
	type NetworkCheck,
	type ObservePort,
	type PayerTransferWindow,
	type ObserveStream,
	type PaymentProviderAdapter,
	type PayoutPort,
	type ProviderAsset,
	type ProviderDescription,
	type ProviderResult,
	type RefundPort,
	type RefundsWithoutPort,
	type RefundStartResult,
	type ScanResult,
	type StartResult,
	type StoredFacts,
	type TransferFact,
	refundSupport,
	toSafeMinorUnits,
} from "@/core/payments/contract";
import type { RedisClient } from "@/core/types/redis";

import { darajaConsumerCredentials } from "./apps";
import { getCallbackTokenSecret, signCallbackToken } from "./callback-token";
import { createDarajaClient } from "./client";
import {
	buildC2BValidationResponse,
	type CallbackJson,
	parseC2BCallbackBody,
	parseStkCallbackBody,
	redactCallbackBody,
} from "./contracts";
import {
	buildDarajaStkEventFingerprint,
	DARAJA_PROVIDER_ACCOUNT_ID,
} from "./idempotency";
import { refuseDarajaRequests } from "./inactive-client";
import {
	isFinalProviderRefusal,
	isRequestNotSent,
	isSubscriberBusyRefusal,
} from "./initiation-outcome";
import { issueAccountBalanceQuery, issueB2CPayment } from "./issued-requests";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import {
	type DarajaSettings,
	type DarajaStkTarget,
	darajaApiUrl,
	darajaOptions,
	resolveDarajaEnvironment,
} from "./settings";
import { issueTransactionStatusQuery } from "./status-query";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "./stk-result-codes";
import { formatDarajaPullWindowDate } from "./time";
import type {
	C2BValidationResponseBody,
	DarajaClient,
	ParsedC2BCallback,
	ParsedPullTransactions,
	ParsedSTKCallback,
	STKQueryResponse,
} from "./types";
import { isAllowedDarajaCallbackIp, tryNormalizePhoneNumber } from "./utils";
import "./split-transport";

export { createDarajaClient } from "./client";
export { DARAJA_PROVIDER_ID } from "./provider-id";
export { formatDarajaTimestamp } from "./time";

export const DARAJA_NETWORK_ID = "mpesa";
export const DARAJA_PULL_STREAM_ID = "pull";
export const DARAJA_PULL_HISTORY_MS = 172_800_000;
export const DARAJA_PULL_POLL_EVERY_MS = 10 * 60_000;
export const DARAJA_PULL_OVERLAP_MS = 15 * 60_000;
export const DARAJA_PULL_BOUNDARY_BUFFER_MS = 5_000;
export const DARAJA_PULL_MAX_WINDOW_MS = 6 * 60 * 60_000;

export const DARAJA_PULL_STREAM: ObserveStream = Object.freeze({
	id: DARAJA_PULL_STREAM_ID,
	network: DARAJA_NETWORK_ID,
	activeEveryMs: DARAJA_PULL_POLL_EVERY_MS,
	idleEveryMs: DARAJA_PULL_POLL_EVERY_MS,
	historyMs: DARAJA_PULL_HISTORY_MS,
});

const DARAJA_PULL_PAGES_PER_SCAN = 20;
// 2,000 sits above one read's 1,280-page budget so a busy window always gets a second read, and caps a feed that never ends at 2,000 calls before the cursor fails.
const DARAJA_PULL_MAX_PAGES_PER_WINDOW = 2_000;
const DARAJA_PULL_RESUME_TOKEN = /^pull-resume:(\d+):(\d+):(\d+):(\d+)$/;
const DARAJA_PULL_SUCCESS_CODE = "1000";
const DARAJA_PULL_EMPTY_CODE = "1001";

const parseDarajaPullResumeToken = (token: string) => {
	const match = DARAJA_PULL_RESUME_TOKEN.exec(token);
	if (!match) return null;
	const resume = {
		queryStartMs: Number(match[1]),
		windowEndMs: Number(match[2]),
		offset: Number(match[3]),
		pages: Number(match[4]),
	};
	return Object.values(resume).every(Number.isSafeInteger) ? resume : null;
};

const darajaPullLog = (
	action: string,
	details: Readonly<Record<string, string | number>>,
) =>
	createProviderLog({
		action,
		outcome: "degraded",
		provider: { provider: DARAJA_PROVIDER_ID },
		details,
	});

export const mapStkQueryResult = (
	response: STKQueryResponse,
): TransactionStatus | null => {
	if (response.ResponseCode !== "0") return null;
	if (response.ResultCode === "0") return TransactionStatus.COMPLETED;
	if (DARAJA_STK_FINAL_FAILURE_CODES.has(response.ResultCode)) {
		return TransactionStatus.FAILED;
	}
	return null;
};

const KES: ProviderAsset = {
	id: "KES",
	symbol: "KES",
	decimals: 2,
	unit: "KES",
	step: 100n,
	min: 100n,
	max: 25_000_000n,
};

export type DarajaDirectClient = Pick<
	DarajaClient,
	| "stkPush"
	| "stkQuery"
	| "reversalRequest"
	| "transactionStatusQuery"
	| "b2cPayment"
	| "accountBalance"
	| "pullTransactions"
	| "parsePullTransactions"
>;

export interface DarajaAdapter extends PaymentProviderAdapter<
	typeof DARAJA_PROVIDER_ID
> {
	readonly directClient: DarajaDirectClient;
}

export const isDarajaAdapter = (
	adapter: PaymentProviderAdapter,
): adapter is DarajaAdapter =>
	adapter.id === DARAJA_PROVIDER_ID && "directClient" in adapter;

export const requireDarajaAdapter = (
	adapter: PaymentProviderAdapter,
): DarajaAdapter => {
	if (!isDarajaAdapter(adapter)) {
		throw new SenlyError(
			`Provider ${adapter.id} is not the Daraja adapter; register the adapter that createDarajaAdapter builds under the id ${DARAJA_PROVIDER_ID}.`,
		);
	}
	return adapter;
};

export const isDarajaRefusal = (error: Error): boolean =>
	isFinalProviderRefusal(error) ||
	isSubscriberBusyRefusal(error) ||
	(error instanceof ApiError && error.errorCode === "PAYMENT_METHOD_INACTIVE");

export type DarajaProbeFetch = (
	url: string,
	init: RequestInit,
) => Promise<Response>;

export interface DarajaAdapterConfig {
	client: DarajaClient;
	settings: DarajaSettings;
	fetch?: DarajaProbeFetch;
	redis?: Pick<RedisClient, "set">;
}

export const DARAJA_CREDENTIALS_REJECTED = "DARAJA_CREDENTIALS_REJECTED";

const probeToken = async (
	settings: DarajaSettings,
	doFetch: DarajaProbeFetch,
	signal: AbortSignal,
): Promise<NetworkCheck> => {
	const consumer = darajaConsumerCredentials(settings, "primary");
	const credentials = Buffer.from(
		`${consumer.key}:${consumer.secret}`,
	).toString("base64");
	let response: Response;
	try {
		response = await doFetch(
			`${darajaApiUrl(settings)}/oauth/v1/generate?grant_type=client_credentials`,
			{ headers: { Authorization: `Basic ${credentials}` }, signal },
		);
	} catch (error) {
		if (signal.aborted) throw error;
		throw new ProviderUnavailableError();
	}
	if (response.status === 400 || response.status === 401) {
		await response.body?.cancel();
		return {
			outcome: "failed",
			code: DARAJA_CREDENTIALS_REJECTED,
			results: [
				{ id: "token", status: "fail", code: DARAJA_CREDENTIALS_REJECTED },
			],
			latestTime: null,
		};
	}
	const body: unknown = response.ok
		? await response.json().catch(() => null)
		: await response.body?.cancel();
	const token = z.object({ access_token: z.string().min(1) }).safeParse(body);
	if (!token.success) {
		throw new ProviderUnavailableError({ source: response.status });
	}
	return {
		outcome: "passed",
		code: null,
		results: [{ id: "token", status: "pass", code: null }],
		latestTime: null,
	};
};

const DARAJA_REFUNDS_WITHOUT_PORT: RefundsWithoutPort = "none";

const providerCodeSchema = z.string().min(1);

const providerCodeOf = (error: ApiError): string =>
	providerCodeSchema.safeParse(error.context?.provider_code).data ??
	error.errorCode;

const unavailable = (error: Error): never => {
	if (error instanceof ProviderUnavailableError) throw error;
	throw new ProviderUnavailableError();
};

const isLocalDefect = (error: Error): boolean =>
	error instanceof SenlyError || error instanceof z.ZodError;

const isCollectSendRefusal = (error: Error): error is ApiError =>
	isFinalProviderRefusal(error) || isSubscriberBusyRefusal(error);

const startResultFrom = async <T, Started extends { kind: "started" }>(
	run: () => Promise<T>,
	started: (value: T) => StartResult<Started>,
	isRefusal: (error: Error) => error is ApiError = isFinalProviderRefusal,
): Promise<StartResult<Started>> => {
	try {
		return started(await run());
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		if (isRequestNotSent(error)) {
			return { kind: "not_sent", reason: "request_not_sent" };
		}
		if (isRefusal(error)) {
			return { kind: "refused", providerCode: providerCodeOf(error) };
		}
		if (error instanceof ApiError) return { kind: "outcome_unknown" };
		if (isLocalDefect(error)) throw error;
		return unavailable(error);
	}
};

const readFailure = (error: Error): never => {
	if (isLocalDefect(error)) throw error;
	return unavailable(error);
};

const scalarFacts = (
	value: Readonly<Record<string, string | number | boolean | null>>,
): Facts => ({ ...value });

const settledFactsSchema = z.object({
	receipt: z.string(),
	amount: z.number(),
});

const promptFactsSchema = z.object({
	merchant_request_id: z.string().optional(),
});

const lookupCallbackMetaSchema = z.object({
	callback_kind: z.string().optional(),
	callback_outcome: z.string().optional(),
});

const isAuthoritativeLookupEvent = (event: StoredFacts): boolean => {
	const meta = lookupCallbackMetaSchema.safeParse(event.facts);
	const callbackKind = meta.success ? meta.data.callback_kind : undefined;
	if (callbackKind !== undefined) {
		if (callbackKind !== "transaction_status") return false;
	} else if (
		event.route.includes("/stk") ||
		event.route.includes("/c2b") ||
		event.route.includes("/reversal")
	) {
		return false;
	}
	if (meta.success && meta.data.callback_outcome === "interim_result") {
		return false;
	}
	return true;
};

const settledFromEvents = (
	events: readonly StoredFacts[],
): ProviderResult | null => {
	for (const event of [...events].reverse()) {
		if (event.facts.callback_outcome === "interim_result") continue;
		const resultCode = event.facts.result_code ?? event.facts.provider_code;
		if (resultCode === undefined || resultCode === null) continue;
		if (String(resultCode) !== "0") {
			return {
				status: "failed",
				providerCode: String(resultCode),
				raw: event.facts,
			};
		}
		const settled = settledFactsSchema.safeParse(event.facts);
		if (settled.success) {
			return {
				status: "succeeded",
				amount: fromMinorUnits(settled.data.amount, KES),
				receipt: settled.data.receipt,
				payer: null,
				raw: event.facts,
			};
		}
	}
	return null;
};

const unreadable = (
	request: InboundRequest,
	code: "BODY_NOT_JSON" | "BODY_SCHEMA_MISMATCH",
	detail: string,
	response?: InboundResponse,
): InboundResult => {
	const result: InboundResult = {
		kind: "unreadable",
		code,
		detail,
		bodyBytes: request.body.byteLength,
		bodySha256: createHash("sha256").update(request.body).digest("hex"),
	};
	if (response !== undefined) result.response = response;
	return result;
};

const readCallback = <T>(
	request: InboundRequest,
	decode: (text: string) => T,
	handle: (parsed: T) => InboundResult,
	response?: InboundResponse,
): InboundResult => {
	let parsed: T;
	try {
		parsed = decode(new TextDecoder().decode(request.body));
	} catch (error) {
		if (error instanceof SyntaxError) {
			return unreadable(
				request,
				"BODY_NOT_JSON",
				"The body is not valid JSON.",
				response,
			);
		}
		if (error instanceof z.ZodError) {
			return unreadable(
				request,
				"BODY_SCHEMA_MISMATCH",
				error.issues
					.map((issue) => `${issue.path.join(".") || "body"}: ${issue.code}`)
					.join("; "),
				response,
			);
		}
		throw error;
	}
	return handle(parsed);
};

const resultCodeOf = z
	.object({
		Result: z.object({ ResultCode: z.union([z.string(), z.number()]) }),
	})
	.transform(({ Result }) => String(Result.ResultCode));

type StkPathCallback =
	| { kind: "stk"; callback: ParsedSTKCallback; body: CallbackJson }
	| { kind: "other"; resultCode: string | null; body: CallbackJson };

const decodeStkPath = (text: string): StkPathCallback => {
	const body: CallbackJson = JSON.parse(text);
	const envelope = z.record(z.string(), z.unknown()).parse(body);
	return "Body" in envelope
		? { kind: "stk", callback: parseStkCallbackBody(envelope), body }
		: {
				kind: "other",
				resultCode: resultCodeOf.safeParse(envelope).data ?? null,
				body,
			};
};

const decodeC2BCallback = (text: string) => {
	const body: CallbackJson = JSON.parse(text);
	return { body, callback: parseC2BCallbackBody(body) };
};

const jsonResponse = (
	body: C2BValidationResponseBody | { ResultCode: 0; ResultDesc: "Accepted" },
): InboundResponse => ({
	status: 200,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

const ACCEPTED = jsonResponse({ ResultCode: 0, ResultDesc: "Accepted" });

const C2B_REJECTED = jsonResponse(
	buildC2BValidationResponse({ accepted: false, result_code: "C2B00016" }),
);

const C2B_FOREIGN_ACCOUNT = jsonResponse(
	buildC2BValidationResponse({ accepted: false, result_code: "C2B00015" }),
);

const C2B_ACCEPTED = jsonResponse(
	buildC2BValidationResponse({ accepted: true }),
);

const PAYBILL_REFERENCE_WINDOW: PayerTransferWindow = {
	expiresAfterMs: 900_000,
	minExpiresAfterMs: 300_000,
	watchGraceMs: 3_600_000,
	minWatchGraceMs: 600_000,
};

const PAYBILL_REFERENCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const PAYBILL_REFERENCE_LENGTH = 8;

const describeDaraja = (input: {
	account: string | null;
	stkTarget: DarajaStkTarget["transactionType"] | null;
	testnet: boolean;
	refunds: ProviderDescription["refunds"];
	hasPull: boolean;
}): ProviderDescription => ({
	networks: [
		{
			id: DARAJA_NETWORK_ID,
			slug: DARAJA_NETWORK_ID,
			name: "M-PESA",
			family: "mpesa",
			methodType: "mobile_money",
			testnet: input.testnet,
			payer: { type: "phone", prefixes: ["254"] },
			accounts: input.account === null ? [] : [input.account],
			acceptsUnsolicited: true,
			expectedWaitSeconds: { min: 10, max: 60 },
			explorerName: null,
			explorerTxTemplate: null,
			flow: "PUSH_PROMPT",
			assets: [KES],
			payWithReference:
				input.account !== null && input.stkTarget === "paybill"
					? PAYBILL_REFERENCE_WINDOW
					: undefined,
		},
	],
	refunds: input.refunds,
	partialRefunds: true,
	timing: {
		checksAfterMs: [30_000, 60_000, 120_000],
		checkEveryMs: 3_600_000,
		hintChecksAfterMs: [30_000, 120_000, 300_000, 900_000, 86_400_000],
		unknownOutcomeFailAfterMs: 300_000,
		silentQueryAfterMs: 1_800_000,
		promptExpiresAfterMs: 300_000,
		promptWatchAfterMs: 86_400_000,
		receiptChecksAfterMs: {
			PUSH_PROMPT: [0, 300_000, 1_800_000, 7_200_000, 21_600_000],
			UNSOLICITED: input.hasPull
				? [
						30_000, 120_000, 600_000, 750_000, 1_350_000, 3_600_000, 21_600_000,
						72_000_000,
					]
				: [
						0, 30_000, 150_000, 750_000, 1_350_000, 3_600_000, 21_600_000,
						72_000_000,
					],
		},
	},
});

const DARAJA_INBOUND_PATHS = {
	stkCallback: "/payment_intents/callback",
	c2bValidation: "/providers/daraja/c2b/validation",
	c2bConfirmation: "/providers/daraja/c2b/confirmation",
} as const;

const darajaInbound = (
	shortCode: string | null,
	callbackSourceIps: () => readonly string[],
) => {
	const forAccount = (callback: ParsedC2BCallback) =>
		shortCode === null || callback.business_short_code === shortCode;
	return defineInboundPort({
		verify: async (request) =>
			request.sourceIp !== null &&
			isAllowedDarajaCallbackIp(request.sourceIp, callbackSourceIps())
				? "trusted"
				: "untrusted",
		routes: {
			stk: {
				method: "POST",
				path: DARAJA_INBOUND_PATHS.stkCallback,
				network: DARAJA_NETWORK_ID,
				handle: async (request) =>
					readCallback(request, decodeStkPath, (decoded): InboundResult =>
						decoded.kind === "stk"
							? {
									kind: "accepted",
									eventId: buildDarajaStkEventFingerprint(decoded.callback),
									providerCode: String(decoded.callback.result_code),
									facts: [
										{
											kind: "attempt_hint",
											providerReference: decoded.callback.checkout_request_id,
											facts: scalarFacts({
												result_code: decoded.callback.result_code,
												receipt:
													decoded.callback.provider_receipt_number ?? null,
												amount: decoded.callback.amount ?? null,
											}),
										},
									],
									redactedBody: redactCallbackBody(decoded.body),
									response: ACCEPTED,
								}
							: {
									kind: "accepted",
									eventId: null,
									providerCode: decoded.resultCode,
									facts: [],
									redactedBody: redactCallbackBody(decoded.body),
									response: ACCEPTED,
								},
					),
			},
			c2b_validation: {
				method: "POST",
				path: DARAJA_INBOUND_PATHS.c2bValidation,
				network: DARAJA_NETWORK_ID,
				handle: async (request) =>
					readCallback(
						request,
						decodeC2BCallback,
						({ body, callback }): InboundResult =>
							forAccount(callback)
								? {
										kind: "accepted",
										eventId: null,
										providerCode: null,
										facts: [],
										redactedBody: redactCallbackBody(body),
										response: C2B_ACCEPTED,
									}
								: {
										kind: "ignored",
										reason: "not_for_this_account",
										response: C2B_FOREIGN_ACCOUNT,
									},
						C2B_REJECTED,
					),
			},
			c2b_confirmation: {
				method: "POST",
				path: DARAJA_INBOUND_PATHS.c2bConfirmation,
				network: DARAJA_NETWORK_ID,
				handle: async (request) =>
					readCallback(
						request,
						decodeC2BCallback,
						({ body, callback }): InboundResult =>
							forAccount(callback)
								? {
										kind: "accepted",
										eventId: callback.transaction_id,
										providerCode: null,
										facts: [
											{
												kind: "transfer",
												transaction: callback.transaction_id,
												origin: null,
												network: DARAJA_NETWORK_ID,
												assetId: KES.id,
												receipt: callback.transaction_id,
												from: null,
												to: callback.business_short_code,
												amount: fromMinorUnits(
													callback.transaction_amount,
													KES,
												),
												matchKeys: [callback.bill_ref_number],
												occurredAt: new Date(callback.transaction_at * 1000),
												trust: "seen",
												facts: scalarFacts({
													transaction_type: callback.transaction_type,
												}),
											},
										],
										redactedBody: redactCallbackBody(body),
										response: ACCEPTED,
									}
								: {
										kind: "ignored",
										reason: "not_for_this_account",
										response: ACCEPTED,
									},
					),
			},
		},
	});
};

export const createDarajaAdapter = (
	config: DarajaAdapterConfig,
): DarajaAdapter => {
	const { client, settings, redis } = config;
	const shortCode = settings.collect.businessShortCode;

	const collect: CollectPort = {
		normalizePayer: (_network, value) => tryNormalizePhoneNumber(value),
		prepare: (prepare) => {
			if (prepare.network !== DARAJA_NETWORK_ID || prepare.assetId !== KES.id) {
				return {
					kind: "refused",
					code: "PAYMENT_METHOD_NOT_SUPPORTED_FOR_INVOICE",
				};
			}
			const amount = prepare.expectedAmount + prepare.offset;
			if (amount % KES.step !== 0n) {
				return { kind: "refused", code: "INVALID_AMOUNT" };
			}
			if (amount < KES.min || (KES.max !== null && amount > KES.max)) {
				return { kind: "refused", code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" };
			}
			if (prepare.payer === null) {
				const reference = Array.from(
					prepare.entropy.subarray(0, PAYBILL_REFERENCE_LENGTH),
					(byte) =>
						PAYBILL_REFERENCE_ALPHABET[
							byte % PAYBILL_REFERENCE_ALPHABET.length
						],
				).join("");
				return {
					kind: "prepared",
					amount,
					account: shortCode,
					matchKeys: [reference],
					nextAction: {
						type: "pay_with_reference",
						network: DARAJA_NETWORK_ID,
						account: shortCode,
						reference,
						amount: toSafeMinorUnits(amount, KES),
						currency: KES.unit,
					},
				};
			}
			return {
				kind: "prepared",
				amount,
				account: shortCode,
				matchKeys: [prepare.reference],
				nextAction: { type: "approve_on_phone" },
			};
		},
		send: (send, signal) => {
			const amount = toSafeMinorUnits(send.amount, KES);
			const callbackSecret =
				settings.callbackTokenSecret ?? getCallbackTokenSecret();
			return startResultFrom(
				() =>
					client.stkPush(
						{
							phone_number: send.payer,
							amount,
							account_reference: send.reference,
							callback_token: callbackSecret
								? signCallbackToken(
										send.paymentIntentId,
										callbackSecret,
										send.now,
									)
								: undefined,
						},
						{ signal },
					),
				(ack) => ({
					kind: "started",
					providerReference: ack.CheckoutRequestID,
					providerFacts: scalarFacts({
						checkout_request_id: ack.CheckoutRequestID,
						merchant_request_id: ack.MerchantRequestID,
					}),
				}),
				isCollectSendRefusal,
			);
		},
		query: async (query, signal) => {
			const stored = settledFromEvents(query.events);
			if (stored) return stored;
			if (!query.providerReference) {
				return { status: "not_found", raw: null };
			}
			let response: STKQueryResponse;
			try {
				response = await client.stkQuery(
					{ checkout_request_id: query.providerReference },
					{ signal },
				);
			} catch (error) {
				if (error instanceof ApiError) {
					return { status: "pending", raw: { code: providerCodeOf(error) } };
				}
				if (!(error instanceof Error)) throw error;
				return readFailure(error);
			}
			const facts = promptFactsSchema.safeParse(query.providerFacts ?? {});
			if (
				response.ResponseCode !== "0" ||
				response.CheckoutRequestID !== query.providerReference ||
				!facts.success ||
				(facts.data.merchant_request_id !== undefined &&
					facts.data.merchant_request_id !== response.MerchantRequestID)
			) {
				return { status: "pending", raw: response };
			}
			if (response.ResultCode === "0") {
				return {
					status: "confirmed_without_receipt",
					providerAccountId: DARAJA_PROVIDER_ACCOUNT_ID,
					description: response.ResultDesc,
					raw: response,
				};
			}
			if (DARAJA_STK_FINAL_FAILURE_CODES.has(response.ResultCode)) {
				return {
					status: "failed",
					providerCode: response.ResultCode,
					raw: response,
				};
			}
			return { status: "pending", raw: response };
		},
		lookup: async (lookup, signal): Promise<LookupResult> => {
			const paybillSettle =
				lookup.flow === "UNSOLICITED" && lookup.purpose === "settle";
			const stored = settledFromEvents(
				lookup.events.filter(isAuthoritativeLookupEvent),
			);
			if (stored?.status === "failed") {
				return { status: "failed", providerCode: stored.providerCode };
			}
			if (stored?.status === "succeeded" && !paybillSettle) {
				return {
					status: "final",
					transfers: [
						{
							kind: "transfer",
							transaction: lookup.transaction,
							origin: null,
							network: DARAJA_NETWORK_ID,
							assetId: KES.id,
							receipt: stored.receipt,
							from: null,
							to: shortCode,
							amount: stored.amount,
							matchKeys: [],
							occurredAt: lookup.now,
							trust: "final",
							facts: {},
						},
					],
				};
			}
			if (settings.refund === undefined) return { status: "not_found" };
			try {
				if (redis) {
					await issueTransactionStatusQuery(
						client,
						redis,
						{ transaction_id: lookup.transaction },
						paybillSettle
							? { signal, c2bReceipt: lookup.transaction }
							: { signal },
					);
				} else {
					await client.transactionStatusQuery(
						{ transaction_id: lookup.transaction },
						{ signal },
					);
				}
			} catch (error) {
				if (error instanceof ApiError) return { status: "not_found" };
				if (!(error instanceof Error)) throw error;
				return readFailure(error);
			}
			return { status: "pending", transfers: [] };
		},
	};

	const inbound = darajaInbound(shortCode, () => settings.callbackSourceIps);

	const statusQuery = async (
		originalConversationId: string | null,
		events: readonly StoredFacts[],
		signal: AbortSignal,
	): Promise<ProviderResult> => {
		const stored = settledFromEvents(events);
		if (stored) return stored;
		if (originalConversationId === null) {
			return { status: "not_found", raw: null };
		}
		try {
			if (redis) {
				await issueTransactionStatusQuery(
					client,
					redis,
					{ original_conversation_id: originalConversationId },
					{ signal },
				);
			} else {
				await client.transactionStatusQuery(
					{ original_conversation_id: originalConversationId },
					{ signal },
				);
			}
		} catch (error) {
			if (error instanceof ApiError) {
				return { status: "pending", raw: { code: providerCodeOf(error) } };
			}
			if (!(error instanceof Error)) throw error;
			return readFailure(error);
		}
		return { status: "pending", raw: null };
	};

	const refund: RefundPort = {
		start: (start, signal) => {
			const amount = toSafeMinorUnits(start.amount, KES);
			return startResultFrom(
				() =>
					client.reversalRequest(
						{
							transaction_id: start.receipt,
							amount,
							occasion: start.reference,
						},
						{ signal },
					),
				(ack): RefundStartResult =>
					ack.ResponseCode === "0"
						? {
								kind: "started",
								providerRefundReference: ack.OriginatorConversationID,
							}
						: MPESA_PROVIDER_ERRORS.codes.refund.has(ack.ResponseCode)
							? { kind: "refused", providerCode: ack.ResponseCode }
							: { kind: "outcome_unknown" },
			);
		},
		query: (query, signal) =>
			statusQuery(
				query.providerRefundReference ?? query.reference,
				query.events,
				signal,
			),
	};

	const payout: PayoutPort = {
		start: (start, signal) => {
			const amount = toSafeMinorUnits(start.amount, KES);
			const request = {
				originator_conversation_id: start.reference,
				phone_number: start.recipient,
				amount,
				command_id: "BusinessPayment" as const,
				remarks: "Payout",
			};
			return startResultFrom(
				() =>
					redis
						? issueB2CPayment(client, redis, request, { signal })
						: client.b2cPayment(request, { signal }),
				(ack) => ({
					kind: "started",
					providerPayoutReference: ack.ConversationID,
				}),
			);
		},
		query: (query, signal) =>
			statusQuery(
				query.reference || query.providerPayoutReference,
				query.events,
				signal,
			),
	};

	const payoutShortCode = settings.payout?.shortCode;
	const balance: BalancePort = {
		accounts: () =>
			payoutShortCode === undefined
				? [{ account: shortCode, purpose: "collect" }]
				: [
						{ account: shortCode, purpose: "collect" },
						{ account: payoutShortCode, purpose: "payout" },
					],
		request: (request, signal) => {
			const app: "b2c" | "primary" =
				request.purpose === "payout" ? "b2c" : "primary";
			const balanceRequest = { app };
			return startResultFrom(
				() =>
					redis
						? issueAccountBalanceQuery(client, redis, balanceRequest, {
								signal,
							})
						: client.accountBalance(balanceRequest, { signal }),
				() => ({ kind: "started" }),
			);
		},
	};

	const observe: ObservePort = {
		streams: () => [DARAJA_PULL_STREAM],
		head: async (stream, now) => {
			if (stream !== DARAJA_PULL_STREAM_ID) {
				throw new SenlyError(`Daraja has no observe stream ${stream}.`);
			}
			const order = BigInt(Math.trunc(now.getTime()));
			return {
				position: {
					order,
					token: formatDarajaPullWindowDate(Number(order)),
				},
				headTime: now,
				latestTime: now,
			};
		},
		scan: async (input, signal): Promise<ScanResult> => {
			if (input.stream !== DARAJA_PULL_STREAM_ID) {
				throw new SenlyError(`Daraja has no observe stream ${input.stream}.`);
			}
			const startMs = Number(input.after.order);
			const endMs = Number(input.upTo.order);
			if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs)) {
				throw new SenlyError(
					`Daraja Pull window [${input.after.order}, ${input.upTo.order}] is invalid.`,
				);
			}
			if (input.upTo.order <= input.after.order) {
				return {
					facts: [],
					dropped: [],
					next: input.after,
					nextTime: new Date(startMs),
				};
			}
			const earliestSafeMs =
				Math.ceil(
					(input.now.getTime() -
						DARAJA_PULL_HISTORY_MS +
						DARAJA_PULL_BOUNDARY_BUFFER_MS) /
						1000,
				) * 1000;
			const resume = parseDarajaPullResumeToken(input.after.token);
			const resumable =
				resume !== null &&
				resume.queryStartMs >= earliestSafeMs &&
				resume.queryStartMs <= resume.windowEndMs &&
				resume.windowEndMs > startMs &&
				resume.windowEndMs <= endMs;
			if (resume !== null && !resumable) {
				darajaPullLog("daraja.pull.resume_dropped", {
					start_date: formatDarajaPullWindowDate(resume.queryStartMs),
					end_date: formatDarajaPullWindowDate(resume.windowEndMs),
					offset: resume.offset,
					pages: resume.pages,
				}).warn(
					"Daraja Pull resume point is outside the 48-hour lookback or the read window; reading the window again from offset 0",
				);
			}
			const windowEndMs = resumable
				? resume.windowEndMs
				: Math.min(endMs, startMs + DARAJA_PULL_MAX_WINDOW_MS);
			const queryStartMs = resumable
				? resume.queryStartMs
				: Math.min(
						windowEndMs,
						Math.max(startMs - DARAJA_PULL_OVERLAP_MS, earliestSafeMs),
					);
			const start_date = formatDarajaPullWindowDate(queryStartMs);
			const end_date = formatDarajaPullWindowDate(windowEndMs);
			const facts: TransferFact[] = [];
			let offset = resumable ? resume.offset : 0;
			let pages = resumable ? resume.pages : 0;
			const stalled = {
				facts,
				dropped: [],
				next: input.after,
				nextTime: new Date(startMs),
			};
			if (pages >= DARAJA_PULL_MAX_PAGES_PER_WINDOW) {
				darajaPullLog("daraja.pull.page_ceiling", {
					start_date,
					end_date,
					offset,
					pages,
				}).warn(
					"Daraja Pull window still has rows after the page ceiling; the cursor stays on this window",
				);
				return stalled;
			}
			let exhausted = false;
			let previousFirstTransaction: string | undefined;

			for (
				let page = 0;
				page < DARAJA_PULL_PAGES_PER_SCAN &&
				pages < DARAJA_PULL_MAX_PAGES_PER_WINDOW;
				page += 1
			) {
				let parsed: ParsedPullTransactions;
				try {
					const response = await client.pullTransactions(
						{
							short_code: shortCode,
							start_date,
							end_date,
							offset,
						},
						{ signal },
					);
					parsed = client.parsePullTransactions(response);
				} catch (error) {
					if (signal.aborted) throw error;
					if (!(error instanceof Error)) throw error;
					return readFailure(error);
				}

				if (
					parsed.response_code !== DARAJA_PULL_EMPTY_CODE &&
					parsed.response_code !== DARAJA_PULL_SUCCESS_CODE
				) {
					throw new ProviderUnavailableError();
				}
				pages += 1;
				if (parsed.total_returned === 0) {
					exhausted = true;
					break;
				}
				const firstTransaction = parsed.transactions[0]?.transaction_id;
				if (
					firstTransaction !== undefined &&
					firstTransaction === previousFirstTransaction
				) {
					darajaPullLog("daraja.pull.page_repeated", {
						start_date,
						end_date,
						offset,
						pages,
					}).warn(
						"Daraja Pull returned the same page for two offsets; the cursor stays on this window",
					);
					return stalled;
				}
				previousFirstTransaction = firstTransaction;

				for (const tx of parsed.transactions) {
					facts.push({
						kind: "transfer",
						transaction: tx.transaction_id,
						origin: null,
						network: DARAJA_NETWORK_ID,
						assetId: KES.id,
						receipt: tx.transaction_id,
						from: tx.msisdn || null,
						to: shortCode,
						amount: fromMinorUnits(tx.amount, KES),
						matchKeys: tx.bill_ref_number ? [tx.bill_ref_number] : [],
						occurredAt: new Date(tx.transaction_at ?? windowEndMs),
						trust: "final",
						facts: scalarFacts({
							trx_date: tx.trx_date,
							transaction_at: tx.transaction_at,
							transaction_type: tx.transaction_type,
							bill_ref_number: tx.bill_ref_number,
						}),
					});
				}
				offset += parsed.total_returned;
			}

			const next = exhausted
				? windowEndMs === endMs
					? input.upTo
					: {
							order: BigInt(windowEndMs),
							token: formatDarajaPullWindowDate(windowEndMs),
						}
				: {
						order: input.after.order,
						token: `pull-resume:${queryStartMs}:${windowEndMs}:${offset}:${pages}`,
					};
			return {
				facts,
				dropped: [],
				next,
				nextTime: new Date(Number(next.order)),
			};
		},
	};

	const adapter: DarajaAdapter = {
		id: DARAJA_PROVIDER_ID,
		directClient: client,
		describe: () =>
			describeDaraja({
				account: shortCode,
				stkTarget: settings.stkTarget.transactionType,
				testnet: settings.environment === "sandbox",
				refunds: refundSupport(adapter.refund, DARAJA_REFUNDS_WITHOUT_PORT),
				hasPull: settings.pull !== undefined,
			}),
		collect,
		inbound,
		errors: MPESA_PROVIDER_ERRORS,
		check: (_input, signal) =>
			probeToken(settings, config.fetch ?? fetch, signal),
	};
	if (settings.pull !== undefined) adapter.observe = observe;
	if (settings.refund !== undefined) adapter.refund = refund;
	if (settings.payout !== undefined) adapter.payout = payout;
	if (settings.balance !== undefined) adapter.balance = balance;
	return adapter;
};

export const createInactiveDarajaAdapter = (
	refusal: () => Error,
	client: DarajaClient = createDarajaClient(),
): DarajaAdapter => {
	const refuse = async (): Promise<never> => {
		throw refusal();
	};
	return {
		id: DARAJA_PROVIDER_ID,
		directClient: refuseDarajaRequests(client, refusal),
		describe: () =>
			describeDaraja({
				account: null,
				stkTarget: null,
				testnet: resolveDarajaEnvironment() === "sandbox",
				refunds: refundSupport(undefined, DARAJA_REFUNDS_WITHOUT_PORT),
				hasPull: false,
			}),
		collect: {
			normalizePayer: (_network, value) => tryNormalizePhoneNumber(value),
			prepare: () => ({ kind: "refused", code: "PAYMENT_METHOD_INACTIVE" }),
			send: refuse,
			query: refuse,
			lookup: refuse,
		},
		inbound: darajaInbound(null, () => darajaOptions().callbackSourceIps),
		errors: MPESA_PROVIDER_ERRORS,
		check: refuse,
	};
};
