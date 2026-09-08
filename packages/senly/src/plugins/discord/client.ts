/**
 * Injectable HTTP client for the Discord REST API (v10).
 *
 * Mirrors `core/providers/daraja/client.ts`: a factory that returns a bag of
 * async methods and takes an injectable transport so tests drive every branch
 * (201 vs 204 on member-add, non-2xx error bodies) without touching the network.
 * The daraja client layers over the shared better-fetch `$fetch`, but Discord
 * needs three things that fixed transport cannot express — a per-call
 * `Authorization` that alternates between `Bearer <user token>` and
 * `Bot <bot token>`, form-encoded token exchange, and raw status-code semantics
 * (201 "added" vs 204 "already a member") — so the transport here is a plain
 * injectable `fetch`, defaulting to the platform `fetch`.
 *
 * SECURITY: OAuth tokens and the bot token flow through this module but are
 * NEVER logged. Errors surface Discord's status + (token-free) error body only.
 */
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

// Trim a Discord error body to a short, token-free diagnostic. Discord error
// bodies describe the request failure (code/message), never echo our secrets,
// but we still cap the length so nothing unbounded lands in a log line.
const summarizeError = (status: number, body: string): string =>
	`discord api ${status}: ${body.slice(0, 300)}`;

export const createDiscordClient = (
	config: CreateDiscordClientConfig = {},
): DiscordClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	// The platform `fetch` returns a `Response`, which structurally satisfies
	// `DiscordFetch`; the cast documents that narrowing.
	const doFetch: DiscordFetch =
		config.fetchImpl ?? (fetch as unknown as DiscordFetch);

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

		const data = (await response.json()) as DiscordTokenResponse;
		return data;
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

		const data = (await response.json()) as DiscordUser;
		return data;
	};

	const addGuildMember = async (input: {
		guildId: string;
		userId: string;
		botToken: string;
		accessToken: string;
		roles?: string[];
	}): Promise<AddGuildMemberResult> => {
		const body: { access_token: string; roles?: string[] } = {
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

		// 201 Created = member added; 204 No Content = already a member. Both are
		// success (the delivery is idempotent from the customer's perspective).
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

		// 204 No Content on success; already having the role is also 204.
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

		// 204 No Content on success; not having the role is also 204.
		if (response.status === 204) return;

		const body = await response.text();
		throw discordErrors.apiError({
			message: summarizeError(response.status, body),
		});
	};

	return {
		exchangeCode,
		getCurrentUser,
		addGuildMember,
		addGuildMemberRole,
		removeGuildMemberRole,
	};
};
