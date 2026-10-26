import type { TestClockOutcomeName } from "@senly/errors";

import { now } from "@/core/context/clock";
import type { InternalAdapter } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RedisClient } from "@/core/types/redis";
import type { $fetch as defaultFetch } from "@/core/utils/fetch";

import { c2bValidationResponseSchema } from "../contracts";
import { buildC2BConfirmationFromPull } from "../process";
import { findIssuedTransactionStatusQuery } from "../status-query";
import { formatDarajaTimestamp } from "../time";
import type {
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

/** Safaricom calls back a few seconds after the push; the callback carries that clock time. */
const CALLBACK_DELAY_MS = 5_000;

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
	redis: Pick<RedisClient, "get">;
};

const stkPush = async (
	deps: SimulatorDeps,
	payload: {
		PhoneNumber: string;
		Amount: number;
		CallBackURL: string;
	},
): Promise<SimulatorResult<STKPushResponse>> => {
	const { testClockId, internalAdapter } = deps;
	const phone = String(payload.PhoneNumber);
	const queued = await internalAdapter.takeTestClockOutcome(
		testClockId,
		"payment",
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

	// A customer who never answers the prompt produces no callback; the status check settles it.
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
	payload: { CheckoutRequestID: string },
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
}): TransactionStatusResultBody => ({
	Result: {
		ResultType: 0,
		ResultCode: OUTCOME_RESULT_CODES[input.outcome],
		ResultDesc: OUTCOME_RESULT_DESCRIPTIONS[input.outcome],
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
	payload: { ResultURL: string },
): Promise<SimulatorResult<ReversalResponse>> => {
	const { testClockId, internalAdapter } = deps;
	const outcome =
		(await internalAdapter.takeTestClockOutcome(testClockId, "refund")) ??
		"success";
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

const transactionStatus = async (
	deps: SimulatorDeps,
	payload: {
		TransactionID: string;
		OriginalConversationID: string;
		ResultURL: string;
	},
): Promise<SimulatorResult<TransactionStatusQueryResponse>> => {
	const reference = payload.OriginalConversationID || payload.TransactionID;
	const outcome = await deps.internalAdapter.findSimulatedResult(
		deps.testClockId,
		reference,
	);
	const originatorConversationId = crypto.randomUUID();
	const conversationId = `AG_${crypto.randomUUID()}`;

	if (outcome && outcome !== "no_response") {
		await scheduleDelivery({
			testClockId: deps.testClockId,
			queues: deps.queues,
			deliver: deps.deliver,
			url: payload.ResultURL,
			body: resultBody({
				originatorConversationId,
				conversationId,
				outcome,
				transactionStatus: outcome === "success" ? "Completed" : "Failed",
			}),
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

/** Answers Daraja calls in better-fetch's `{ data, error }` shape, so the real client runs unchanged. */
export const createSimulatorFetch = (
	deps: SimulatorDeps,
): typeof defaultFetch => {
	const simulatorFetch = async (
		path: string,
		init?: { body?: string },
	): Promise<SimulatorResult<unknown>> => {
		// SAFETY: the Daraja client always sends a JSON string body built from its own payload.
		const payload = JSON.parse(init?.body ?? "{}") as never;
		switch (path) {
			case "/mpesa/stkpush/v1/processrequest":
				return stkPush(deps, payload);
			case "/mpesa/stkpushquery/v1/query":
				return stkQuery(deps, payload);
			case "/mpesa/reversal/v1/request":
				return reversal(deps, payload);
			case "/mpesa/transactionstatus/v1/query":
				return transactionStatus(deps, payload);
			default:
				return {
					data: null,
					error: { status: 404, statusText: `Not simulated: ${path}` },
				};
		}
	};
	// SAFETY: the client only reads `data` and `error.status`, which this shape provides.
	return simulatorFetch as unknown as typeof defaultFetch;
};

/** Sends a paybill payment as Safaricom does: validation, then confirmation only if validation accepts. */
export const simulatePaybill = async (input: {
	deliver: SimulatorDeliver;
	baseURL: string | undefined;
	account: string;
	/** Minor units. */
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
