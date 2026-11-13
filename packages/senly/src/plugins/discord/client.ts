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

const summarizeError = (status: number, body: string): string =>
	`discord api ${status}: ${body.slice(0, 300)}`;

export const createDiscordClient = (
	config: CreateDiscordClientConfig = {},
): DiscordClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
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

		return (await response.json()) as DiscordTokenResponse;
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

	return {
		exchangeCode,
		refreshToken,
		getCurrentUser,
		addGuildMember,
		addGuildMemberRole,
		removeGuildMemberRole,
	};
};
