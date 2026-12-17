import * as z from "zod";

import type { RedisClient } from "@/core/types/redis";

import { DARAJA_APPS } from "./apps";
import type { DarajaCallOptions } from "./client";
import type {
	AccountBalanceRequest,
	AccountBalanceResponse,
	B2CPaymentRequest,
	B2CPaymentResponse,
	DarajaClient,
} from "./types";

const ISSUED_REQUEST_TTL_MS = 90 * 24 * 60 * 60_000;

const issuedRequestSchema = z.object({
	kind: z.enum(["b2c", "account_balance"]),
	conversation_id: z.string().min(1).optional(),
	app: z.enum(DARAJA_APPS).optional(),
});

export type IssuedRequest = z.infer<typeof issuedRequestSchema>;

export const issuedRequestKey = (originatorConversationId: string) =>
	`provider:daraja:issued_request:${originatorConversationId}`;

export const findIssuedRequest = async (
	redis: Pick<RedisClient, "get">,
	originatorConversationId: string,
): Promise<IssuedRequest | null> => {
	const stored = await redis.get<unknown>(
		issuedRequestKey(originatorConversationId),
	);
	const parsed = issuedRequestSchema.safeParse(stored);
	return parsed.success ? parsed.data : null;
};

export const issueB2CPayment = async (
	client: Pick<DarajaClient, "b2cPayment">,
	redis: Pick<RedisClient, "set">,
	request: B2CPaymentRequest,
	call: DarajaCallOptions,
): Promise<B2CPaymentResponse> => {
	await redis.set<IssuedRequest>(
		issuedRequestKey(request.originator_conversation_id),
		{ kind: "b2c" },
		ISSUED_REQUEST_TTL_MS,
	);
	const ack = await client.b2cPayment(request, call);
	await redis.set<IssuedRequest>(
		issuedRequestKey(request.originator_conversation_id),
		{ kind: "b2c", conversation_id: ack.ConversationID },
		ISSUED_REQUEST_TTL_MS,
	);
	return ack;
};

export const issueAccountBalanceQuery = async (
	client: Pick<DarajaClient, "accountBalance">,
	redis: Pick<RedisClient, "set">,
	request: AccountBalanceRequest,
	call: DarajaCallOptions,
): Promise<AccountBalanceResponse> => {
	const ack = await client.accountBalance(request, call);
	await redis.set<IssuedRequest>(
		issuedRequestKey(ack.OriginatorConversationID),
		{
			kind: "account_balance",
			conversation_id: ack.ConversationID,
			app: request.app ?? "primary",
		},
		ISSUED_REQUEST_TTL_MS,
	);
	return ack;
};
