import { ApiError } from "@senly/errors";
import { money } from "@senly/shared";
import * as z from "zod";

import { defineProviderLog } from "../../index";
import type {
	ParsedSplitPayoutCallback,
	SplitPayoutFactory,
} from "../../payments/splits";
import { createEvidence } from "../callbacks/evidence";
import { payoutResult } from "../callbacks/payout";
import { transactionStatusResultSchema } from "../contracts";
import { paymentErrors } from "../errors/payment-codes";
import type { Connection } from "../http/connection";
import { CALL_TIMEOUT_MS } from "../http/endpoint";
import {
	CALLBACK_TOKEN_TTL_SECONDS,
	signCallbackToken,
	verifyCallbackToken,
} from "../protocol/callback-token";
import { isAllowedCallbackIp } from "../protocol/callbacks";
import { validTransaction } from "../protocol/money";
import { lookup } from "./dispatch";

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
	const record = payoutResult(transactionStatusResultSchema.parse(body));
	const {
		payment,
		isQuery,
		transactionStatus,
		amount,
		recipient,
		transactionId,
		completedAt,
		decision,
		code,
	} = record;
	const verified = record.valid && decision.status === "verify";
	const success = verified && decision.outcome === "succeeded";
	const callback = {
		originatorConversationId: payment.originator_conversation_id,
		conversationId: payment.conversation_id,
		isStatusQueryResult: isQuery,
		providerCode: success ? "0" : (transactionStatus ?? code),
		providerMessage: payment.result_desc,
	};
	if (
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
			fundingBalance:
				payment.utility_account_funds === undefined
					? undefined
					: {
							available: money(payment.utility_account_funds, "KES"),
							recordedAt: completedAt,
						},
			retryable: false,
		};
	}
	const failed =
		verified &&
		decision.outcome === "failed" &&
		!record.conflictingReceipt &&
		amount === undefined &&
		completedAt === undefined;
	const reason = paymentErrors.codes.payout.get(code);
	return {
		...callback,
		success: false,
		transactionId: transactionId ?? null,
		interim: !failed,
		retryable:
			failed &&
			(isQuery
				? transactionStatus?.toLowerCase() !== "declined"
				: !!reason && retryableCodes.has(reason)),
	};
}

export function createSplitPayout(input: Connection): SplitPayoutFactory {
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
			if (!validTransaction({ amount, currency })) {
				const { message, code } = paymentErrors.payoutAmountRejected();
				throw new ApiError(message, code, 400);
			}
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
			const unknown = {
				outcome: "unknown",
				failureCode,
				retryable: false,
			} as const;
			if (!error) return unknown;
			const reason = paymentErrors.codes.payout.get(failureCode);
			if (
				reason === "duplicate_transaction" ||
				error.errorCode === "duplicate_transaction"
			)
				return unknown;
			if (reason && error.errorCode === reason)
				return {
					outcome: "rejected",
					failureCode,
					retryable: retryableCodes.has(reason),
				};
			if (
				error.statusCode === 400 &&
				[
					paymentErrors.payoutAmountRejected().code,
					"invalid_phone_number",
					"invalid_amount",
					"invalid_request_payload",
					"missing_parameter",
				].includes(error.errorCode)
			)
				return { outcome: "rejected", failureCode, retryable: false };
			if (error.statusCode === 429 && error.errorCode === "rate_limit_exceeded")
				return { outcome: "rejected", failureCode, retryable: true };
			return unknown;
		},
		async queryPayoutStatus(request) {
			if (!cache)
				throw new Error(
					"Payout status verification requires a correlation store.",
				);
			const log = defineProviderLog({
				action: "daraja.payout.status",
				provider: { provider: input.key },
				details: { mode: input.mode },
			});
			const signal = request.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS);
			const acknowledgement = await lookup(log, signal, () =>
				client.transactionStatusQuery(
					{
						original_conversation_id: request.originatorConversationId,
						result_url: request.resultUrl,
						timeout_url: request.timeoutUrl,
					},
					{ app: "b2c", signal },
				),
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
