import { createHash } from "node:crypto";

import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { retryUsageAlert } from "@/core/plugins";
import type { JsonValue } from "@/core/utils/metadata";
import { parseRetryAfter } from "@/core/utils/retry-after";

import { discordErrors } from "./errors";
import type {
	AddGuildMemberResult,
	CreateDiscordClientConfig,
	DiscordClient,
	DiscordFetch,
	DiscordTokenResponse,
	DiscordUser,
} from "./types";

const DEFAULT_API_BASE = "https://discord.com/api/v10";
const TOKEN_ENDPOINT = "https://discord.com/api/oauth2/token";
const CREATE_DM_PATH = "/users/@me/channels";

export const discordSnowflake = z.string().regex(/^[1-9]\d{0,19}$/);
const directChannel = z.object({
	id: discordSnowflake,
	type: z.literal(1),
	recipients: z.tuple([z.object({ id: discordSnowflake })]),
});
const rateLimit = z.object({ retry_after: z.number().nonnegative() });

const discordTokenResponseSchema: z.ZodType<DiscordTokenResponse> = z.object({
	access_token: z.string(),
	refresh_token: z.string(),
	expires_in: z.number(),
	scope: z.string(),
});

const discordUserSchema: z.ZodType<DiscordUser> = z.object({
	id: z.string(),
	username: z.string(),
});

type AddGuildMemberBody = {
	access_token: string;
	roles?: string[];
};

const summarizeError = (status: number, body: string): string =>
	`discord api ${status}: ${body.slice(0, 300)}`;

export const createDiscordClient = (
	config: CreateDiscordClientConfig = {},
): Required<DiscordClient> => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	const doFetch: DiscordFetch =
		config.fetchImpl ?? ((url, init) => fetch(url, init));

	const exchangeCode = async (input: {
		code: string;
		redirectUri: string;
		clientId: string;
		clientSecret: string;
	}): Promise<DiscordTokenResponse> => {
		const form = new URLSearchParams({
			client_id: input.clientId,
			client_secret: input.clientSecret,
			grant_type: "authorization_code",
			code: input.code,
			redirect_uri: input.redirectUri,
		});

		const response = await doFetch(TOKEN_ENDPOINT, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: form.toString(),
		});

		if (!response.ok) {
			const body = await response.text();
			throw discordErrors.tokenExchangeFailed({
				message: summarizeError(response.status, body),
			});
		}

		return discordTokenResponseSchema.parse(await response.json());
	};

	const refreshToken = async (input: {
		refreshToken: string;
		clientId: string;
		clientSecret: string;
	}): Promise<DiscordTokenResponse> => {
		const form = new URLSearchParams({
			client_id: input.clientId,
			client_secret: input.clientSecret,
			grant_type: "refresh_token",
			refresh_token: input.refreshToken,
		});

		const response = await doFetch(TOKEN_ENDPOINT, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: form.toString(),
		});

		if (!response.ok) {
			const body = await response.text();
			throw discordErrors.tokenRefreshFailed({
				message: summarizeError(response.status, body),
			});
		}

		return discordTokenResponseSchema.parse(await response.json());
	};

	const getCurrentUser = async (accessToken: string): Promise<DiscordUser> => {
		const response = await doFetch(`${apiBase}/users/@me`, {
			method: "GET",
			headers: { Authorization: `Bearer ${accessToken}` },
		});

		if (!response.ok) {
			const body = await response.text();
			throw discordErrors.apiError({
				message: summarizeError(response.status, body),
			});
		}

		return discordUserSchema.parse(await response.json());
	};

	const addGuildMember = async (input: {
		guildId: string;
		userId: string;
		botToken: string;
		accessToken: string;
		roles?: string[];
	}): Promise<AddGuildMemberResult> => {
		const body: AddGuildMemberBody = {
			access_token: input.accessToken,
		};
		if (input.roles && input.roles.length > 0) body.roles = input.roles;

		const response = await doFetch(
			`${apiBase}/guilds/${input.guildId}/members/${input.userId}`,
			{
				method: "PUT",
				headers: {
					Authorization: `Bot ${input.botToken}`,
					"Content-Type": "application/json",
				},
				body: JSON.stringify(body),
			},
		);

		if (response.status === 201) return { added: true };
		if (response.status === 204) return { added: false };

		const errorBody = await response.text();
		throw discordErrors.apiError({
			message: summarizeError(response.status, errorBody),
		});
	};

	const addGuildMemberRole = async (input: {
		guildId: string;
		userId: string;
		roleId: string;
		botToken: string;
	}): Promise<void> => {
		const response = await doFetch(
			`${apiBase}/guilds/${input.guildId}/members/${input.userId}/roles/${input.roleId}`,
			{
				method: "PUT",
				headers: { Authorization: `Bot ${input.botToken}` },
			},
		);

		if (response.status === 204) return;

		const body = await response.text();
		throw discordErrors.apiError({
			message: summarizeError(response.status, body),
		});
	};

	const removeGuildMemberRole = async (input: {
		guildId: string;
		userId: string;
		roleId: string;
		botToken: string;
	}): Promise<void> => {
		const response = await doFetch(
			`${apiBase}/guilds/${input.guildId}/members/${input.userId}/roles/${input.roleId}`,
			{
				method: "DELETE",
				headers: { Authorization: `Bot ${input.botToken}` },
			},
		);

		if (response.status === 204) return;

		const body = await response.text();
		throw discordErrors.apiError({
			message: summarizeError(response.status, body),
		});
	};

	const sendDirectMessage: Required<DiscordClient>["sendDirectMessage"] =
		async ({ botToken, userId, text, idempotencyKey, signal }) => {
			if (!discordSnowflake.safeParse(userId).success)
				throw discordErrors.apiError();
			const post = async (path: string, body: JsonValue) => {
				signal.throwIfAborted();
				const response = await doFetch(`${apiBase}${path}`, {
					method: "POST",
					headers: {
						Authorization: `Bot ${botToken}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(body),
					signal,
					redirect: "error",
				}).catch(() => null);
				if (response?.ok) return response;
				const openingFailed =
					path === CREATE_DM_PATH && (!response || response.status >= 500);
				const delay = parseRetryAfter(
					response?.headers?.get("retry-after") ?? null,
					realClock.now(),
				);
				if (response?.status === 429 && delay === null) {
					const limit = rateLimit.safeParse(
						await response.json().catch(() => null),
					);
					throw retryUsageAlert(
						limit.success
							? Math.ceil(Math.min(limit.data.retry_after, 86_400) * 1000)
							: undefined,
					);
				}
				await response?.body?.cancel().catch(() => {});
				signal.throwIfAborted();
				if (openingFailed || response?.status === 429)
					throw retryUsageAlert(delay ?? undefined);
				throw discordErrors.apiError();
			};
			const dm = await post(CREATE_DM_PATH, { recipient_id: userId });
			const channel = directChannel.safeParse(
				await dm.json().catch(() => null),
			);
			if (!channel.success || channel.data.recipients[0].id !== userId)
				throw discordErrors.apiError();
			const sent = await post(`/channels/${channel.data.id}/messages`, {
				content: text.replace(/[\\*`_~|<>[\]()#]/g, "\\$&"),
				allowed_mentions: { parse: [] },
				flags: 4,
				nonce: createHash("sha256")
					.update(idempotencyKey)
					.digest("hex")
					.slice(0, 25),
				enforce_nonce: true,
			});
			await sent.body?.cancel().catch(() => {});
		};

	return {
		sendDirectMessage,
		exchangeCode,
		refreshToken,
		getCurrentUser,
		addGuildMember,
		addGuildMemberRole,
		removeGuildMemberRole,
	};
};
