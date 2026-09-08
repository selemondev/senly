/**
 * GitHub HTTP client coverage. The transport is a hand-built `GithubFetch` that
 * records every request and replays a scripted response, so we assert the exact
 * URL/method/headers/body GitHub receives — the required `User-Agent` on every
 * call and the 201-vs-204 semantics of collaborator add — with no network.
 */
import { describe, expect, it } from "vitest";
import { createGithubClient } from "@/core/plugins/github/client";

import type { GithubFetch } from "@/core/plugins/github/types";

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
	const fetchImpl: GithubFetch = async (url, init) => {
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

describe("createGithubClient.exchangeCode", () => {
	it("POSTs a form-encoded code exchange with Accept: application/json and returns the token", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: {
				access_token: "gho_user-access",
				scope: "read:user",
				token_type: "bearer",
			},
		}));
		const client = createGithubClient({ fetchImpl });

		const tokens = await client.exchangeCode({
			code: "auth-code",
			redirectUri: "https://host/api/billing/github/oauth/callback",
			clientId: "client-123",
			clientSecret: "secret-abc",
		});

		expect(tokens.access_token).toBe("gho_user-access");
		expect(tokens.scope).toBe("read:user");

		const [call] = calls;
		expect(call.url).toBe("https://github.com/login/oauth/access_token");
		expect(call.method).toBe("POST");
		expect(call.headers?.Accept).toBe("application/json");
		expect(call.headers?.["Content-Type"]).toBe(
			"application/x-www-form-urlencoded",
		);
		expect(call.headers?.["User-Agent"]).toBeDefined();
		const params = new URLSearchParams(call.body);
		expect(params.get("code")).toBe("auth-code");
		expect(params.get("client_id")).toBe("client-123");
		expect(params.get("client_secret")).toBe("secret-abc");
		expect(params.get("redirect_uri")).toBe(
			"https://host/api/billing/github/oauth/callback",
		);
	});

	it("throws GITHUB_TOKEN_EXCHANGE_FAILED on a non-2xx", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 401,
			text: '{"error":"bad_verification_code"}',
		}));
		const client = createGithubClient({ fetchImpl });

		await expect(
			client.exchangeCode({
				code: "bad",
				redirectUri: "https://host/cb",
				clientId: "c",
				clientSecret: "s",
			}),
		).rejects.toMatchObject({ code: "GITHUB_TOKEN_EXCHANGE_FAILED" });
	});
});

describe("createGithubClient.getCurrentUser", () => {
	it("GETs /user with Bearer + User-Agent + GitHub Accept", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: { id: 4242, login: "ada" },
		}));
		const client = createGithubClient({ fetchImpl });

		const user = await client.getCurrentUser("gho_user-access");
		expect(user).toEqual({ id: 4242, login: "ada" });

		const [call] = calls;
		expect(call.url).toBe("https://api.github.com/user");
		expect(call.headers?.Authorization).toBe("Bearer gho_user-access");
		expect(call.headers?.Accept).toBe("application/vnd.github+json");
		expect(call.headers?.["User-Agent"]).toBeDefined();
	});
});

describe("createGithubClient.addCollaborator", () => {
	it("returns invited=true on 201 and PUTs with Bearer merchant token + permission body", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 201, body: {} }));
		const client = createGithubClient({ fetchImpl });

		const result = await client.addCollaborator({
			owner: "acme",
			repo: "widgets",
			username: "ada",
			permission: "push",
			token: "merchant-token",
		});

		expect(result.invited).toBe(true);
		const [call] = calls;
		expect(call.url).toBe(
			"https://api.github.com/repos/acme/widgets/collaborators/ada",
		);
		expect(call.method).toBe("PUT");
		expect(call.headers?.Authorization).toBe("Bearer merchant-token");
		expect(call.headers?.["User-Agent"]).toBeDefined();
		const body = JSON.parse(call.body ?? "{}");
		expect(body.permission).toBe("push");
	});

	it("returns invited=false on 204 (already a collaborator)", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 204 }));
		const client = createGithubClient({ fetchImpl });

		const result = await client.addCollaborator({
			owner: "acme",
			repo: "widgets",
			username: "ada",
			token: "merchant-token",
		});

		expect(result.invited).toBe(false);
	});

	it("throws GITHUB_API_ERROR on an unexpected status", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 403, text: "Forbidden" }));
		const client = createGithubClient({ fetchImpl });

		await expect(
			client.addCollaborator({
				owner: "acme",
				repo: "widgets",
				username: "ada",
				token: "t",
			}),
		).rejects.toMatchObject({ code: "GITHUB_API_ERROR" });
	});
});

describe("createGithubClient.removeCollaborator", () => {
	it("DELETEs the collaborator path with Bearer merchant token (204 ok)", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 204 }));
		const client = createGithubClient({ fetchImpl });

		await client.removeCollaborator({
			owner: "acme",
			repo: "widgets",
			username: "ada",
			token: "merchant-token",
		});

		const [call] = calls;
		expect(call.method).toBe("DELETE");
		expect(call.url).toBe(
			"https://api.github.com/repos/acme/widgets/collaborators/ada",
		);
		expect(call.headers?.Authorization).toBe("Bearer merchant-token");
	});
});
