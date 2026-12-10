import { ApiError, SenlyError } from "@senly/errors";
import { TransactionStatus } from "@senly/shared";
import * as z from "zod";

import { isBreakerRefusal } from "@/core/circuit-breaker";
import {
	type ClassifiedSendFailure,
	type ParsedSplitPayoutCallback,
	type ParsedSplitPayoutTimeout,
	registerSplitPayoutTransport,
	SPLIT_MOBILE_MONEY_RESULT_PATH,
	SPLIT_MOBILE_MONEY_TIMEOUT_PATH,
	type SplitPayoutTransport,
} from "@/core/plugins/splits/transport";
import type { SenlyPluginContext } from "@/core/plugins/types";
import { providerEnvironment } from "@/core/providers/load";

import {
	getCallbackTokenSecret,
	signCallbackToken as signDarajaCallbackToken,
	verifyCallbackToken as verifyDarajaCallbackToken,
} from "./callback-token";
import { createDarajaClient } from "./client";
import { DARAJA_CALL_TIMEOUT_MS } from "./constant";
import { parseB2CResult, parseTransactionStatusResultBody } from "./contracts";
import {
	classifyProviderInitiationFailure,
	DARAJA_TOKEN_FETCH_FAILURE_CODE,
	isFinalProviderRefusal,
	isRequestNotSent,
} from "./initiation-outcome";
import { issueB2CPayment } from "./issued-requests";
import {
	findPayoutBalanceShortfall,
	recordB2CAccountFunds,
} from "./last-account-balance";
import { mapDarajaTransactionStatus } from "./process";
import { darajaOptions } from "./settings";
import type { DarajaClient } from "./types";
import { isAllowedDarajaCallbackIp, resolvePublicBaseUrl } from "./utils";

export const SPLIT_B2C_RESULT_PATH = SPLIT_MOBILE_MONEY_RESULT_PATH;
export const SPLIT_B2C_TIMEOUT_PATH = SPLIT_MOBILE_MONEY_TIMEOUT_PATH;

const DEFAULT_TIMEOUT_CODE = "B2C_QUEUE_TIMEOUT";
const DEFAULT_TIMEOUT_DESC = "Daraja B2C queue timeout";
const B2C_ORIGINATOR_ALREADY_USED = "500.002.1001";
const SPLIT_STATUS_QUERY_TTL_MS = 24 * 60 * 60_000;

const splitStatusQueryKey = (queryOriginatorConversationId: string): string =>
	`plugin:splits:daraja:status_query:${queryOriginatorConversationId}`;

const NON_RETRYABLE_B2C_RESULT_CODES = new Set([
	"2",
	"3",
	"11",
	"21",
	"2001",
	"2006",
	"2028",
	"2040",
	"8006",
	"SFC_IC0003",
]);

const NON_RETRYABLE_B2C_ERROR_CODES = new Set([
	"payout_amount_rejected",
	"payout_recipient_rejected",
	"payout_initiator_rejected",
	"payout_credential_locked",
	"payout_not_accepted",
	"duplicate_transaction",
]);

const providerCodeSchema = z.string().min(1);

const timeoutBodySchema = z.object({
	OriginatorConversationID: z.string().trim().min(1).optional(),
	ConversationID: z.string().trim().min(1).optional(),
	ResultCode: z.union([z.string(), z.number()]).optional(),
	ResultDesc: z.string().trim().min(1).optional(),
	Result: z
		.object({
			OriginatorConversationID: z.string().trim().min(1).optional(),
			ConversationID: z.string().trim().min(1).optional(),
			ResultCode: z.union([z.string(), z.number()]).optional(),
			ResultDesc: z.string().trim().min(1).optional(),
		})
		.optional(),
});

export interface DarajaSplitPayoutTransportDeps {
	createClient?: (config?: {
		baseURL?: string;
		getBaseURL?: () => string | undefined;
		getTunnelURL?: () => string | undefined;
	}) => Pick<DarajaClient, "b2cPayment" | "transactionStatusQuery">;
}

const classifyDarajaSendFailure = (cause: unknown): ClassifiedSendFailure => {
	const providerCode =
		cause instanceof ApiError
			? providerCodeSchema.safeParse(cause.context?.provider_code).data
			: undefined;
	const failureCode =
		cause instanceof ApiError
			? (providerCode ?? cause.errorCode)
			: cause instanceof Error
				? cause.name || "DARAJA_SEND_ERROR"
				: "DARAJA_SEND_ERROR";

	if (providerCode === B2C_ORIGINATOR_ALREADY_USED) {
		return { outcome: "unknown", failureCode, retryable: false };
	}

	if (isBreakerRefusal(cause)) {
		return { outcome: "rejected", failureCode, retryable: true };
	}

	if (
		cause instanceof z.ZodError ||
		cause instanceof SenlyError ||
		(cause instanceof Error &&
			isRequestNotSent(cause) &&
			!(
				cause instanceof ApiError &&
				cause.errorCode === DARAJA_TOKEN_FETCH_FAILURE_CODE
			))
	) {
		return { outcome: "rejected", failureCode, retryable: false };
	}

	const outcome = classifyProviderInitiationFailure(cause);
	if (outcome.kind === "ambiguous_transport_failure") {
		return { outcome: "unknown", failureCode, retryable: false };
	}

	if (isFinalProviderRefusal(cause)) {
		return { outcome: "rejected", failureCode, retryable: false };
	}

	if (
		cause instanceof ApiError &&
		((providerCode !== undefined &&
			NON_RETRYABLE_B2C_RESULT_CODES.has(providerCode)) ||
			NON_RETRYABLE_B2C_ERROR_CODES.has(cause.errorCode))
	) {
		return { outcome: "rejected", failureCode, retryable: false };
	}

	return {
		outcome: "rejected",
		failureCode,
		retryable: true,
	};
};

export const createDarajaSplitPayoutTransport = (
	ctx: SenlyPluginContext,
	deps?: DarajaSplitPayoutTransportDeps,
): SplitPayoutTransport => {
	const clientFactory = deps?.createClient ?? createDarajaClient;

	return {
		callTimeoutMs: DARAJA_CALL_TIMEOUT_MS,
		resultCallbackPath: SPLIT_B2C_RESULT_PATH,
		timeoutCallbackPath: SPLIT_B2C_TIMEOUT_PATH,

		resolveCallbackBaseUrl: () => {
			const resolved = resolvePublicBaseUrl(
				ctx.baseURL || undefined,
				ctx.tunnelURL || undefined,
			);
			if (resolved && resolved.trim().length > 0) {
				return resolved;
			}
			return providerEnvironment().SENLY_URL;
		},

		findBalanceShortfall: async ({ amount }) => {
			const redis = ctx.options?.redis;
			if (!redis) return null;
			const shortfall = await findPayoutBalanceShortfall(redis, { amount });
			if (!shortfall) return null;
			return {
				account: shortfall.account,
				available: shortfall.available,
				recordedAt: shortfall.recorded_at,
			};
		},

		sendPayout: async (input) => {
			const client = clientFactory({
				baseURL: ctx.baseURL,
				getBaseURL: () => ctx.baseURL,
				getTunnelURL: () => ctx.tunnelURL,
			});
			const request = {
				originator_conversation_id: input.originatorConversationId,
				phone_number: input.phoneNumber,
				amount: input.amount,
				command_id: "BusinessPayment" as const,
				remarks: input.remarks,
				result_url: input.resultUrl,
				timeout_url: input.timeoutUrl,
			};
			const callOptions = {
				signal: input.signal ?? AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
			};
			const redis = ctx.options?.redis;
			const ack = redis
				? await issueB2CPayment(client, redis, request, callOptions)
				: await client.b2cPayment(request, callOptions);
			return {
				originatorConversationId: ack.OriginatorConversationID,
				conversationId: ack.ConversationID,
			};
		},

		queryPayoutStatus: async (input) => {
			const client = clientFactory({
				baseURL: ctx.baseURL,
				getBaseURL: () => ctx.baseURL,
				getTunnelURL: () => ctx.tunnelURL,
			});
			const ack = await client.transactionStatusQuery(
				{
					original_conversation_id: input.originatorConversationId,
					result_url: input.resultUrl,
					timeout_url: input.timeoutUrl,
				},
				{
					signal: input.signal ?? AbortSignal.timeout(DARAJA_CALL_TIMEOUT_MS),
				},
			);
			const redis = ctx.options?.redis;
			if (redis && ack?.OriginatorConversationID) {
				await redis.set<string>(
					splitStatusQueryKey(ack.OriginatorConversationID),
					input.originatorConversationId,
					SPLIT_STATUS_QUERY_TTL_MS,
				);
			}
		},

		resolveStatusQueryOriginatorId: async (queryOriginatorConversationId) => {
			const redis = ctx.options?.redis;
			if (!redis || !queryOriginatorConversationId) return null;
			return (
				(await redis.get<string>(
					splitStatusQueryKey(queryOriginatorConversationId),
				)) ?? null
			);
		},

		classifySendFailure: classifyDarajaSendFailure,

		parseResultCallback: (body): ParsedSplitPayoutCallback => {
			const status = parseTransactionStatusResultBody(body);
			const parsed = parseB2CResult(body);
			const providerCode = String(parsed.result_code);

			if (status.transaction_status !== undefined) {
				const mapped = mapDarajaTransactionStatus(status.transaction_status);
				const normalizedStatus = status.transaction_status.toLowerCase();
				if (status.result_type !== 0 || status.result_code !== 0) {
					return {
						originatorConversationId: status.originator_conversation_id,
						conversationId: status.conversation_id,
						success: false,
						providerCode: status.transaction_status,
						providerMessage: status.result_desc,
						transactionId: status.receipt_no ?? status.transaction_id ?? null,
						interim: true,
						retryable: false,
						isStatusQueryResult: true,
					};
				}
				if (mapped === TransactionStatus.COMPLETED) {
					return {
						originatorConversationId: status.originator_conversation_id,
						conversationId: status.conversation_id,
						success: true,
						providerCode: "0",
						providerMessage: status.result_desc,
						transactionId: status.receipt_no ?? status.transaction_id ?? null,
						completedAt: parsed.completed_at,
						interim: false,
						retryable: false,
						isStatusQueryResult: true,
					};
				}
				if (
					mapped === TransactionStatus.FAILED ||
					mapped === TransactionStatus.REVERSED ||
					normalizedStatus === "failed"
				) {
					const retryableFailure =
						mapped !== TransactionStatus.REVERSED &&
						!NON_RETRYABLE_B2C_RESULT_CODES.has(status.transaction_status);
					return {
						originatorConversationId: status.originator_conversation_id,
						conversationId: status.conversation_id,
						success: false,
						providerCode: status.transaction_status,
						providerMessage: status.result_desc,
						transactionId: status.receipt_no ?? status.transaction_id ?? null,
						interim: false,
						retryable: retryableFailure,
						isStatusQueryResult: true,
					};
				}
				return {
					originatorConversationId: status.originator_conversation_id,
					conversationId: status.conversation_id,
					success: false,
					providerCode: status.transaction_status,
					providerMessage: status.result_desc,
					transactionId: status.receipt_no ?? status.transaction_id ?? null,
					interim: true,
					retryable: false,
					isStatusQueryResult: true,
				};
			}

			return {
				originatorConversationId: parsed.originator_conversation_id,
				conversationId: parsed.conversation_id,
				success: parsed.success,
				providerCode,
				providerMessage: parsed.result_desc,
				transactionId:
					parsed.transaction_receipt ?? parsed.transaction_id ?? null,
				completedAt: parsed.completed_at,
				utilityAccountFunds: parsed.utility_account_funds,
				workingAccountFunds: parsed.working_account_funds,
				chargesPaidAccountFunds: parsed.charges_paid_account_funds,
				interim: parsed.result_type !== 0,
				retryable:
					!parsed.success && !NON_RETRYABLE_B2C_RESULT_CODES.has(providerCode),
			};
		},

		parseTimeoutCallback: (body): ParsedSplitPayoutTimeout => {
			const parsed = timeoutBodySchema.safeParse(body);
			const data = parsed.success ? parsed.data : undefined;
			const rawCode = data?.ResultCode ?? data?.Result?.ResultCode;
			const providerCode =
				rawCode !== undefined && String(rawCode).trim().length > 0
					? String(rawCode).trim()
					: DEFAULT_TIMEOUT_CODE;
			return {
				originatorConversationId:
					data?.OriginatorConversationID ??
					data?.Result?.OriginatorConversationID ??
					null,
				conversationId:
					data?.ConversationID ?? data?.Result?.ConversationID ?? null,
				providerCode,
				providerMessage:
					data?.ResultDesc ?? data?.Result?.ResultDesc ?? DEFAULT_TIMEOUT_DESC,
			};
		},

		recordAccountFunds: async (funds) => {
			const redis = ctx.options?.redis;
			if (!redis) return;
			await recordB2CAccountFunds(redis, {
				completed_at: funds.completedAt,
				utility_account_funds: funds.utilityAccountFunds,
				working_account_funds: funds.workingAccountFunds,
				charges_paid_account_funds: funds.chargesPaidAccountFunds,
			});
		},

		signCallbackToken: (splitPayoutId, at) => {
			const secret = getCallbackTokenSecret();
			if (!secret) return null;
			return signDarajaCallbackToken(splitPayoutId, secret, at);
		},

		verifyCallbackToken: (token, at) => {
			const secret = getCallbackTokenSecret();
			if (!secret) return null;
			return verifyDarajaCallbackToken(token, secret, at);
		},

		hasCallbackTokenSecret: () => getCallbackTokenSecret().length > 0,

		isAllowedCallbackIp: (sourceIp) => {
			if (!sourceIp) return false;
			return isAllowedDarajaCallbackIp(
				sourceIp,
				darajaOptions().callbackSourceIps,
			);
		},
	};
};

registerSplitPayoutTransport("mobile_money", (ctx) =>
	createDarajaSplitPayoutTransport(ctx),
);
