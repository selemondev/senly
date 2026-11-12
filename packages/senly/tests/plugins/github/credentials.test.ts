import { generateKeyPairSync, verify } from "node:crypto";

import { describe, expect, it } from "vitest";

import { createGithubCredentials } from "@/core/plugins/github/credentials";
import type { GithubFetch } from "@/core/plugins/github/types";

type RecordedRequest = {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
};

type FakeResponse = {
	status: number;
	body?: unknown;
	headers?: Record<string, string>;
};

const API = "https://api.github.com";

const makeFetch = (responder: (req: RecordedRequest) => FakeResponse) => {
	const calls: RecordedRequest[] = [];
	const fetchImpl: GithubFetch = async (url, init) => {
		const req: RecordedRequest = { url, ...init };
		calls.push(req);
		const { status, body, headers = {} } = responder(req);
		return {
			status,
			ok: status >= 200 && status < 300,
			headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
			text: async () => (body ? JSON.stringify(body) : ""),
			json: async () => body,
		};
	};
	return { fetchImpl, calls };
};

const routes =
	(table: Record<string, FakeResponse>) =>
	(req: RecordedRequest): FakeResponse => {
		const key = `${req.method ?? "GET"} ${req.url.replace(API, "")}`;
		const response = table[key];
		if (!response) throw new Error(`unexpected request ${key}`);
		return response;
	};

const repo = (
	owner: string,
	name: string,
	ownerType: "Organization" | "User",
	admin: boolean,
	isPrivate = true,
) => ({
	name,
	private: isPrivate,
	owner: { login: owner, type: ownerType },
	permissions: { admin, push: true, pull: true },
});

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
	modulusLength: 2048,
	publicKeyEncoding: { type: "spki", format: "pem" },
	privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const APP = { id: "123456", privateKey };
const NOW = Date.parse("2026-10-25T12:00:00Z");

const decodeJwt = (jwt: string) => {
	const [header, payload, signature] = jwt.split(".");
	if (!header || !payload || !signature) throw new Error("Malformed JWT");
	return {
		header: JSON.parse(Buffer.from(header, "base64url").toString()),
		payload: JSON.parse(Buffer.from(payload, "base64url").toString()),
		signed: `${header}.${payload}`,
		signature: Buffer.from(signature, "base64url"),
	};
};

const requestAt = (calls: RecordedRequest[], index: number) => {
	const req = calls[index];
	if (!req) throw new Error(`No request recorded at index ${index}`);
	return req;
};

const bearer = (req: RecordedRequest) =>
	req.headers?.Authorization?.replace("Bearer ", "") ?? "";

describe("createGithubCredentials options", () => {
	it("throws when both token and app are set", () => {
		expect(() => createGithubCredentials({ token: "t", app: APP })).toThrow(
			/not both/,
		);
	});

	it("throws when neither token nor app is set", () => {
		expect(() => createGithubCredentials({})).toThrow(/either/);
	});
});

describe("token credentials", () => {
	it("returns the configured token without calling GitHub", async () => {
		const { fetchImpl, calls } = makeFetch(() => {
			throw new Error("no request expected");
		});
		const credentials = createGithubCredentials({
			token: "ghp_merchant",
			fetchImpl,
		});

		expect(credentials.kind).toBe("token");
		await expect(
			credentials.tokenFor({ owner: "acme", repo: "app" }),
		).resolves.toBe("ghp_merchant");
		expect(calls).toHaveLength(0);
	});

	it("lists every admin repository across Link pages, sorted, with paid plans per org", async () => {
		const page2 = `${API}/user/repos?affiliation=owner,organization_member&per_page=100&page=2`;
		const { fetchImpl, calls } = makeFetch(
			routes({
				"GET /user/repos?affiliation=owner,organization_member&per_page=100": {
					status: 200,
					body: [
						repo("zeta", "tools", "Organization", true),
						repo("acme", "web", "Organization", true),
						repo("acme", "docs", "Organization", false),
					],
					headers: {
						link: `<${page2}>; rel="next", <${page2}>; rel="last"`,
					},
				},
				"GET /user/repos?affiliation=owner,organization_member&per_page=100&page=2":
					{
						status: 200,
						body: [
							repo("acme", "api", "Organization", true),
							repo("jane", "dotfiles", "User", true, false),
							repo("free-co", "lib", "Organization", true),
						],
						headers: {
							link: `<${API}/user/repos?page=1>; rel="prev", <${API}/user/repos?page=1>; rel="first"`,
						},
					},
				"GET /orgs/zeta": { status: 200, body: { login: "zeta" } },
				"GET /orgs/acme": {
					status: 200,
					body: { login: "acme", plan: { name: "team" } },
				},
				"GET /orgs/free-co": {
					status: 200,
					body: { login: "free-co", plan: { name: "free" } },
				},
			}),
		);
		const credentials = createGithubCredentials({
			token: "ghp_merchant",
			fetchImpl,
		});

		const repositories = await credentials.listRepositories();

		expect(repositories).toEqual([
			{
				owner: "acme",
				name: "api",
				private: true,
				ownerType: "Organization",
				paidPlan: true,
			},
			{
				owner: "acme",
				name: "web",
				private: true,
				ownerType: "Organization",
				paidPlan: true,
			},
			{
				owner: "free-co",
				name: "lib",
				private: true,
				ownerType: "Organization",
				paidPlan: false,
			},
			{
				owner: "jane",
				name: "dotfiles",
				private: false,
				ownerType: "User",
				paidPlan: null,
			},
			{
				owner: "zeta",
				name: "tools",
				private: true,
				ownerType: "Organization",
				paidPlan: null,
			},
		]);
		expect(calls.filter((c) => c.url === `${API}/orgs/acme`)).toHaveLength(1);
		expect(calls.some((c) => c.url.endsWith("/orgs/jane"))).toBe(false);
		for (const call of calls) {
			expect(call.headers?.Authorization).toBe("Bearer ghp_merchant");
			expect(call.headers?.Accept).toBe("application/vnd.github+json");
			expect(call.headers?.["User-Agent"]).toBeDefined();
		}
	});

	it("checkRepository rejects a repository GitHub answers 404 for", async () => {
		const { fetchImpl } = makeFetch(
			routes({ "GET /repos/acme/missing": { status: 404, body: {} } }),
		);
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "missing" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});

	it("checkRepository rejects a repository the token cannot administer", async () => {
		const { fetchImpl } = makeFetch(
			routes({
				"GET /repos/acme/web": {
					status: 200,
					body: repo("acme", "web", "Organization", false),
				},
			}),
		);
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});

	it("checkRepository resolves an administrable repository with its plan", async () => {
		const { fetchImpl } = makeFetch(
			routes({
				"GET /repos/acme/web": {
					status: 200,
					body: repo("acme", "web", "Organization", true),
				},
				"GET /orgs/acme": {
					status: 200,
					body: { plan: { name: "enterprise" } },
				},
			}),
		);
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).resolves.toEqual({
			owner: "acme",
			name: "web",
			private: true,
			ownerType: "Organization",
			paidPlan: true,
		});
	});

	it("treats an org whose plan request fails as unknown", async () => {
		const { fetchImpl } = makeFetch(
			routes({
				"GET /repos/acme/web": {
					status: 200,
					body: repo("acme", "web", "Organization", true),
				},
				"GET /orgs/acme": { status: 404, body: {} },
			}),
		);
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		const result = await credentials.checkRepository({
			owner: "acme",
			repo: "web",
		});
		expect(result.paidPlan).toBeNull();
	});

	it("asks again for an org plan after a failed lookup", async () => {
		let planStatus = 503;
		const { fetchImpl, calls } = makeFetch((req) =>
			req.url.endsWith("/orgs/acme")
				? { status: planStatus, body: { plan: { name: "team" } } }
				: { status: 200, body: repo("acme", "web", "Organization", true) },
		);
		const credentials = createGithubCredentials({ token: "t", fetchImpl });
		const target = { owner: "acme", repo: "web" };

		expect((await credentials.checkRepository(target)).paidPlan).toBeNull();
		planStatus = 200;
		expect((await credentials.checkRepository(target)).paidPlan).toBe(true);
		expect((await credentials.checkRepository(target)).paidPlan).toBe(true);
		expect(calls.filter((c) => c.url.endsWith("/orgs/acme"))).toHaveLength(2);
	});
});

describe("rate limits", () => {
	it("maps a 403 with x-ratelimit-remaining 0 to GITHUB_RATE_LIMITED with the reset delay", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 403,
			body: { message: "API rate limit exceeded" },
			headers: {
				"x-ratelimit-remaining": "0",
				"x-ratelimit-reset": String(NOW / 1000 + 120),
			},
		}));
		const credentials = createGithubCredentials({
			token: "t",
			fetchImpl,
			now: () => NOW,
		});

		await expect(credentials.listRepositories()).rejects.toMatchObject({
			code: "GITHUB_RATE_LIMITED",
			message: expect.stringContaining("retry after 120s"),
		});
	});

	it("maps a 429 with retry-after to GITHUB_RATE_LIMITED with that delay", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 429,
			body: {},
			headers: { "retry-after": "30" },
		}));
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({
			code: "GITHUB_RATE_LIMITED",
			message: expect.stringContaining("retry after 30s"),
		});
	});

	it("keeps a plain 403 without rate-limit headers as an unavailable repository", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 403,
			body: { message: "Must have admin rights" },
			headers: { "x-ratelimit-remaining": "4999" },
		}));
		const credentials = createGithubCredentials({ token: "t", fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});

	it("reports other failures as GITHUB_API_ERROR without the token", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 500,
			body: { message: "boom" },
		}));
		const credentials = createGithubCredentials({
			token: "ghp_secret",
			fetchImpl,
		});

		const error = await credentials.listRepositories().catch((e) => e);
		expect(error).toMatchObject({ code: "GITHUB_API_ERROR" });
		expect(error.message).toContain("500");
		expect(error.message).not.toContain("ghp_secret");
	});
});

const adminInstallation = (id: number) => ({
	id,
	permissions: { administration: "write", metadata: "read" },
	suspended_at: null,
});

const accessToken = (token: string, expiresAt: number) => ({
	status: 201,
	body: { token, expires_at: new Date(expiresAt).toISOString() },
});

describe("app credentials", () => {
	it("signs an RS256 app JWT with iat 60s back, exp 9 minutes ahead and iss = app id", async () => {
		const { fetchImpl, calls } = makeFetch(
			routes({
				"GET /repos/acme/web/installation": {
					status: 200,
					body: adminInstallation(42),
				},
				"POST /app/installations/42/access_tokens": accessToken(
					"ghs_install",
					NOW + 60 * 60 * 1000,
				),
			}),
		);
		const credentials = createGithubCredentials({
			app: APP,
			fetchImpl,
			now: () => NOW,
		});

		expect(credentials.kind).toBe("app");
		await credentials.tokenFor({ owner: "acme", repo: "web" });

		const jwt = decodeJwt(bearer(requestAt(calls, 0)));
		expect(jwt.header).toEqual({ alg: "RS256", typ: "JWT" });
		expect(jwt.payload).toEqual({
			iat: NOW / 1000 - 60,
			exp: NOW / 1000 + 9 * 60,
			iss: "123456",
		});
		expect(
			verify("RSA-SHA256", Buffer.from(jwt.signed), publicKey, jwt.signature),
		).toBe(true);
		expect(bearer(requestAt(calls, 1))).toBe(bearer(requestAt(calls, 0)));
	});

	it("looks up the repository's installation and returns its access token", async () => {
		const { fetchImpl, calls } = makeFetch(
			routes({
				"GET /repos/acme/web/installation": {
					status: 200,
					body: adminInstallation(42),
				},
				"POST /app/installations/42/access_tokens": accessToken(
					"ghs_install42",
					NOW + 60 * 60 * 1000,
				),
			}),
		);
		const credentials = createGithubCredentials({
			app: APP,
			fetchImpl,
			now: () => NOW,
		});

		await expect(
			credentials.tokenFor({ owner: "acme", repo: "web" }),
		).resolves.toBe("ghs_install42");
		expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
			`GET ${API}/repos/acme/web/installation`,
			`POST ${API}/app/installations/42/access_tokens`,
		]);
	});

	it("rejects a repository with no installation", async () => {
		const { fetchImpl } = makeFetch(
			routes({ "GET /repos/acme/web/installation": { status: 404, body: {} } }),
		);
		const credentials = createGithubCredentials({ app: APP, fetchImpl });

		await expect(
			credentials.tokenFor({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});

	it("rejects an installation without Administration write", async () => {
		const { fetchImpl } = makeFetch(
			routes({
				"GET /repos/acme/web/installation": {
					status: 200,
					body: { id: 42, permissions: { administration: "read" } },
				},
			}),
		);
		const credentials = createGithubCredentials({ app: APP, fetchImpl });

		await expect(
			credentials.tokenFor({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});

	it("caches the installation token until 5 minutes before it expires", async () => {
		const firstExpiry = NOW + 60 * 60 * 1000;
		let issued = 0;
		const { fetchImpl, calls } = makeFetch((req) => {
			if (req.url.endsWith("/installation")) {
				return { status: 200, body: adminInstallation(42) };
			}
			issued += 1;
			return accessToken(
				`ghs_${issued}`,
				firstExpiry + (issued - 1) * 3600_000,
			);
		});
		let clock = NOW;
		const credentials = createGithubCredentials({
			app: APP,
			fetchImpl,
			now: () => clock,
		});
		const target = { owner: "acme", repo: "web" };
		const tokenRequests = () =>
			calls.filter((c) => c.url.endsWith("/access_tokens")).length;

		await expect(credentials.tokenFor(target)).resolves.toBe("ghs_1");
		clock = firstExpiry - 5 * 60 * 1000 - 1;
		await expect(credentials.tokenFor(target)).resolves.toBe("ghs_1");
		expect(tokenRequests()).toBe(1);

		clock = firstExpiry - 5 * 60 * 1000;
		await expect(credentials.tokenFor(target)).resolves.toBe("ghs_2");
		expect(tokenRequests()).toBe(2);
	});

	it("lists repositories of every installation that can administer them, sorted", async () => {
		const installationsPage2 = `${API}/app/installations?per_page=100&page=2`;
		const { fetchImpl, calls } = makeFetch((req) => {
			const token = bearer(req);
			const path = `${req.method} ${req.url.replace(API, "")}`;
			if (path === "GET /installation/repositories?per_page=100") {
				if (token === "ghs_7") {
					return {
						status: 200,
						body: {
							total_count: 1,
							repositories: [repo("acme", "web", "Organization", false)],
						},
						headers: {
							link: `<${API}/installation/repositories?per_page=100&page=2>; rel="next"`,
						},
					};
				}
				return {
					status: 200,
					body: {
						total_count: 1,
						repositories: [repo("jane", "site", "User", false, false)],
					},
				};
			}
			return routes({
				"GET /app/installations?per_page=100": {
					status: 200,
					body: [adminInstallation(7)],
					headers: { link: `<${installationsPage2}>; rel="next"` },
				},
				"GET /app/installations?per_page=100&page=2": {
					status: 200,
					body: [
						{ id: 8, permissions: { administration: "read" } },
						{ ...adminInstallation(9), suspended_at: "2026-01-01T00:00:00Z" },
						adminInstallation(10),
					],
				},
				"POST /app/installations/7/access_tokens": accessToken(
					"ghs_7",
					NOW + 3600_000,
				),
				"POST /app/installations/10/access_tokens": accessToken(
					"ghs_10",
					NOW + 3600_000,
				),
				"GET /installation/repositories?per_page=100&page=2": {
					status: 200,
					body: {
						total_count: 1,
						repositories: [repo("acme", "api", "Organization", false)],
					},
				},
				"GET /orgs/acme": { status: 200, body: { plan: { name: "free" } } },
			})(req);
		});
		const credentials = createGithubCredentials({
			app: APP,
			fetchImpl,
			now: () => NOW,
		});

		const repositories = await credentials.listRepositories();

		expect(repositories.map((r) => `${r.owner}/${r.name}`)).toEqual([
			"acme/api",
			"acme/web",
			"jane/site",
		]);
		expect(repositories[0]).toMatchObject({
			ownerType: "Organization",
			paidPlan: false,
		});
		expect(repositories[2]).toMatchObject({
			ownerType: "User",
			paidPlan: null,
		});
		expect(calls.some((c) => c.url.includes("/installations/8/"))).toBe(false);
		expect(calls.some((c) => c.url.includes("/installations/9/"))).toBe(false);
		const orgCall = calls.find((c) => c.url === `${API}/orgs/acme`);
		expect(bearer(orgCall ?? { url: "" })).toBe("ghs_7");
	});

	it("checkRepository resolves through the installation token", async () => {
		const { fetchImpl, calls } = makeFetch(
			routes({
				"GET /repos/acme/web/installation": {
					status: 200,
					body: adminInstallation(42),
				},
				"POST /app/installations/42/access_tokens": accessToken(
					"ghs_42",
					NOW + 3600_000,
				),
				"GET /repos/acme/web": {
					status: 200,
					body: {
						name: "web",
						private: true,
						owner: { login: "acme", type: "Organization" },
					},
				},
				"GET /orgs/acme": { status: 200, body: { plan: { name: "team" } } },
			}),
		);
		const credentials = createGithubCredentials({
			app: APP,
			fetchImpl,
			now: () => NOW,
		});

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).resolves.toEqual({
			owner: "acme",
			name: "web",
			private: true,
			ownerType: "Organization",
			paidPlan: true,
		});
		const repoCall = calls.find((c) => c.url === `${API}/repos/acme/web`);
		expect(bearer(repoCall ?? { url: "" })).toBe("ghs_42");
	});

	it("checkRepository rejects a repository without an installation", async () => {
		const { fetchImpl } = makeFetch(
			routes({ "GET /repos/acme/web/installation": { status: 404, body: {} } }),
		);
		const credentials = createGithubCredentials({ app: APP, fetchImpl });

		await expect(
			credentials.checkRepository({ owner: "acme", repo: "web" }),
		).rejects.toMatchObject({ code: "GITHUB_REPOSITORY_UNAVAILABLE" });
	});
});
