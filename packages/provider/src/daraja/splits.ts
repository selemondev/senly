import { ApiError } from "@senly/errors";
import { money } from "@senly/shared";
import * as z from "zod";

import type { ParsedSplitPayoutCallback, SplitPayoutFactory } from "../splits";
import { DARAJA_CALL_TIMEOUT_MS, type createDarajaClient } from "./client";
import {
	parseB2CResult,
	parseTransactionStatusResultBody,
	transactionStatusResultSchema,
} from "./contracts";
import { darajaErrors } from "./errors";
import { createEvidence } from "./evidence";
import {
	CALLBACK_TOKEN_TTL_SECONDS,
	DARAJA_MAX_TRANSACTION_MINOR_UNITS,
	formatDarajaTimestamp,
	parseDarajaDateTime,
	isAllowedDarajaCallbackIp,
	isWholeShillingAmount,
	signCallbackToken,
	tryNormalizePhoneNumber,
	verifyCallbackToken,
} from "./protocol";

const resultIds = z.object({
	OriginatorConversationID: z.string().trim().min(1).optional(),
	ConversationID: z.string().trim().min(1).optional(),
});
const timeout = resultIds.extend({ Result: resultIds.optional() });
const balance = z.object({
	available: z.int(),
	recordedAt: z.int(),
	currency: z.literal("KES"),
});
const retryableCodes = new Set<string>([
	darajaErrors.payoutLimitExceeded().code,
	darajaErrors.payoutInsufficientBalance().code,
]);

function parseResultCallback(body: unknown): ParsedSplitPayoutCallback {
	const parsed = transactionStatusResultSchema.parse(body);
	const entries = parsed.Result.ResultParameters?.ResultParameter;
	const duplicate =
		Array.isArray(entries) &&
		entries.length !== new Set(entries.map((p) => p.Key)).size;
	const status = parseTransactionStatusResultBody(parsed);
	const result = parseB2CResult(parsed);
	const query = status.transaction_status?.toLowerCase();
	const viaQuery = query !== undefined;
	const code = String(result.result_code);
	const success = code === "0" && (!viaQuery || query === "completed");
	const reason = darajaErrors.codes.payout.get(code);
	const failed = viaQuery
		? code === "0" &&
			(query === "declined" || query === "cancelled" || query === "expired")
		: !!reason && reason !== darajaErrors.duplicateTransaction().code;
	const transactionId = viaQuery
		? status.receipt_no
		: result.transaction_receipt;
	const amount = result.amount ?? status.amount;
	const { CreditPartyName, FinalisedTime, TransactionCompletedDateTime } =
		status.result_parameters;
	const shown = (
		viaQuery ? CreditPartyName : result.receiver_party_public_name
	)?.split(/\s+-\s+/, 1)[0];
	const compact = viaQuery
		? FinalisedTime
		: TransactionCompletedDateTime?.replace(
				/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/,
				"$3$2$1$4$5$6",
			);
	const completedAt =
		viaQuery && FinalisedTime
			? (parseDarajaDateTime(FinalisedTime) ?? undefined)
			: result.completed_at;
	const recipient = shown && tryNormalizePhoneNumber(shown);
	const currency = status.result_parameters.Currency;
	const invalid =
		duplicate ||
		status.result_type !== 0 ||
		(compact !== undefined &&
			(completedAt === undefined ||
				formatDarajaTimestamp(completedAt) !== compact)) ||
		(currency !== undefined && currency !== "KES") ||
		(result.amount !== undefined &&
			status.amount !== undefined &&
			result.amount !== status.amount) ||
		(!viaQuery &&
			result.transaction_id &&
			result.transaction_id !== transactionId) ||
		(viaQuery &&
			result.result_parameters.TransactionReceipt &&
			result.result_parameters.TransactionReceipt !== transactionId);
	const callback = {
		originatorConversationId: result.originator_conversation_id,
		conversationId: result.conversation_id,
		isStatusQueryResult: viaQuery,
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
		!invalid &&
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
		!!invalid ||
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
			(viaQuery
				? query !== "declined"
				: !!reason && retryableCodes.has(reason)),
	};
}

export function createSplitPayout(input: {
	client: Pick<
		ReturnType<typeof createDarajaClient>,
		"b2cPayment" | "transactionStatusQuery"
	>;
	secret: string;
	scope: string;
	sourceIps: readonly string[];
	unsent: WeakSet<object>;
}): SplitPayoutFactory {
	const { client, sourceIps, unsent } = input;
	const proof = createEvidence(
		input.secret,
		input.scope,
		sourceIps,
		"daraja-payout-v1",
		z.never(),
	);
	const key = (type: string) => proof.digest("split-token", type);
	const balanceKey = proof.digest("split-balance", "KES");
	const queryKey = (id: string, conversation: string) =>
		proof.digest("split-query", JSON.stringify([id, conversation]));
	return ({ cache, resultCallbackPath, timeoutCallbackPath }) => ({
		resultCallbackPath,
		timeoutCallbackPath,
		callTimeoutMs: DARAJA_CALL_TIMEOUT_MS,
		signCallbackToken: (id, at, type = "result") =>
			signCallbackToken(id, key(type), at),
		verifyCallbackToken: (token, at, type = "result") =>
			verifyCallbackToken(token, key(type), at),
		hasCallbackTokenSecret: () => true,
		isAllowedCallbackIp: (ip) =>
			!!ip && isAllowedDarajaCallbackIp(ip, sourceIps),
		async sendPayout(request) {
			const { amount, currency, originatorConversationId } = request;
			if (
				currency !== "KES" ||
				amount <= 0 ||
				amount > DARAJA_MAX_TRANSACTION_MINOR_UNITS ||
				!isWholeShillingAmount(amount)
			)
				throw new ApiError(
					"Invalid payout amount.",
					"payout_amount_rejected",
					400,
				);
			const ack = await client.b2cPayment(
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
					signal: request.signal ?? AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
				},
			);
			if (ack.OriginatorConversationID !== originatorConversationId)
				throw new Error("Mismatched payout acknowledgement.");
			return { originatorConversationId, conversationId: ack.ConversationID };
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
			if (cause instanceof Object && unsent.has(cause))
				return {
					outcome: "rejected",
					failureCode,
					retryable: !(
						cause instanceof z.ZodError || cause instanceof ApiError
					),
				};
			const reason = darajaErrors.codes.payout.get(failureCode);
			if (
				reason === darajaErrors.duplicateTransaction().code ||
				error?.errorCode === darajaErrors.duplicateTransaction().code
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
			const ack = await client.transactionStatusQuery(
				{
					original_conversation_id: request.originatorConversationId,
					result_url: request.resultUrl,
					timeout_url: request.timeoutUrl,
				},
				{
					app: "b2c",
					signal: request.signal ?? AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
				},
			);
			if (ack.ResponseCode !== "0")
				throw new Error("Status query was refused.");
			await cache.set(
				queryKey(ack.OriginatorConversationID, ack.ConversationID),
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
			const parsed = timeout.parse(body);
			const ids = parsed.Result ?? parsed;
			return {
				originatorConversationId: ids.OriginatorConversationID ?? null,
				conversationId: ids.ConversationID ?? null,
				providerCode: "B2C_QUEUE_TIMEOUT",
				providerMessage: "Daraja B2C queue timeout",
			};
		},
		async recordAccountFunds({ recordedAt, available }) {
			if (!cache || available.currency !== "KES") return;
			const entry = balance.parse({
				available: available.amount,
				currency: available.currency,
				recordedAt,
			});
			const ttl = 15 * 60_000 - (Date.now() - recordedAt);
			if (ttl > 0 && ttl <= 15 * 60_000)
				await cache.set(balanceKey, JSON.stringify(entry), ttl);
		},
		async findBalanceShortfall({ amount, currency }) {
			if (currency !== "KES") return null;
			const raw = await cache?.get(balanceKey);
			if (!raw) return null;
			const entry = balance.parse(JSON.parse(raw));
			return entry.currency === currency && entry.available < amount
				? {
						available: money(entry.available, entry.currency),
						recordedAt: entry.recordedAt,
					}
				: null;
		},
	});
}
