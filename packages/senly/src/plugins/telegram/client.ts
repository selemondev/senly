import * as z from "zod";

import type {
	TelegramBotClient,
	TelegramBotUser,
	TelegramChatInfo,
	TelegramChatMemberInfo,
	TelegramInlineKeyboardMarkup,
} from "./types";

interface CreateInviteLinkPayload {
	chat_id: string;
	member_limit: number;
	expire_date: number;
	name?: string;
}

interface SendMessagePayload {
	chat_id: string;
	text: string;
	reply_markup?: TelegramInlineKeyboardMarkup;
}

type TelegramApiParams =
	| Record<string, string | number | boolean | undefined>
	| CreateInviteLinkPayload
	| SendMessagePayload;

const TELEGRAM_API_BASE = "https://api.telegram.org";

export class TelegramBotApiError extends Error {
	readonly status: number;
	readonly errorCode: number | null;
	readonly retryable: boolean;

	constructor(
		message: string,
		details: {
			status: number;
			errorCode: number | null;
			retryable: boolean;
		},
	) {
		super(message);
		this.name = "TelegramBotApiError";
		this.status = details.status;
		this.errorCode = details.errorCode;
		this.retryable = details.retryable;
	}
}

const telegramEnvelopeSchema = z.object({
	ok: z.boolean(),
	result: z.unknown().optional(),
	error_code: z.number().int().optional(),
	description: z.string().optional(),
});

const botUserSchema = z.object({
	id: z.number().int(),
	username: z.string().optional(),
	first_name: z.string().optional(),
});

const chatInfoSchema = z.object({
	id: z.number().int(),
	type: z.string(),
	title: z.string().optional(),
});

const chatMemberSchema = z.object({
	status: z.string(),
	can_invite_users: z.boolean().optional(),
	can_restrict_members: z.boolean().optional(),
});

const inviteLinkSchema = z.object({
	invite_link: z.string().min(1),
});

const sentMessageSchema = z.object({
	message_id: z.number().int(),
});

const isRetryableTelegramError = (
	status: number,
	errorCode: number | null,
): boolean =>
	status === 429 ||
	status >= 500 ||
	errorCode === 429 ||
	(errorCode !== null && errorCode >= 500);

export type TelegramFetch = (
	input: string | URL | Request,
	init?: RequestInit,
) => Promise<Response>;

export const createTelegramBotClient = (
	fetchImpl: TelegramFetch = fetch,
): TelegramBotClient => {
	const callApi = async <T>(
		botToken: string,
		method: string,
		body: TelegramApiParams,
		resultSchema: z.ZodType<T>,
	): Promise<T> => {
		const url = `${TELEGRAM_API_BASE}/bot${encodeURIComponent(botToken)}/${method}`;
		let response: Response;
		try {
			response = await fetchImpl(url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			});
		} catch (error) {
			throw new TelegramBotApiError(
				error instanceof Error
					? error.message
					: "Telegram Bot API network error",
				{ status: 503, errorCode: null, retryable: true },
			);
		}

		const rawJson = await response.json().catch(() => null);

		const envelope = telegramEnvelopeSchema.safeParse(rawJson);
		if (!response.ok || !envelope.success || !envelope.data.ok) {
			const errorCode = envelope.success
				? (envelope.data.error_code ?? null)
				: null;
			const description =
				(envelope.success ? envelope.data.description : undefined) ??
				`Telegram Bot API ${method} failed with HTTP ${response.status}`;
			throw new TelegramBotApiError(description, {
				status: response.status,
				errorCode,
				retryable: isRetryableTelegramError(response.status, errorCode),
			});
		}

		const parsedResult = resultSchema.safeParse(envelope.data.result);
		if (!parsedResult.success) {
			throw new TelegramBotApiError(
				`Telegram Bot API ${method} returned an unexpected payload`,
				{ status: response.status, errorCode: null, retryable: false },
			);
		}

		return parsedResult.data;
	};

	return {
		getMe: async ({ botToken }): Promise<TelegramBotUser> =>
			callApi(botToken, "getMe", {}, botUserSchema),

		getChat: async ({ botToken, chatId }): Promise<TelegramChatInfo> =>
			callApi(botToken, "getChat", { chat_id: chatId }, chatInfoSchema),

		getChatMember: async ({
			botToken,
			chatId,
			userId,
		}): Promise<TelegramChatMemberInfo> =>
			callApi(
				botToken,
				"getChatMember",
				{ chat_id: chatId, user_id: userId },
				chatMemberSchema,
			),

		createChatInviteLink: async ({
			botToken,
			chatId,
			memberLimit,
			expireDate,
			name,
		}): Promise<{ inviteUrl: string }> => {
			const payload: CreateInviteLinkPayload = {
				chat_id: chatId,
				member_limit: memberLimit,
				expire_date: expireDate,
			};
			if (name) {
				payload.name = name;
			}
			const result = await callApi(
				botToken,
				"createChatInviteLink",
				payload,
				inviteLinkSchema,
			);
			return { inviteUrl: result.invite_link };
		},

		revokeChatInviteLink: async ({ botToken, chatId, inviteUrl }) => {
			await callApi(
				botToken,
				"revokeChatInviteLink",
				{ chat_id: chatId, invite_link: inviteUrl },
				z.unknown(),
			);
		},

		banChatMember: async ({ botToken, chatId, userId }) => {
			await callApi(
				botToken,
				"banChatMember",
				{ chat_id: chatId, user_id: userId },
				z.boolean(),
			);
		},

		unbanChatMember: async ({ botToken, chatId, userId, onlyIfBanned }) => {
			await callApi(
				botToken,
				"unbanChatMember",
				{
					chat_id: chatId,
					user_id: userId,
					only_if_banned: onlyIfBanned,
				},
				z.boolean(),
			);
		},

		sendMessage: async ({ botToken, chatId, text, replyMarkup }) => {
			const payload: SendMessagePayload = {
				chat_id: chatId,
				text,
			};
			if (replyMarkup) {
				payload.reply_markup = replyMarkup;
			}
			const result = await callApi(
				botToken,
				"sendMessage",
				payload,
				sentMessageSchema,
			);
			return { messageId: result.message_id };
		},
	};
};
