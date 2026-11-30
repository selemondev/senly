import * as z from "zod";

import { now } from "@/core/context/clock";
import type { TestClockOutcomeName } from "@/core/test-clocks/outcomes";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";

import type { DarajaFetchResponse } from "../client";
import { c2bValidationResponseSchema } from "../contracts";
import { DARAJA_NETWORK_ID } from "../index";
import { findIssuedRequest } from "../issued-requests";
import { minorUnitsToShillings } from "../money-scale";
import { buildC2BConfirmationFromPull } from "../process";
import { findIssuedTransactionStatusQuery } from "../status-query";
import { formatDarajaTimestamp } from "../time";
import type {
	AccountBalanceResponse,
	B2CPaymentResponse,
	ReversalResponse,
	STKCallbackBody,
	STKPushResponse,
	STKQueryResponse,
	TransactionStatusQueryResponse,
	TransactionStatusResultBody,
} from "../types";
import { resolveC2BUrls } from "../utils";
import {
	postToSenly,
	scheduleDelivery,
	type SimulatorDeliver,
} from "./deliver";
import {
	decideOutcome,
	OUTCOME_RESULT_CODES,
	OUTCOME_RESULT_DESCRIPTIONS,
} from "./outcomes";

const CALLBACK_DELAY_MS = 5_000;

const stkPushSchema = z.object({
	PhoneNumber: z.string(),
	Amount: z.number(),
	CallBackURL: z.string(),
});
const stkQuerySchema = z.object({ CheckoutRequestID: z.string() });
const resultUrlSchema = z.object({ ResultURL: z.string() });
const transactionStatusSchema = z.object({
	TransactionID: z.string(),
	OriginalConversationID: z.string(),
	ResultURL: z.string(),
});
const b2cPaymentSchema = z.object({
	OriginatorConversationID: z.string(),
	PartyB: z.string(),
	Amount: z.number(),
	ResultURL: z.string(),
});

type SimulatorResult<T> =
	| { data: T; error: null }
	| { data: null; error: { status: number; statusText: string } };

const ok = <T>(data: T): SimulatorResult<T> => ({ data, error: null });

const receiptNumber = () =>
	crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();

export type SimulatorDeps = {
	testClockId: string;
	internalAdapter: InternalAdapter;
	deliver: SimulatorDeliver;
	queues: InternalQueues;
	redis: Pick<RedisClient, "get" | "set">;
};

const stkPush = async (
	deps: SimulatorDeps,
	payload: z.output<typeof stkPushSchema>,
): Promise<SimulatorResult<STKPushResponse>> => {
	const { testClockId, internalAdapter } = deps;
	const phone = String(payload.PhoneNumber);
	const queued = await internalAdapter.takeTestClockOutcome(
		testClockId,
		"payment",
		DARAJA_NETWORK_ID,
	);
	const outcome = decideOutcome({ queued, phone });
	const merchantRequestId = crypto.randomUUID();
	const checkoutRequestId = `ws_CO_${crypto.randomUUID()}`;
	await internalAdapter.recordSimulatedResult(
		testClockId,
		checkoutRequestId,
		outcome,
		now(),
	);

	if (outcome !== "no_response") {
		const resultCode = OUTCOME_RESULT_CODES[outcome];
		const body: STKCallbackBody = {
			Body: {
				stkCallback: {
					MerchantRequestID: merchantRequestId,
					CheckoutRequestID: checkoutRequestId,
					ResultCode: resultCode,
					ResultDesc: OUTCOME_RESULT_DESCRIPTIONS[outcome],
					...(resultCode === 0 && {
						CallbackMetadata: {
							Item: [
								{ Name: "Amount", Value: payload.Amount },
								{ Name: "MpesaReceiptNumber", Value: receiptNumber() },
								{
									Name: "TransactionDate",
									Value: Number(
										formatDarajaTimestamp(now().getTime() + CALLBACK_DELAY_MS),
									),
								},
								{ Name: "PhoneNumber", Value: Number(phone) },
							],
						},
					}),
				},
			},
		};
		await scheduleDelivery({
			testClockId: deps.testClockId,
			queues: deps.queues,
			deliver: deps.deliver,
			url: payload.CallBackURL,
			body,
			ready: async () =>
				(await internalAdapter.findPaymentIntentByProviderTransactionId(
					"DARAJA",
					checkoutRequestId,
				)) !== null,
		});
	}

	return ok({
		MerchantRequestID: merchantRequestId,
		CheckoutRequestID: checkoutRequestId,
		ResponseCode: "0",
		ResponseDescription: "Success. Request accepted for processing",
		CustomerMessage: "Success. Request accepted for processing",
	});
};

const stkQuery = async (
	deps: SimulatorDeps,
	payload: z.output<typeof stkQuerySchema>,
): Promise<SimulatorResult<STKQueryResponse>> => {
	const outcome = await deps.internalAdapter.findSimulatedResult(
		deps.testClockId,
		payload.CheckoutRequestID,
	);
	if (!outcome) {
		return {
			data: null,
			error: { status: 500, statusText: "The transaction is being processed" },
		};
	}

	return ok({
		ResponseCode: "0",
		ResponseDescription: "The service request has been accepted successfully",
		MerchantRequestID: crypto.randomUUID(),
		CheckoutRequestID: payload.CheckoutRequestID,
		ResultCode: String(OUTCOME_RESULT_CODES[outcome]),
		ResultDesc: OUTCOME_RESULT_DESCRIPTIONS[outcome],
	});
};

const resultBody = (input: {
	originatorConversationId: string;
	conversationId: string;
	outcome: TestClockOutcomeName;
	transactionStatus: string;
	queryAccepted?: boolean;
}): TransactionStatusResultBody => ({
	Result: {
		ResultType: 0,
		ResultCode: input.queryAccepted ? 0 : OUTCOME_RESULT_CODES[input.outcome],
		ResultDesc: input.queryAccepted
			? "The service request is processed successfully."
			: OUTCOME_RESULT_DESCRIPTIONS[input.outcome],
		OriginatorConversationID: input.originatorConversationId,
		ConversationID: input.conversationId,
		TransactionID: receiptNumber(),
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionStatus", Value: input.transactionStatus },
			],
		},
	},
});

const reversal = async (
	deps: SimulatorDeps,
	payload: z.output<typeof resultUrlSchema>,
): Promise<SimulatorResult<ReversalResponse>> => {
	const { testClockId, internalAdapter } = deps;
	const outcome =
		(await internalAdapter.takeTestClockOutcome(
			testClockId,
			"refund",
			DARAJA_NETWORK_ID,
		)) ?? "success";
	const originatorConversationId = crypto.randomUUID();
	const conversationId = `AG_${crypto.randomUUID()}`;
	await internalAdapter.recordSimulatedResult(
		testClockId,
		originatorConversationId,
		outcome,
		now(),
	);

	if (outcome !== "no_response") {
		await scheduleDelivery({
			testClockId: deps.testClockId,
			queues: deps.queues,
			deliver: deps.deliver,
			url: payload.ResultURL,
			body: resultBody({
				originatorConversationId,
				conversationId,
				outcome,
				transactionStatus: outcome === "success" ? "Reversed" : "Failed",
			}),
			ready: async () =>
				(await internalAdapter.findRefundByProviderReference(
					originatorConversationId,
				)) !== null,
		});
	}

	return ok({
		OriginatorConversationID: originatorConversationId,
		ConversationID: conversationId,
		ResponseCode: "0",
		ResponseDescription: "Accept the service request successfully.",
	});
};

const stkReceiptResultBody = (input: {
	originatorConversationId: string;
	conversationId: string;
	receipt: string;
	amount: number;
	phone: string;
}): TransactionStatusResultBody => ({
	Result: {
		ResultType: 0,
		ResultCode: 0,
		ResultDesc: "The service request is processed successfully.",
		OriginatorConversationID: input.originatorConversationId,
		ConversationID: input.conversationId,
		TransactionID: input.receipt,
		ResultParameters: {
			ResultParameter: [
				{ Key: "ReceiptNo", Value: input.receipt },
				{ Key: "TransactionStatus", Value: "Completed" },
				{ Key: "Amount", Value: minorUnitsToShillings(input.amount) },
				{
					Key: "DebitPartyName",
					Value: `${input.phone.replace(/^\+/, "")} - Test Customer`,
				},
				{
					Key: "FinalisedTime",
					Value: formatDarajaTimestamp(now().getTime() + CALLBACK_DELAY_MS),
				},
			],
		},
	},
});

const transactionStatus = async (
	deps: SimulatorDeps,
	payload: z.output<typeof transactionStatusSchema>,
): Promise<SimulatorResult<TransactionStatusQueryResponse>> => {
	const reference = payload.OriginalConversationID || payload.TransactionID;
	const outcome = await deps.internalAdapter.findSimulatedResult(
		deps.testClockId,
		reference,
	);
	const originatorConversationId = crypto.randomUUID();
	const conversationId = `AG_${crypto.randomUUID()}`;

	const stkReceiptBody = async () => {
		const issued = await findIssuedTransactionStatusQuery(
			deps.redis,
			originatorConversationId,
		);
		const callback = issued?.stk_receipt?.callback;
		if (!callback?.provider_receipt_number) return null;
		const intent = await deps.internalAdapter.findPaymentIntentById(
			callback.payment_intent_id,
		);
		const payer = intent
			? await deps.internalAdapter.findPaymentIntentPayer(intent.id)
			: null;
		if (!intent || !payer?.phone_number) return null;
		return stkReceiptResultBody({
			originatorConversationId,
			conversationId,
			receipt: callback.provider_receipt_number,
			amount: intent.amount,
			phone: payer.phone_number,
		});
	};
	const body =
		outcome === "no_response"
			? null
			: outcome
				? resultBody({
						originatorConversationId,
						conversationId,
						outcome,
						transactionStatus: outcome === "success" ? "Completed" : "Declined",
						queryAccepted: true,
					})
				: stkReceiptBody;
	if (body) {
		await scheduleDelivery({
			testClockId: deps.testClockId,
			queues: deps.queues,
			deliver: deps.deliver,
			url: payload.ResultURL,
			body,
			ready: async () =>
				(await findIssuedTransactionStatusQuery(
					deps.redis,
					originatorConversationId,
				)) !== null,
		});
	}

	return ok({
		OriginatorConversationID: originatorConversationId,
		ConversationID: conversationId,
		ResponseCode: "0",
		ResponseDescription: "Accept the service request successfully.",
	});
};

const B2C_FAILURES: Partial<
	Record<TestClockOutcomeName, { code: number; description: string }>
> = {
	insufficient_funds: {
		code: 1,
		description: "The balance is insufficient for the transaction.",
	},
	cancelled: {
		code: 11,
		description: "The DebitParty is in an invalid state.",
	},
	wrong_pin: {
		code: 2001,
		description: "The initiator information is invalid.",
	},
};

const dottedDateTime = (epochMs: number): string => {
	const stamp = formatDarajaTimestamp(epochMs);
	return `${stamp.slice(6, 8)}.${stamp.slice(4, 6)}.${stamp.slice(0, 4)} ${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}`;
};

const b2cResultBody = (input: {
	originatorConversationId: string;
	conversationId: string;
	outcome: TestClockOutcomeName;
	amount: number;
	phone: string;
}): TransactionStatusResultBody => {
	const failure = B2C_FAILURES[input.outcome];
	const receipt = receiptNumber();
	return {
		Result: {
			ResultType: 0,
			ResultCode: failure?.code ?? 0,
			ResultDesc:
				failure?.description ??
				"The service request is processed successfully.",
			OriginatorConversationID: input.originatorConversationId,
			ConversationID: input.conversationId,
			TransactionID: receipt,
			...(failure
				? {}
				: {
						ResultParameters: {
							ResultParameter: [
								{ Key: "TransactionAmount", Value: input.amount },
								{ Key: "TransactionReceipt", Value: receipt },
								{ Key: "B2CRecipientIsRegisteredCustomer", Value: "Y" },
								{ Key: "B2CChargesPaidAccountAvailableFunds", Value: 0 },
								{
									Key: "ReceiverPartyPublicName",
									Value: `${input.phone} - Test Customer`,
								},
								{
									Key: "TransactionCompletedDateTime",
									Value: dottedDateTime(now().getTime() + CALLBACK_DELAY_MS),
								},
								{ Key: "B2CUtilityAccountAvailableFunds", Value: 1_000_000 },
								{ Key: "B2CWorkingAccountAvailableFunds", Value: 1_000_000 },
							],
						},
					}),
		},
	};
};

const b2cPayment = async (
	deps: SimulatorDeps,
	payload: z.output<typeof b2cPaymentSchema>,
): Promise<SimulatorResult<B2CPaymentResponse>> => {
	const { testClockId, internalAdapter } = deps;
	const outcome =
		(await internalAdapter.takeTestClockOutcome(
			testClockId,
			"payout",
			DARAJA_NETWORK_ID,
		)) ?? "success";
	const originatorConversationId = payload.OriginatorConversationID;
	const conversationId = `AG_${crypto.randomUUID()}`;
	await internalAdapter.recordSimulatedResult(
		testClockId,
		originatorConversationId,
		outcome,
		now(),
	);

	if (outcome !== "no_response") {
		await scheduleDelivery({
			testClockId,
			queues: deps.queues,
			deliver: deps.deliver,
			url: payload.ResultURL,
			body: b2cResultBody({
				originatorConversationId,
				conversationId,
				outcome,
				amount: payload.Amount,
				phone: payload.PartyB,
			}),
			ready: async () =>
				(await findIssuedRequest(deps.redis, originatorConversationId))
					?.conversation_id === conversationId,
		});
	}

	return ok({
		OriginatorConversationID: originatorConversationId,
		ConversationID: conversationId,
		ResponseCode: "0",
		ResponseDescription: "Accept the service request successfully.",
	});
};

const SIMULATED_ACCOUNT_BALANCE = [
	"Working Account|KES|1000000.00|1000000.00|0.00|0.00",
	"Float Account|KES|0.00|0.00|0.00|0.00",
	"Utility Account|KES|1000000.00|1000000.00|0.00|0.00",
	"Charges Paid Account|KES|0.00|0.00|0.00|0.00",
	"Organization Settlement Account|KES|0.00|0.00|0.00|0.00",
].join("&");

const accountBalance = async (
	deps: SimulatorDeps,
	payload: z.output<typeof resultUrlSchema>,
): Promise<SimulatorResult<AccountBalanceResponse>> => {
	const originatorConversationId = crypto.randomUUID();
	const conversationId = `AG_${crypto.randomUUID()}`;

	await scheduleDelivery({
		testClockId: deps.testClockId,
		queues: deps.queues,
		deliver: deps.deliver,
		url: payload.ResultURL,
		body: {
			Result: {
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				OriginatorConversationID: originatorConversationId,
				ConversationID: conversationId,
				TransactionID: receiptNumber(),
				ResultParameters: {
					ResultParameter: [
						{ Key: "AccountBalance", Value: SIMULATED_ACCOUNT_BALANCE },
						{
							Key: "BOCompletedTime",
							Value: formatDarajaTimestamp(now().getTime() + CALLBACK_DELAY_MS),
						},
					],
				},
			},
		},
		ready: async () =>
			(await findIssuedRequest(deps.redis, originatorConversationId))
				?.conversation_id === conversationId,
	});

	return ok({
		OriginatorConversationID: originatorConversationId,
		ConversationID: conversationId,
		ResponseCode: "0",
		ResponseDescription: "Accept the service request successfully.",
	});
};

export const createSimulatorFetch =
	(
		deps: SimulatorDeps,
	): ((
		path: string,
		init?: { body?: string },
	) => Promise<DarajaFetchResponse>) =>
	async (path, init) => {
		const body: unknown = JSON.parse(init?.body ?? "{}");
		switch (path) {
			case "/mpesa/stkpush/v1/processrequest":
				return stkPush(deps, stkPushSchema.parse(body));
			case "/mpesa/stkpushquery/v1/query":
				return stkQuery(deps, stkQuerySchema.parse(body));
			case "/mpesa/reversal/v1/request":
				return reversal(deps, resultUrlSchema.parse(body));
			case "/mpesa/b2c/v3/paymentrequest":
				return b2cPayment(deps, b2cPaymentSchema.parse(body));
			case "/mpesa/accountbalance/v1/query":
				return accountBalance(deps, resultUrlSchema.parse(body));
			case "/mpesa/transactionstatus/v1/query":
				return transactionStatus(deps, transactionStatusSchema.parse(body));
			default:
				return {
					data: null,
					error: { status: 404, statusText: `Not simulated: ${path}` },
				};
		}
	};

export const simulatePaybill = async (input: {
	deliver: SimulatorDeliver;
	baseURL: string | undefined;
	account: string;
	amount: number;
	phone: string;
}): Promise<{ trans_id: string; accepted: boolean; result_code: string }> => {
	const transId = receiptNumber();
	const body = buildC2BConfirmationFromPull({
		transaction_id: transId,
		trx_date: "",
		transaction_at: now().getTime(),
		msisdn: input.phone,
		transaction_type: "Pay Bill",
		bill_ref_number: input.account,
		amount: input.amount,
	});
	const urls = resolveC2BUrls(input.baseURL);
	const validation = c2bValidationResponseSchema.parse(
		JSON.parse(await postToSenly(input.deliver, urls.validation_url, body)),
	);
	const accepted = validation.ResultCode === "0";
	if (accepted) {
		await postToSenly(input.deliver, urls.confirmation_url, body);
	}
	return { trans_id: transId, accepted, result_code: validation.ResultCode };
};
