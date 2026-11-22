import {
	ApiError,
	createAccountBalanceError,
	createPaymentError,
	createPayoutError,
	createRefundError,
	ProviderUnavailableError,
	SenlyError,
} from "@senly/errors";
import { TransactionStatus } from "@senly/shared";

import type {
	BalancePort,
	CollectPort,
	Facts,
	InboundHandled,
	InboundPort,
	InboundRequest,
	LookupResult,
	NetworkCheck,
	PaymentProviderAdapter,
	PayoutPort,
	ProviderAsset,
	ProviderDescription,
	ProviderResult,
	RefundPort,
	StoredFacts,
} from "@/core/payments/contract";

import type { ProviderPort } from "../types";
import { getToken } from "./constant";
import { parseC2BCallbackBody, parseStkCallbackBody } from "./contracts";
import { buildDarajaStkEventFingerprint } from "./idempotency";
import {
	classifyProviderInitiationFailure,
	isFinalProviderRefusal,
	isSubscriberBusyRefusal,
} from "./initiation-outcome";
import type { DarajaSettings } from "./settings";
import { DARAJA_STK_FINAL_FAILURE_CODES } from "./stk-result-codes";
import type {
	DarajaClient,
	ReversalRequest,
	ReversalResponse,
	STKPushRequest,
	STKPushResponse,
	STKQueryResponse,
} from "./types";
import { isAllowedDarajaCallbackIp, tryNormalizePhoneNumber } from "./utils";

export { createDarajaClient } from "./client";

export const MPESA_ADAPTER_ID = "DARAJA";

export const MPESA_NETWORK = "mpesa";

export const mapStkQueryResult = (
	response: MpesaGapUnreceiptedQuery,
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

const INBOUND_ROUTES = [
	{ name: "stk_callback", method: "POST", path: "/payment_intents/callback" },
	{
		name: "c2b_validation",
		method: "POST",
		path: "/providers/daraja/c2b/validation",
	},
	{
		name: "c2b_confirmation",
		method: "POST",
		path: "/providers/daraja/c2b/confirmation",
	},
] as const satisfies InboundPort["routes"];

export type MpesaGapUnreceiptedQuery = STKQueryResponse;

export type MpesaGapResendableSend = STKPushResponse;

export type MpesaGapSecondaryReferences = ReversalResponse;

export interface MpesaContractGaps {
	unreceiptedQuery(
		checkoutRequestId: string,
	): Promise<MpesaGapUnreceiptedQuery>;
	resendableSend(request: STKPushRequest): Promise<MpesaGapResendableSend>;
	reversalWithSecondaryReferences(
		request: ReversalRequest,
	): Promise<MpesaGapSecondaryReferences>;
}

export interface MpesaAdapter extends PaymentProviderAdapter<
	typeof MPESA_ADAPTER_ID
> {
	readonly client: DarajaClient;
	readonly gaps: MpesaContractGaps;
}

export const isMpesaAdapter = (
	adapter: PaymentProviderAdapter,
): adapter is MpesaAdapter =>
	adapter.id === MPESA_ADAPTER_ID && "gaps" in adapter;

export const asMpesaAdapter = (
	adapter: PaymentProviderAdapter,
): MpesaAdapter => {
	if (!isMpesaAdapter(adapter)) {
		throw new SenlyError(
			`Provider ${adapter.id} is not the M-PESA adapter; register the adapter that createMpesaAdapter builds under the id ${MPESA_ADAPTER_ID}.`,
		);
	}
	return adapter;
};

export const isDarajaAnswer = (error: unknown): boolean =>
	isFinalProviderRefusal(error) ||
	isSubscriberBusyRefusal(error) ||
	(error instanceof ApiError && error.errorCode === "PAYMENT_METHOD_INACTIVE");

export interface MpesaAdapterInput {
	client: DarajaClient;
	settings: DarajaSettings;
	ports: readonly ProviderPort[];
}

const EPOCH = new Date(0);

const providerCodeOf = (error: ApiError): string => {
	const code = error.context?.provider_code;
	return typeof code === "string" && code !== "" ? code : error.errorCode;
};

const unavailable = (error: unknown): never => {
	if (error instanceof ProviderUnavailableError) throw error;
	throw new ProviderUnavailableError();
};

const answeredOrUnknown = async <T, R extends { kind: string }>(
	run: () => Promise<T>,
	started: (value: T) => R,
): Promise<
	R | { kind: "refused"; providerCode: string } | { kind: "outcome_unknown" }
> => {
	try {
		return started(await run());
	} catch (error) {
		if (isFinalProviderRefusal(error)) {
			return { kind: "refused" as const, providerCode: providerCodeOf(error) };
		}
		if (error instanceof ApiError) return { kind: "outcome_unknown" as const };
		return unavailable(error);
	}
};

const factsOf = (value: Record<string, unknown>): Facts => {
	const facts: Facts = {};
	for (const [key, field] of Object.entries(value)) {
		if (
			typeof field === "string" ||
			typeof field === "number" ||
			typeof field === "boolean" ||
			field === null
		) {
			facts[key] = field;
		}
	}
	return facts;
};

const settledFromEvents = (
	events: readonly StoredFacts[],
): ProviderResult | null => {
	for (const event of [...events].reverse()) {
		const { result_code: resultCode, receipt, amount } = event.facts;
		if (resultCode === undefined || resultCode === null) continue;
		if (String(resultCode) !== "0") {
			return {
				status: "failed",
				providerCode: String(resultCode),
				raw: event.facts,
			};
		}
		if (typeof receipt === "string" && typeof amount === "number") {
			return {
				status: "succeeded",
				amount: BigInt(amount),
				receipt,
				payer: null,
				raw: event.facts,
			};
		}
	}
	return null;
};

const decodeBody = (body: Uint8Array): unknown => {
	try {
		return JSON.parse(new TextDecoder().decode(body));
	} catch {
		return null;
	}
};

const NOT_HANDLED: InboundHandled = {
	eventId: null,
	providerCode: null,
	facts: [],
	redactedBody: null,
};

const handleStkCallback = (body: unknown): InboundHandled => {
	const callback = parseStkCallbackBody(body);
	return {
		eventId: buildDarajaStkEventFingerprint(callback),
		providerCode: String(callback.result_code),
		facts: [
			{
				kind: "attempt_hint",
				providerReference: callback.checkout_request_id,
				facts: factsOf({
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
	};
};

const handleC2BConfirmation = (body: unknown): InboundHandled => {
	const callback = parseC2BCallbackBody(body);
	return {
		eventId: callback.transaction_id,
		providerCode: null,
		facts: [
			{
				kind: "transfer",
				transaction: callback.transaction_id,
				origin: null,
				network: MPESA_NETWORK,
				assetId: KES.id,
				receipt: callback.transaction_id,
				from: null,
				to: callback.business_short_code,
				amount: BigInt(callback.transaction_amount),
				matchKeys: [callback.bill_ref_number],
				occurredAt: new Date(callback.transaction_at),
				trust: "seen",
				facts: factsOf({ transaction_type: callback.transaction_type }),
			},
		],
		redactedBody: { transaction_id: callback.transaction_id },
	};
};

export const createMpesaAdapter = (input: MpesaAdapterInput): MpesaAdapter => {
	const { client, settings } = input;
	const has = (port: ProviderPort) => input.ports.includes(port);
	const shortCode = settings.businessShortCode ?? "";
	const payoutShortCode = settings.b2cShortCode ?? shortCode;

	const description: ProviderDescription = {
		networks: [
			{
				id: MPESA_NETWORK,
				slug: MPESA_NETWORK,
				name: "M-PESA",
				family: "mpesa",
				methodType: "mobile_money",
				testnet: settings.environment === "sandbox",
				payer: { type: "phone", prefixes: ["254"] },
				accounts: [shortCode],
				acceptsUnsolicited: true,
				expectedWaitSeconds: { min: 10, max: 60 },
				explorerName: null,
				explorerTxTemplate: null,
				flow: "PUSH_PROMPT",
				assets: [KES],
			},
		],
		refunds: has("refund") ? "provider" : "none",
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
	};

	const gaps: MpesaContractGaps = {
		unreceiptedQuery: (checkoutRequestId) =>
			client.stkQuery({ checkout_request_id: checkoutRequestId }),
		resendableSend: (request) => client.stkPush(request),
		reversalWithSecondaryReferences: (request) =>
			client.reversalRequest(request),
	};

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
		send: (send) =>
			answeredOrUnknown(
				() =>
					client.stkPush({
						phone_number: send.payer,
						amount: Number(send.amount),
						account_reference: send.reference,
					}),
				(ack) => ({
					kind: "started" as const,
					providerReference: ack.CheckoutRequestID,
				}),
			),
		query: async (query) => {
			const stored = settledFromEvents(query.events);
			if (stored) return stored;
			if (query.providerReference === null) {
				return { status: "not_found", raw: null };
			}
			let response: STKQueryResponse;
			try {
				response = await client.stkQuery({
					checkout_request_id: query.providerReference,
				});
			} catch (error) {
				if (error instanceof ApiError) {
					return { status: "pending", raw: { code: providerCodeOf(error) } };
				}
				return unavailable(error);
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
		lookup: async (lookup): Promise<LookupResult> => {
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
							network: MPESA_NETWORK,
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
			if (!has("refund")) return { status: "not_found" };
			try {
				await client.transactionStatusQuery({
					transaction_id: lookup.transaction,
				});
			} catch (error) {
				if (error instanceof ApiError) return { status: "not_found" };
				return unavailable(error);
			}
			return { status: "pending", transfers: [] };
		},
	};

	const inbound: InboundPort = {
		routes: INBOUND_ROUTES,
		verify: async (request: InboundRequest) =>
			request.sourceIp !== null &&
			isAllowedDarajaCallbackIp(request.sourceIp, settings.callbackSourceIps)
				? "trusted"
				: "untrusted",
		handle: async (request) => {
			const body = decodeBody(request.body);
			try {
				switch (request.route) {
					case "stk_callback":
						return handleStkCallback(body);
					case "c2b_confirmation":
						return handleC2BConfirmation(body);
					default:
						return NOT_HANDLED;
				}
			} catch {
				return NOT_HANDLED;
			}
		},
	};

	const statusQuery = async (
		originalConversationId: string | null,
		events: readonly StoredFacts[],
	): Promise<ProviderResult> => {
		const stored = settledFromEvents(events);
		if (stored) return stored;
		if (originalConversationId === null) {
			return { status: "not_found", raw: null };
		}
		try {
			await client.transactionStatusQuery({
				original_conversation_id: originalConversationId,
			});
		} catch (error) {
			if (error instanceof ApiError) {
				return { status: "pending", raw: { code: providerCodeOf(error) } };
			}
			return unavailable(error);
		}
		return { status: "pending", raw: null };
	};

	const refund: RefundPort = {
		start: (start) =>
			answeredOrUnknown(
				() =>
					client.reversalRequest({
						transaction_id: start.receipt,
						amount: Number(start.amount),
					}),
				(ack) =>
					ack.ResponseCode === "0"
						? {
								kind: "started" as const,
								providerRefundReference: ack.OriginatorConversationID,
							}
						: {
								kind: "refused" as const,
								providerCode: ack.ResponseCode,
							},
			),
		query: (query) => statusQuery(query.providerRefundReference, query.events),
	};

	const payout: PayoutPort = {
		start: (start) =>
			answeredOrUnknown(
				() =>
					client.b2cPayment({
						originator_conversation_id: start.reference,
						phone_number: start.recipient,
						amount: Number(start.amount),
						command_id: "BusinessPayment",
						remarks: "Payout",
					}),
				(ack) => ({
					kind: "started" as const,
					providerPayoutReference: ack.OriginatorConversationID,
				}),
			),
		query: (query) => statusQuery(query.providerPayoutReference, query.events),
	};

	const balance: BalancePort = {
		accounts: () => [
			{ account: shortCode, purpose: "collect" },
			...(has("payout")
				? [{ account: payoutShortCode, purpose: "payout" as const }]
				: []),
		],
		request: (request) =>
			answeredOrUnknown(
				() =>
					client.accountBalance({
						app: request.purpose === "payout" ? "b2c" : "primary",
					}),
				() => ({ kind: "started" as const }),
			),
	};

	return {
		id: MPESA_ADAPTER_ID,
		client,
		gaps,
		describe: () => description,
		collect,
		inbound,
		...(has("refund") ? { refund } : {}),
		...(has("payout") ? { payout } : {}),
		...(has("refund") ? { balance } : {}),
		errors: {
			map: (providerCode, context) => {
				switch (context) {
					case "collect":
						return createPaymentError("DARAJA", providerCode, EPOCH).code;
					case "refund":
						return createRefundError("DARAJA", providerCode, EPOCH).code;
					case "payout":
						return createPayoutError("DARAJA", providerCode, EPOCH).code;
					case "balance":
						return createAccountBalanceError("DARAJA", providerCode, EPOCH)
							.code;
				}
			},
		},
		check: async (): Promise<NetworkCheck> => {
			try {
				await getToken();
			} catch (error) {
				if (
					error instanceof ApiError &&
					classifyProviderInitiationFailure(error).kind ===
						"definitive_rejection"
				) {
					return {
						outcome: "failed",
						code: providerCodeOf(error),
						results: [],
						latestTime: null,
					};
				}
				return unavailable(error);
			}
			return {
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			};
		},
	};
};
