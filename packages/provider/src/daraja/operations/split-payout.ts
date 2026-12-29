import { ApiError } from "@senly/errors";
import { money } from "@senly/shared";
import * as z from "zod";

import type {
	ParsedSplitPayoutCallback,
	SplitPayoutFactory,
} from "../../payments/splits";
import { createEvidence } from "../callbacks/evidence";
import {
	parseB2CResult,
	parseTransactionStatusResultBody,
	transactionStatusResultSchema,
} from "../contracts";
import { paymentErrors } from "../errors/payment-codes";
import type { OperationContext } from "../http/connection";
import { CALL_TIMEOUT_MS } from "../http/endpoint";
import {
	CALLBACK_TOKEN_TTL_SECONDS,
	signCallbackToken,
	verifyCallbackToken,
} from "../protocol/callback-token";
import { isAllowedCallbackIp } from "../protocol/callbacks";
import {
	MAX_TRANSACTION_MINOR_UNITS,
	isWholeShillingAmount,
} from "../protocol/money";
import { tryNormalizePhoneNumber } from "../protocol/phone";
import { formatTimestamp, parseDateTime } from "../protocol/time";

const conversationIdsSchema = z.object({
	OriginatorConversationID: z.string().trim().min(1).optional(),
	ConversationID: z.string().trim().min(1).optional(),
});
const timeoutSchema = conversationIdsSchema.extend({
	Result: conversationIdsSchema.optional(),
});
const balanceSchema = z.object({
	available: z.int(),
	recordedAt: z.int(),
	currency: z.literal("KES"),
});
const retryableCodes = new Set<string>([
	paymentErrors.payoutLimitExceeded().code,
	paymentErrors.payoutInsufficientBalance().code,
]);

function parseResultCallback(body: unknown): ParsedSplitPayoutCallback {
	const parsed = transactionStatusResultSchema.parse(body);
	const resultParameters = parsed.Result.ResultParameters?.ResultParameter;
	const hasDuplicateParameters =
		Array.isArray(resultParameters) &&
		resultParameters.length !==
			new Set(resultParameters.map((parameter) => parameter.Key)).size;
	const status = parseTransactionStatusResultBody(parsed);
	const result = parseB2CResult(parsed);
	const transactionStatus = status.transaction_status?.toLowerCase();
	const isStatusQuery = transactionStatus !== undefined;
	const code = String(result.result_code);
	const success =
		code === "0" && (!isStatusQuery || transactionStatus === "completed");
	const reason = paymentErrors.codes.payout.get(code);
	const failed = isStatusQuery
		? code === "0" &&
			(transactionStatus === "declined" ||
				transactionStatus === "cancelled" ||
				transactionStatus === "expired")
		: !!reason && reason !== paymentErrors.duplicateTransaction().code;
	const transactionId = isStatusQuery
		? status.receipt_no
		: result.transaction_receipt;
	const amount = result.amount ?? status.amount;
	const { CreditPartyName, FinalisedTime, TransactionCompletedDateTime } =
		status.result_parameters;
	const recipientPhone = (
		isStatusQuery ? CreditPartyName : result.receiver_party_public_name
	)?.split(/\s+-\s+/, 1)[0];
	const completionTimestamp = isStatusQuery
		? FinalisedTime
		: TransactionCompletedDateTime?.replace(
				/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/,
				"$3$2$1$4$5$6",
			);
	const completedAt =
		isStatusQuery && FinalisedTime
			? (parseDateTime(FinalisedTime) ?? undefined)
			: result.completed_at;
	const recipient = recipientPhone && tryNormalizePhoneNumber(recipientPhone);
	const currency = status.result_parameters.Currency;
	const hasInvalidResult =
		hasDuplicateParameters ||
		status.result_type !== 0 ||
		(completionTimestamp !== undefined &&
			(completedAt === undefined ||
				formatTimestamp(completedAt) !== completionTimestamp)) ||
		(currency !== undefined && currency !== "KES") ||
		(result.amount !== undefined &&
			status.amount !== undefined &&
			result.amount !== status.amount) ||
		(!isStatusQuery &&
			result.transaction_id &&
			result.transaction_id !== transactionId) ||
		(isStatusQuery &&
			result.result_parameters.TransactionReceipt &&
			result.result_parameters.TransactionReceipt !== transactionId);
	const callback = {
		originatorConversationId: result.originator_conversation_id,
		conversationId: result.conversation_id,
		isStatusQueryResult: isStatusQuery,
		providerCode: success ? "0" : (status.transaction_status ?? code),
		providerMessage: result.result_desc,
		fundingBalance:
			result.utility_account_funds !== undefined && completedAt !== undefined
				? {
						available: money(result.utility_account_funds, "KES"),
						recordedAt: completedAt,
					}
				: undefined,
	};
	if (
		!hasInvalidResult &&
		success &&
		amount &&
		recipient &&
		transactionId &&
		completedAt !== undefined
	) {
		return {
			...callback,
			success: true,
			transactionId,
			completedAt,
			payment: { amount, recipient: "+" + recipient, currency: "KES" },
			retryable: false,
		};
	}
	const interim =
		!!hasInvalidResult ||
		success ||
		!failed ||
		amount !== undefined ||
		completedAt !== undefined;
	return {
		...callback,
		success: false,
		transactionId: transactionId ?? null,
		interim,
		retryable:
			!interim &&
			(isStatusQuery
				? transactionStatus !== "declined"
				: !!reason && retryableCodes.has(reason)),
	};
}

export function createSplitPayout(
	input: OperationContext<"b2cPayment" | "transactionStatusQuery">,
): SplitPayoutFactory {
	const { client, sourceIps, sendFailure } = input;
	const callbackEvidence = createEvidence(input, "daraja-payout-v1", z.never());
	const callbackTokenKey = (type: string) =>
		callbackEvidence.digest("split-token", type);
	const balanceKey = callbackEvidence.digest("split-balance", "KES");
	const queryKey = (id: string, conversation: string) =>
		callbackEvidence.digest("split-query", JSON.stringify([id, conversation]));
	return ({ cache, resultCallbackPath, timeoutCallbackPath }) => ({
		resultCallbackPath,
		timeoutCallbackPath,
		callTimeoutMs: CALL_TIMEOUT_MS,
		signCallbackToken: (id, timestamp, type = "result") =>
			signCallbackToken(id, callbackTokenKey(type), timestamp),
		verifyCallbackToken: (token, timestamp, type = "result") =>
			verifyCallbackToken(token, callbackTokenKey(type), timestamp),
		hasCallbackTokenSecret: () => true,
		isAllowedCallbackIp: (ip) => !!ip && isAllowedCallbackIp(ip, sourceIps),
		async sendPayout(request) {
			const { amount, currency, originatorConversationId } = request;
			if (
				currency !== "KES" ||
				amount <= 0 ||
				amount > MAX_TRANSACTION_MINOR_UNITS ||
				!isWholeShillingAmount(amount)
			)
				throw new ApiError(
					"Invalid payout amount.",
					"payout_amount_rejected",
					400,
				);
			const acknowledgement = await client.b2cPayment(
				{
					originator_conversation_id: originatorConversationId,
					phone_number: request.phoneNumber,
					amount,
					command_id: "BusinessPayment",
					remarks: request.remarks,
					result_url: request.resultUrl,
					timeout_url: request.timeoutUrl,
				},
				{
					signal: request.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
				},
			);
			if (acknowledgement.OriginatorConversationID !== originatorConversationId)
				throw new Error("Mismatched payout acknowledgement.");
			return {
				originatorConversationId,
				conversationId: acknowledgement.ConversationID,
			};
		},
		classifySendFailure(cause) {
			const error = cause instanceof ApiError ? cause : undefined;
			const code = z
				.string()
				.min(1)
				.safeParse(error?.context?.provider_code).data;
			const failureCode =
				code ??
				error?.errorCode ??
				(cause instanceof Error ? cause.name : "DARAJA_SEND_ERROR");
			if (sendFailure(cause).type === "not_sent")
				return {
					outcome: "rejected",
					failureCode,
					retryable: !(
						cause instanceof z.ZodError || cause instanceof ApiError
					),
				};
			const reason = paymentErrors.codes.payout.get(failureCode);
			if (
				reason === paymentErrors.duplicateTransaction().code ||
				error?.errorCode === paymentErrors.duplicateTransaction().code
			)
				return { outcome: "unknown", failureCode, retryable: false };
			if (reason)
				return {
					outcome: "rejected",
					failureCode,
					retryable: retryableCodes.has(reason),
				};
			if (error && (error.statusCode === 429 || error.statusCode === 400))
				return {
					outcome: "rejected",
					failureCode,
					retryable: error.statusCode === 429,
				};
			return { outcome: "unknown", failureCode, retryable: false };
		},
		async queryPayoutStatus(request) {
			if (!cache)
				throw new Error(
					"Payout status verification requires a correlation store.",
				);
			const acknowledgement = await client.transactionStatusQuery(
				{
					original_conversation_id: request.originatorConversationId,
					result_url: request.resultUrl,
					timeout_url: request.timeoutUrl,
				},
				{
					app: "b2c",
					signal: request.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
				},
			);
			if (acknowledgement.ResponseCode !== "0")
				throw new Error("Status query was refused.");
			await cache.set(
				queryKey(
					acknowledgement.OriginatorConversationID,
					acknowledgement.ConversationID,
				),
				request.originatorConversationId,
				CALLBACK_TOKEN_TTL_SECONDS * 1000,
			);
		},
		async resolveStatusQueryOriginatorId(id, conversation) {
			return cache && conversation
				? cache.get(queryKey(id, conversation))
				: null;
		},
		parseResultCallback,
		parseTimeoutCallback(body) {
			const parsed = timeoutSchema.parse(body);
			const conversationIds = parsed.Result ?? parsed;
			return {
				originatorConversationId:
					conversationIds.OriginatorConversationID ?? null,
				conversationId: conversationIds.ConversationID ?? null,
				providerCode: "B2C_QUEUE_TIMEOUT",
				providerMessage: "Daraja B2C queue timeout",
			};
		},
		async recordAccountFunds({ recordedAt, available }) {
			if (!cache || available.currency !== "KES") return;
			const entry = balanceSchema.parse({
				available: available.amount,
				currency: available.currency,
				recordedAt,
			});
			const remainingLifetimeMs = 15 * 60_000 - (Date.now() - recordedAt);
			if (remainingLifetimeMs > 0 && remainingLifetimeMs <= 15 * 60_000)
				await cache.set(balanceKey, JSON.stringify(entry), remainingLifetimeMs);
		},
		async findBalanceShortfall({ amount, currency }) {
			if (currency !== "KES") return null;
			const cachedBalance = await cache?.get(balanceKey);
			if (!cachedBalance) return null;
			const entry = balanceSchema.parse(JSON.parse(cachedBalance));
			return entry.currency === currency && entry.available < amount
				? {
						available: money(entry.available, entry.currency),
						recordedAt: entry.recordedAt,
					}
				: null;
		},
	});
}
