import { describe, expect, it } from "vitest";

import { createDiscordClient } from "@/core/plugins/discord/client";
import type { DiscordFetch } from "@/core/plugins/discord/types";

type RecordedRequest = {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
};

const makeFetch = (
	responder: (req: RecordedRequest) => {
		status: number;
		body?: unknown;
		text?: string;
	},
) => {
	const calls: RecordedRequest[] = [];
	const fetchImpl: DiscordFetch = async (url, init) => {
		const req: RecordedRequest = { url, ...init };
		calls.push(req);
		const { status, body, text } = responder(req);
		return {
			status,
			ok: status >= 200 && status < 300,
			text: async () => text ?? (body ? JSON.stringify(body) : ""),
			json: async () => body,
		};
	};
	return { fetchImpl, calls };
};

describe("createDiscordClient.exchangeCode", () => {
	it("POSTs a form-encoded authorization_code grant and returns the tokens", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: {
				access_token: "user-access",
				refresh_token: "user-refresh",
				expires_in: 604800,
				scope: "identify guilds.join",
			},
		}));
		const client = createDiscordClient({ fetchImpl });

		const tokens = await client.exchangeCode({
			code: "auth-code",
			redirectUri: "https://host/api/billing/discord/oauth/callback",
			clientId: "client-123",
			clientSecret: "secret-abc",
		});

		expect(tokens.access_token).toBe("user-access");
		expect(tokens.refresh_token).toBe("user-refresh");

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.url).toBe("https://discord.com/api/oauth2/token");
		expect(call.method).toBe("POST");
		expect(call.headers?.["Content-Type"]).toBe(
			"application/x-www-form-urlencoded",
		);
		const params = new URLSearchParams(call.body);
		expect(params.get("grant_type")).toBe("authorization_code");
		expect(params.get("code")).toBe("auth-code");
		expect(params.get("client_id")).toBe("client-123");
		expect(params.get("client_secret")).toBe("secret-abc");
		expect(params.get("redirect_uri")).toBe(
			"https://host/api/billing/discord/oauth/callback",
		);
	});

	it("throws DISCORD_TOKEN_EXCHANGE_FAILED on a non-2xx", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 400,
			text: '{"error":"invalid_grant"}',
		}));
		const client = createDiscordClient({ fetchImpl });

		await expect(
			client.exchangeCode({
				code: "bad",
				redirectUri: "https://host/cb",
				clientId: "c",
				clientSecret: "s",
			}),
		).rejects.toMatchObject({ code: "DISCORD_TOKEN_EXCHANGE_FAILED" });
	});
});

describe("createDiscordClient.getCurrentUser", () => {
	it("GETs /users/@me with a Bearer token", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: { id: "discord-user-1", username: "ada" },
		}));
		const client = createDiscordClient({ fetchImpl });

		const user = await client.getCurrentUser("user-access");
		expect(user).toEqual({ id: "discord-user-1", username: "ada" });

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.url).toBe("https://discord.com/api/v10/users/@me");
		expect(call.headers?.Authorization).toBe("Bearer user-access");
	});
});

describe("createDiscordClient.addGuildMember", () => {
	it("returns added=true on 201 and PUTs with Bot auth + access_token body", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 201, body: {} }));
		const client = createDiscordClient({ fetchImpl });

		const result = await client.addGuildMember({
			guildId: "guild-1",
			userId: "discord-user-1",
			botToken: "bot-token",
			accessToken: "user-access",
			roles: ["role-1"],
		});

		expect(result.added).toBe(true);
		const call = calls[0];
		if (!call) throw new Error("No request was recorded");
		expect(call.url).toBe(
			"https://discord.com/api/v10/guilds/guild-1/members/discord-user-1",
		);
		expect(call.method).toBe("PUT");
		expect(call.headers?.Authorization).toBe("Bot bot-token");
		const body = JSON.parse(call.body ?? "{}");
		expect(body.access_token).toBe("user-access");
		expect(body.roles).toEqual(["role-1"]);
	});

	it("returns added=false on 204 (already a member)", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 204 }));
		const client = createDiscordClient({ fetchImpl });

		const result = await client.addGuildMember({
			guildId: "guild-1",
			userId: "discord-user-1",
			botToken: "bot-token",
			accessToken: "user-access",
		});

		expect(result.added).toBe(false);
	});

	it("throws DISCORD_API_ERROR on an unexpected status", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 403, text: "Forbidden" }));
		const client = createDiscordClient({ fetchImpl });

		await expect(
			client.addGuildMember({
				guildId: "guild-1",
				userId: "u",
				botToken: "b",
				accessToken: "a",
			}),
		).rejects.toMatchObject({ code: "DISCORD_API_ERROR" });
	});
});

describe("createDiscordClient role mutations", () => {
	it("addGuildMemberRole PUTs the role path with Bot auth (204 ok)", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 204 }));
		const client = createDiscordClient({ fetchImpl });

		await client.addGuildMemberRole({
			guildId: "guild-1",
			userId: "discord-user-1",
			roleId: "role-1",
			botToken: "bot-token",
		});

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.method).toBe("PUT");
		expect(call.url).toBe(
			"https://discord.com/api/v10/guilds/guild-1/members/discord-user-1/roles/role-1",
		);
		expect(call.headers?.Authorization).toBe("Bot bot-token");
	});

	it("removeGuildMemberRole DELETEs the role path (204 ok)", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 204 }));
		const client = createDiscordClient({ fetchImpl });

		await client.removeGuildMemberRole({
			guildId: "guild-1",
			userId: "discord-user-1",
			roleId: "role-1",
			botToken: "bot-token",
		});

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.method).toBe("DELETE");
		expect(call.url).toBe(
			"https://discord.com/api/v10/guilds/guild-1/members/discord-user-1/roles/role-1",
		);
	});
});
