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
		link?: string;
	},
) => {
	const calls: RecordedRequest[] = [];
	const fetchImpl: GithubFetch = async (url, init) => {
		const req: RecordedRequest = { url, ...init };
		calls.push(req);
		const { status, body, text, link } = responder(req);
		return {
			status,
			ok: status >= 200 && status < 300,
			text: async () => text ?? (body ? JSON.stringify(body) : ""),
			json: async () => body,
			headers: { get: (name) => (name === "link" ? (link ?? null) : null) },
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

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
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

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.url).toBe("https://api.github.com/user");
		expect(call.headers?.Authorization).toBe("Bearer gho_user-access");
		expect(call.headers?.Accept).toBe("application/vnd.github+json");
		expect(call.headers?.["User-Agent"]).toBeDefined();
	});
});

describe("createGithubClient.addCollaborator", () => {
	it("returns invited=true on 201 and PUTs with Bearer merchant token + permission body", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 201,
			body: { id: 4321 },
		}));
		const client = createGithubClient({ fetchImpl });

		const result = await client.addCollaborator({
			owner: "acme",
			repo: "widgets",
			username: "ada",
			permission: "push",
			token: "merchant-token",
		});

		expect(result).toEqual({ invited: true, invitationId: 4321 });
		const call = calls[0];
		if (!call) throw new Error("No request was recorded");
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

		expect(result).toEqual({ invited: false, invitationId: null });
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

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.method).toBe("DELETE");
		expect(call.url).toBe(
			"https://api.github.com/repos/acme/widgets/collaborators/ada",
		);
		expect(call.headers?.Authorization).toBe("Bearer merchant-token");
	});
});

describe("createGithubClient.listInvitations", () => {
	it("follows Link pagination and maps every invitation", async () => {
		const page2 =
			"https://api.github.com/repositories/1/invitations?per_page=100&page=2";
		const { fetchImpl, calls } = makeFetch((req) =>
			req.url === page2
				? {
						status: 200,
						body: [
							{
								id: 2,
								invitee: { login: "bob" },
								expired: false,
								created_at: "2026-10-02T00:00:00Z",
							},
						],
					}
				: {
						status: 200,
						body: [
							{
								id: 1,
								invitee: { login: "ada" },
								expired: true,
								created_at: "2026-10-01T00:00:00Z",
							},
						],
						link: `<${page2}>; rel="next", <${page2}>; rel="last"`,
					},
		);
		const client = createGithubClient({ fetchImpl });

		const invitations = await client.listInvitations({
			owner: "acme",
			repo: "widgets",
			token: "merchant-token",
		});

		expect(invitations).toEqual([
			{
				id: 1,
				login: "ada",
				expired: true,
				createdAt: "2026-10-01T00:00:00Z",
			},
			{
				id: 2,
				login: "bob",
				expired: false,
				createdAt: "2026-10-02T00:00:00Z",
			},
		]);
		expect(calls.map((c) => c.url)).toEqual([
			"https://api.github.com/repos/acme/widgets/invitations?per_page=100",
			page2,
		]);
		expect(calls[0]?.headers?.Authorization).toBe("Bearer merchant-token");
	});

	it("throws GITHUB_API_ERROR on a non-2xx", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 404, text: "Not Found" }));
		const client = createGithubClient({ fetchImpl });

		await expect(
			client.listInvitations({ owner: "acme", repo: "widgets", token: "t" }),
		).rejects.toMatchObject({ code: "GITHUB_API_ERROR" });
	});
});

describe("createGithubClient.deleteInvitation", () => {
	it("DELETEs the invitation (204 ok)", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({ status: 204 }));
		const client = createGithubClient({ fetchImpl });

		await client.deleteInvitation({
			owner: "acme",
			repo: "widgets",
			invitationId: 77,
			token: "merchant-token",
		});

		expect(calls[0]).toMatchObject({
			url: "https://api.github.com/repos/acme/widgets/invitations/77",
			method: "DELETE",
		});
		expect(calls[0]?.headers?.Authorization).toBe("Bearer merchant-token");
	});

	it("throws GITHUB_API_ERROR on an unexpected status", async () => {
		const { fetchImpl } = makeFetch(() => ({ status: 404, text: "Not Found" }));
		const client = createGithubClient({ fetchImpl });

		await expect(
			client.deleteInvitation({
				owner: "acme",
				repo: "widgets",
				invitationId: 77,
				token: "t",
			}),
		).rejects.toMatchObject({ code: "GITHUB_API_ERROR" });
	});
});
