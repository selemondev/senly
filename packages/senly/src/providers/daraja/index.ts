import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import {
	ApiError,
	MPESA_PROVIDER_ERRORS,
	ProviderUnavailableError,
	SenlyError,
} from "@senly/errors";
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
	type PaymentProviderAdapter,
	type PayoutPort,
	type ProviderAsset,
	type ProviderDescription,
	type ProviderResult,
	type RefundPort,
	type RefundsWithoutPort,
	type RefundStartResult,
	type StartResult,
	type StoredFacts,
	refundSupport,
	toSafeMinorUnits,
} from "@/core/payments/contract";

import { darajaConsumerCredentials } from "./apps";
import { createDarajaClient } from "./client";
import { BASE_URLS } from "./constant";
import {
	buildC2BValidationResponse,
	parseC2BCallbackBody,
	parseStkCallbackBody,
} from "./contracts";
import { buildDarajaStkEventFingerprint } from "./idempotency";
import { refuseDarajaRequests } from "./inactive-client";
import {
	isFinalProviderRefusal,
	isRequestNotSent,
	isSubscriberBusyRefusal,
} from "./initiation-outcome";
import { DARAJA_PROVIDER_ID } from "./provider-id";
import { type DarajaSettings, resolveDarajaEnvironment } from "./settings";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "./stk-result-codes";
import type {
	C2BValidationResponseBody,
	DarajaClient,
	STKQueryResponse,
} from "./types";
import { isAllowedDarajaCallbackIp, tryNormalizePhoneNumber } from "./utils";

export { createDarajaClient } from "./client";
export { DARAJA_PROVIDER_ID } from "./provider-id";
export { formatDarajaTimestamp } from "./time";

export const DARAJA_NETWORK_ID = "mpesa";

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
			`${BASE_URLS[settings.environment]}/oauth/v1/generate?grant_type=client_credentials`,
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

const startResultFrom = async <T, Started extends { kind: "started" }>(
	run: () => Promise<T>,
	started: (value: T) => StartResult<Started>,
): Promise<StartResult<Started>> => {
	try {
		return started(await run());
	} catch (error) {
		if (!(error instanceof Error)) throw error;
		if (isRequestNotSent(error)) {
			return { kind: "not_sent", reason: "request_not_sent" };
		}
		if (isFinalProviderRefusal(error)) {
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

const settledFromEvents = (
	events: readonly StoredFacts[],
): ProviderResult | null => {
	for (const event of [...events].reverse()) {
		const resultCode = event.facts.result_code;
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

const decodeStkCallback = (text: string) =>
	parseStkCallbackBody(JSON.parse(text));

const decodeC2BCallback = (text: string) =>
	parseC2BCallbackBody(JSON.parse(text));

const jsonResponse = (body: C2BValidationResponseBody): InboundResponse => ({
	status: 200,
	headers: { "content-type": "application/json" },
	body: JSON.stringify(body),
});

const C2B_REJECTED = jsonResponse(
	buildC2BValidationResponse({ accepted: false, result_code: "C2B00016" }),
);

const C2B_FOREIGN_ACCOUNT = jsonResponse(
	buildC2BValidationResponse({ accepted: false, result_code: "C2B00015" }),
);

const C2B_ACCEPTED = jsonResponse(
	buildC2BValidationResponse({ accepted: true }),
);

const describeDaraja = (input: {
	account: string | null;
	testnet: boolean;
	refunds: ProviderDescription["refunds"];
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
		},
	],
	refunds: input.refunds,
	partialRefunds: true,
	timing: {
		checksAfterMs: [30_000, 60_000, 120_000],
		checkEveryMs: 300_000,
		hintChecksAfterMs: [30_000, 120_000, 300_000, 900_000],
		unknownOutcomeFailAfterMs: 300_000,
		silentQueryAfterMs: 1_800_000,
		promptExpiresAfterMs: 300_000,
		promptWatchAfterMs: 86_400_000,
		receiptChecksAfterMs: { PUSH_PROMPT: [900_000] },
	},
});

const DARAJA_INBOUND_PATHS = {
	stkCallback: "/payment_intents/callback",
	c2bValidation: "/providers/daraja/c2b/validation",
	c2bConfirmation: "/providers/daraja/c2b/confirmation",
} as const;

const verifyCallbackSource =
	(callbackSourceIps: readonly string[]) =>
	async (request: InboundRequest): Promise<"trusted" | "untrusted"> =>
		request.sourceIp !== null &&
		isAllowedDarajaCallbackIp(request.sourceIp, callbackSourceIps)
			? "trusted"
			: "untrusted";

export const createDarajaAdapter = (
	config: DarajaAdapterConfig,
): DarajaAdapter => {
	const { client, settings } = config;
	const shortCode = settings.collect.businessShortCode;

	const collect: CollectPort = {
		normalizePayer: (_network, value) => tryNormalizePhoneNumber(value),
		prepare: (prepare) => {
			const amount = prepare.expectedAmount + prepare.offset;
			if (amount % KES.step !== 0n) {
				return { kind: "refused", code: "INVALID_AMOUNT" };
			}
			if (amount < KES.min || (KES.max !== null && amount > KES.max)) {
				return { kind: "refused", code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" };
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
			return startResultFrom(
				() =>
					client.stkPush(
						{
							phone_number: send.payer,
							amount,
							account_reference: send.reference,
						},
						{ signal },
					),
				(ack) => ({
					kind: "started",
					providerReference: ack.CheckoutRequestID,
				}),
			);
		},
		query: async (query, signal) => {
			const stored = settledFromEvents(query.events);
			if (stored) return stored;
			if (query.providerReference === null) {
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
			if (
				response.ResponseCode === "0" &&
				DARAJA_STK_FINAL_FAILURE_CODES.has(response.ResultCode)
			) {
				return {
					status: "failed",
					providerCode: response.ResultCode,
					raw: response,
				};
			}
			return { status: "pending", raw: response };
		},
		lookup: async (lookup, signal): Promise<LookupResult> => {
			const stored = settledFromEvents(lookup.events);
			if (stored?.status === "failed") {
				return { status: "failed", providerCode: stored.providerCode };
			}
			if (stored?.status === "succeeded") {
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
				await client.transactionStatusQuery(
					{ transaction_id: lookup.transaction },
					{ signal },
				);
			} catch (error) {
				if (error instanceof ApiError) return { status: "not_found" };
				if (!(error instanceof Error)) throw error;
				return readFailure(error);
			}
			return { status: "pending", transfers: [] };
		},
	};

	const inbound = defineInboundPort({
		verify: verifyCallbackSource(settings.callbackSourceIps),
		routes: {
			stk_callback: {
				method: "POST",
				path: DARAJA_INBOUND_PATHS.stkCallback,
				handle: async (request) =>
					readCallback(request, decodeStkCallback, (callback) => ({
						kind: "accepted",
						eventId: buildDarajaStkEventFingerprint(callback),
						providerCode: String(callback.result_code),
						facts: [
							{
								kind: "attempt_hint",
								providerReference: callback.checkout_request_id,
								facts: scalarFacts({
									result_code: callback.result_code,
									receipt: callback.provider_receipt_number ?? null,
									amount: callback.amount ?? null,
								}),
							},
						],
						redactedBody: {
							checkout_request_id: callback.checkout_request_id,
							result_code: callback.result_code,
						},
					})),
			},
			c2b_validation: {
				method: "POST",
				path: DARAJA_INBOUND_PATHS.c2bValidation,
				handle: async (request) =>
					readCallback(
						request,
						decodeC2BCallback,
						(callback): InboundResult =>
							callback.business_short_code === shortCode
								? {
										kind: "accepted",
										eventId: null,
										providerCode: null,
										facts: [],
										redactedBody: { transaction_id: callback.transaction_id },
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
				handle: async (request) =>
					readCallback(request, decodeC2BCallback, (callback): InboundResult =>
						callback.business_short_code === shortCode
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
											amount: fromMinorUnits(callback.transaction_amount, KES),
											matchKeys: [callback.bill_ref_number],
											occurredAt: new Date(callback.transaction_at),
											trust: "seen",
											facts: scalarFacts({
												transaction_type: callback.transaction_type,
											}),
										},
									],
									redactedBody: { transaction_id: callback.transaction_id },
								}
							: { kind: "ignored", reason: "not_for_this_account" },
					),
			},
		},
	});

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
			await client.transactionStatusQuery(
				{ original_conversation_id: originalConversationId },
				{ signal },
			);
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
						{ transaction_id: start.receipt, amount },
						{ signal },
					),
				(ack): RefundStartResult =>
					ack.ResponseCode === "0"
						? {
								kind: "started",
								providerRefundReference: ack.OriginatorConversationID,
							}
						: { kind: "refused", providerCode: ack.ResponseCode },
			);
		},
		query: (query, signal) =>
			statusQuery(query.providerRefundReference, query.events, signal),
	};

	const payout: PayoutPort = {
		start: (start, signal) => {
			const amount = toSafeMinorUnits(start.amount, KES);
			return startResultFrom(
				() =>
					client.b2cPayment(
						{
							originator_conversation_id: start.reference,
							phone_number: start.recipient,
							amount,
							command_id: "BusinessPayment",
							remarks: "Payout",
						},
						{ signal },
					),
				(ack) => ({
					kind: "started",
					providerPayoutReference: ack.OriginatorConversationID,
				}),
			);
		},
		query: (query, signal) =>
			statusQuery(query.providerPayoutReference, query.events, signal),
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
		request: (request, signal) =>
			startResultFrom(
				() =>
					client.accountBalance(
						{ app: request.purpose === "payout" ? "b2c" : "primary" },
						{ signal },
					),
				() => ({ kind: "started" }),
			),
	};

	const adapter: DarajaAdapter = {
		id: DARAJA_PROVIDER_ID,
		directClient: client,
		describe: () =>
			describeDaraja({
				account: shortCode,
				testnet: settings.environment === "sandbox",
				refunds: refundSupport(adapter.refund, DARAJA_REFUNDS_WITHOUT_PORT),
			}),
		collect,
		inbound,
		errors: MPESA_PROVIDER_ERRORS,
		check: (_input, signal) =>
			probeToken(settings, config.fetch ?? fetch, signal),
	};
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
				testnet: resolveDarajaEnvironment() === "sandbox",
				refunds: refundSupport(undefined, DARAJA_REFUNDS_WITHOUT_PORT),
			}),
		collect: {
			normalizePayer: (_network, value) => tryNormalizePhoneNumber(value),
			prepare: () => ({ kind: "refused", code: "PAYMENT_METHOD_INACTIVE" }),
			send: refuse,
			query: refuse,
			lookup: refuse,
		},
		inbound: defineInboundPort({
			verify: verifyCallbackSource([]),
			routes: {
				stk_callback: {
					method: "POST",
					path: DARAJA_INBOUND_PATHS.stkCallback,
					handle: refuse,
				},
				c2b_validation: {
					method: "POST",
					path: DARAJA_INBOUND_PATHS.c2bValidation,
					handle: refuse,
				},
				c2b_confirmation: {
					method: "POST",
					path: DARAJA_INBOUND_PATHS.c2bConfirmation,
					handle: refuse,
				},
			},
		}),
		errors: MPESA_PROVIDER_ERRORS,
		check: refuse,
	};
};
