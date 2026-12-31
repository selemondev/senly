import { getEnvVar } from "@senly/std-env";
import * as z from "zod";

import {
	type PublishedCurrency as Currency,
	PUBLISHED_CURRENCY,
	publishedCurrencySchema,
} from "@/core/schemas/versions/2026-12-27/api/published-currency";

export const TELEGRAM_ERROR_CODES = [
	"TELEGRAM_WEBHOOK_UNAUTHORIZED",
	"TELEGRAM_LINK_NOT_FOUND",
	"TELEGRAM_GRANT_INACTIVE",
	"TELEGRAM_LINK_TOKEN_INVALID",
	"TELEGRAM_LINK_TOKEN_EXPIRED",
	"TELEGRAM_BOT_NOT_ADMIN",
	"TELEGRAM_BENEFIT_NOT_FOUND",
	"TELEGRAM_PHONE_REQUIRED",
	"TELEGRAM_INIT_DATA_INVALID",
	"TELEGRAM_CHECKOUT_DISABLED",
	"TELEGRAM_BOT_API_ERROR",
] as const;

export type TelegramErrorCode = (typeof TELEGRAM_ERROR_CODES)[number];

export type TelegramGrantStatus =
	| "pending_link"
	| "invited"
	| "joined"
	| "revoked"
	| "failed";

export interface TelegramCheckoutItem {
	priceId: string;
	quantity?: number | undefined;
}

export interface TelegramCustomerLink {
	id: string;
	customerId: string;
	telegramUserId: string;
	username: string | null;
	phoneNumber: string | null;
	createdAt: string;
}

export interface TelegramChannelBinding {
	id: string;
	benefitId: string;
	chatId: string;
	title: string | null;
	removeOnRevoke: boolean | null;
	createdAt: string;
}

export interface TelegramChannelGrant {
	id: string;
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
	chatId: string;
	telegramUserId: string | null;
	inviteUrl: string | null;
	status: TelegramGrantStatus;
	expiresAt: string | null;
	createdAt: string;
}

export interface TelegramInlineKeyboardButton {
	text: string;
	url?: string | undefined;
	web_app?: { url: string } | undefined;
}

export interface TelegramInlineKeyboardMarkup {
	inline_keyboard: readonly (readonly TelegramInlineKeyboardButton[])[];
}

export interface TelegramBotUser {
	id: number;
	username?: string | undefined;
	first_name?: string | undefined;
}

export interface TelegramChatInfo {
	id: number;
	type: string;
	title?: string | undefined;
}

export interface TelegramChatMemberInfo {
	status: string;
	can_invite_users?: boolean | undefined;
	can_restrict_members?: boolean | undefined;
}

export interface TelegramBotClient {
	getMe(input: { botToken: string }): Promise<TelegramBotUser>;
	getChat(input: {
		botToken: string;
		chatId: string;
	}): Promise<TelegramChatInfo>;
	getChatMember(input: {
		botToken: string;
		chatId: string;
		userId: number;
	}): Promise<TelegramChatMemberInfo>;
	createChatInviteLink(input: {
		botToken: string;
		chatId: string;
		memberLimit: number;
		expireDate: number;
		name?: string | undefined;
	}): Promise<{ inviteUrl: string }>;
	revokeChatInviteLink(input: {
		botToken: string;
		chatId: string;
		inviteUrl: string;
	}): Promise<void>;
	banChatMember(input: {
		botToken: string;
		chatId: string;
		userId: number;
	}): Promise<void>;
	unbanChatMember(input: {
		botToken: string;
		chatId: string;
		userId: number;
		onlyIfBanned: boolean;
	}): Promise<void>;
	sendMessage(input: {
		botToken: string;
		chatId: string;
		text: string;
		signal?: AbortSignal | undefined;
		disableLinkPreview?: boolean | undefined;
		replyMarkup?: TelegramInlineKeyboardMarkup | undefined;
	}): Promise<{ messageId: number }>;
}

export interface TelegramPluginOptions {
	inviteExpireSeconds?: number | undefined;
	linkTokenTtlSeconds?: number | undefined;
	removeOnRevoke?: boolean | undefined;
	miniAppOrigin?: string | undefined;
	checkout?:
		| {
				enabled?: boolean | undefined;
				defaultCurrency?: Currency | undefined;
		  }
		| undefined;
	client?: TelegramBotClient | undefined;
}

export interface ResolvedTelegramOptions {
	inviteExpireSeconds: number;
	linkTokenTtlSeconds: number;
	removeOnRevoke: boolean;
	miniAppOrigin: string | null;
	checkout: {
		enabled: boolean;
		defaultCurrency: Currency;
	};
}

export interface TelegramEnvCredentials {
	botToken: string;
	webhookSecret: string;
	botUsername: string | null;
}

export interface TelegramClient {
	channels: {
		bind(input: {
			benefitId: string;
			chatId: string;
			removeOnRevoke?: boolean;
		}): Promise<TelegramChannelBinding>;
		unbind(input: { benefitId: string }): Promise<{ unbound: boolean }>;
		list(): Promise<{ data: TelegramChannelBinding[] }>;
	};
	links: {
		createLinkToken(input: {
			customerId: string;
		}): Promise<{ deepLink: string; expiresAt: string }>;
		findByCustomer(input: {
			customerId: string;
		}): Promise<TelegramCustomerLink | null>;
		findByTelegramUser(input: {
			telegramUserId: string;
		}): Promise<TelegramCustomerLink | null>;
		unlink(input: { customerId: string }): Promise<{ unlinked: boolean }>;
	};
	access: {
		issueInvite(input: {
			customerId: string;
			chatId: string;
			benefitGrantId?: string;
		}): Promise<{ inviteUrl: string; expiresAt: string }>;
		revokeMember(input: {
			customerId: string;
			chatId: string;
		}): Promise<{ revoked: boolean }>;
		listGrants(input?: {
			customerId?: string;
			chatId?: string;
			status?: TelegramGrantStatus;
		}): Promise<{ data: TelegramChannelGrant[] }>;
	};
	checkout: {
		promptPayment(input: {
			telegramUserId: string;
			items: readonly TelegramCheckoutItem[];
			phoneNumber?: string;
			currency?: Currency;
			idempotencyKey: string;
		}): Promise<{
			customerId: string;
			invoiceId: string;
			paymentIntentId: string | null;
		}>;
		sendPayLink(input: {
			telegramUserId: string;
			items: readonly TelegramCheckoutItem[];
			currency?: Currency;
			messageText?: string;
			buttonLabel?: string;
			idempotencyKey: string;
		}): Promise<{
			paymentLinkId: string;
			paymentLinkUrl: string;
			messageId: number;
		}>;
	};
	miniApp: {
		verifyInitData(input: {
			initData: string;
			maxAgeSeconds?: number;
		}): Promise<{
			telegramUserId: string;
			username: string | null;
			customerId: string | null;
		}>;
	};
}

export interface TelegramWebhookEvents {
	"telegram.account.linked": {
		customerId: string;
		telegramUserId: string;
		username: string | null;
	};
	"telegram.member.invited": {
		grantId: string;
		benefitGrantId: string;
		customerId: string;
		chatId: string;
		telegramUserId: string;
	};
	"telegram.member.joined": {
		grantId: string;
		benefitGrantId: string;
		customerId: string;
		chatId: string;
		telegramUserId: string;
	};
	"telegram.member.revoked": {
		grantId: string;
		benefitGrantId: string;
		customerId: string;
		chatId: string;
		telegramUserId: string | null;
		kicked: boolean;
	};
	"telegram.checkout.prompted": {
		customerId: string;
		invoiceId: string;
		paymentIntentId: string | null;
		telegramUserId: string;
	};
	"telegram.update.received": {
		updateId: number;
		kind: "message" | "chat_member" | "other";
		telegramUserId: string | null;
		customerId: string | null;
		chatId: string | null;
		text: string | null;
	};
}

const DEFAULT_INVITE_EXPIRE_SECONDS = 86_400;
const DEFAULT_LINK_TOKEN_TTL_SECONDS = 900;

const telegramOptionsSchema = z.object({
	inviteExpireSeconds: z.number().int().min(60).optional(),
	linkTokenTtlSeconds: z.number().int().min(60).optional(),
	removeOnRevoke: z.boolean().optional(),
	miniAppOrigin: z
		.string()
		.url()
		.refine(
			(value) => value.startsWith("https://") || value.startsWith("http://"),
			"miniAppOrigin must use http:// or https://",
		)
		.optional(),
	checkout: z
		.object({
			enabled: z.boolean().optional(),
			defaultCurrency: publishedCurrencySchema.optional(),
		})
		.optional(),
});

export const resolveTelegramOptions = (
	options: TelegramPluginOptions = {},
): ResolvedTelegramOptions => {
	const parsed = telegramOptionsSchema.parse(options);
	return {
		inviteExpireSeconds:
			parsed.inviteExpireSeconds ?? DEFAULT_INVITE_EXPIRE_SECONDS,
		linkTokenTtlSeconds:
			parsed.linkTokenTtlSeconds ?? DEFAULT_LINK_TOKEN_TTL_SECONDS,
		removeOnRevoke: parsed.removeOnRevoke ?? true,
		miniAppOrigin: parsed.miniAppOrigin
			? new URL(parsed.miniAppOrigin).origin
			: null,
		checkout: {
			enabled: parsed.checkout?.enabled ?? true,
			defaultCurrency: parsed.checkout?.defaultCurrency ?? PUBLISHED_CURRENCY,
		},
	};
};

export const loadTelegramEnvCredentials = (): TelegramEnvCredentials => {
	const botToken = getEnvVar("TELEGRAM_BOT_TOKEN")?.trim();
	const webhookSecret = getEnvVar("TELEGRAM_WEBHOOK_SECRET")?.trim();
	const botUsername =
		getEnvVar("TELEGRAM_BOT_USERNAME")?.trim().replace(/^@/, "") || null;

	const missing: string[] = [];
	if (!botToken) missing.push("TELEGRAM_BOT_TOKEN");
	if (!webhookSecret) missing.push("TELEGRAM_WEBHOOK_SECRET");

	if (!botToken || !webhookSecret) {
		throw new Error(
			`[senly:telegram] Missing required environment variable(s): ${missing.join(", ")}`,
		);
	}

	return {
		botToken,
		webhookSecret,
		botUsername,
	};
};
