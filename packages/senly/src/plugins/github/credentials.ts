import { createSign } from "node:crypto";

import { githubErrors } from "./errors";
import type { GithubFetch } from "./types";

export type GithubRepository = {
	owner: string;
	name: string;
	private: boolean;
	ownerType: "Organization" | "User";
	/** true when the owning organization is on a paid GitHub plan (outside collaborators on private repos take seats); null when unknown (personal owner, or plan not visible). */
	paidPlan: boolean | null;
};

export type GithubCredentials = {
	kind: "token" | "app";
	/** A token that can administer owner/repo. Throws githubErrors.repositoryUnavailable when the credential cannot. */
	tokenFor(input: { owner: string; repo: string }): Promise<string>;
	/** Every repository the credential can administer (paginated fully, sorted owner/name). */
	listRepositories(): Promise<GithubRepository[]>;
	/** Resolves one repository the credential can administer, or throws githubErrors.repositoryUnavailable (not found, or no admin rights). */
	checkRepository(input: {
		owner: string;
		repo: string;
	}): Promise<GithubRepository>;
};

export type CreateGithubCredentialsOptions = {
	token?: string;
	app?: { id: string; privateKey: string };
	apiBase?: string;
	fetchImpl?: GithubFetch;
	userAgent?: string;
	now?: () => number;
};

type ApiRepository = {
	name: string;
	private: boolean;
	owner: { login: string; type: string };
	permissions?: { admin?: boolean };
};

type ApiInstallation = {
	id: number;
	permissions?: Record<string, string>;
	suspended_at?: string | null;
};

type ApiOrganization = { plan?: { name?: string } };

type ApiAccessToken = { token: string; expires_at: string };

type GithubResponse = Awaited<ReturnType<GithubFetch>>;

const DEFAULT_API_BASE = "https://api.github.com";
const DEFAULT_USER_AGENT = "senly-github-plugin";
const GITHUB_ACCEPT = "application/vnd.github+json";
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
// GitHub asks clients to wait at least a minute when a rate limit gives no reset time.
const DEFAULT_RETRY_AFTER_SECONDS = 60;

const summarizeError = (status: number, body: string): string =>
	`github api ${status}: ${body.slice(0, 300)}`;

const base64url = (input: string | Uint8Array): string =>
	Buffer.from(input).toString("base64url");

const nextPageUrl = (response: GithubResponse): string | null => {
	const link = response.headers?.get("link");
	if (!link) return null;
	const match = /<([^>]+)>;\s*rel="next"/.exec(link);
	return match?.[1] ?? null;
};

// SAFETY: each GitHub REST route documents its response shape; the Api* types name only the fields read here.
const readJson = async <T>(response: GithubResponse): Promise<T> =>
	(await response.json()) as T;

const compareRepositories = (a: GithubRepository, b: GithubRepository) =>
	a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name);

// Collaborator invites need the installation's Administration write permission; repository
// payloads fetched with an installation token carry no per-repo `permissions.admin`.
const canAdminister = (installation: ApiInstallation): boolean =>
	installation.permissions?.administration === "write" &&
	!installation.suspended_at;

export const createGithubCredentials = (
	options: CreateGithubCredentialsOptions,
): GithubCredentials => {
	const apiBase = options.apiBase ?? DEFAULT_API_BASE;
	const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
	const doFetch: GithubFetch = options.fetchImpl ?? fetch;
	const now = options.now ?? Date.now;
	const plans = new Map<string, boolean | null>();

	const send = async (
		url: string,
		token: string,
		method = "GET",
	): Promise<GithubResponse> => {
		const response = await doFetch(
			url.startsWith("http") ? url : `${apiBase}${url}`,
			{
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					Accept: GITHUB_ACCEPT,
					"User-Agent": userAgent,
				},
			},
		);
		if (response.status === 403 || response.status === 429) {
			const retryAfter = response.headers?.get("retry-after");
			const remaining = response.headers?.get("x-ratelimit-remaining");
			if (retryAfter || remaining === "0") {
				const reset = Number(response.headers?.get("x-ratelimit-reset"));
				const seconds = retryAfter
					? Number(retryAfter)
					: reset
						? Math.max(0, Math.ceil(reset - now() / 1000))
						: DEFAULT_RETRY_AFTER_SECONDS;
				throw githubErrors.rateLimited({
					message: `GitHub rate limited the request; retry after ${seconds}s.`,
				});
			}
		}
		return response;
	};

	const fail = async (response: GithubResponse): Promise<never> => {
		throw githubErrors.apiError({
			message: summarizeError(response.status, await response.text()),
		});
	};

	const unavailable = (owner: string, repo: string) =>
		githubErrors.repositoryUnavailable({
			message: `The GitHub credential cannot administer ${owner}/${repo}, or the repository does not exist.`,
		});

	const paginate = async <Page>(
		url: string,
		token: string,
	): Promise<Page[]> => {
		const pages: Page[] = [];
		let next: string | null = url;
		while (next) {
			const response = await send(next, token);
			if (!response.ok) return fail(response);
			pages.push(await readJson<Page>(response));
			next = nextPageUrl(response);
		}
		return pages;
	};

	const paidPlan = async (org: string, token: string) => {
		const key = org.toLowerCase();
		if (plans.has(key)) return plans.get(key) ?? null;
		const response = await send(`/orgs/${org}`, token);
		if (!response.ok) return null;
		const data = await readJson<ApiOrganization>(response);
		const value = data.plan ? data.plan.name !== "free" : null;
		plans.set(key, value);
		return value;
	};

	const toRepository = async (
		repo: ApiRepository,
		token: string,
	): Promise<GithubRepository> => {
		const ownerType =
			repo.owner.type === "Organization" ? "Organization" : "User";
		return {
			owner: repo.owner.login,
			name: repo.name,
			private: repo.private,
			ownerType,
			paidPlan:
				ownerType === "Organization"
					? await paidPlan(repo.owner.login, token)
					: null,
		};
	};

	const getRepository = async (
		owner: string,
		repo: string,
		token: string,
	): Promise<ApiRepository> => {
		const response = await send(`/repos/${owner}/${repo}`, token);
		if (response.status === 403 || response.status === 404) {
			throw unavailable(owner, repo);
		}
		if (!response.ok) return fail(response);
		return readJson<ApiRepository>(response);
	};

	if (options.token && options.app) {
		throw new Error(
			"github credentials: set either `token` or `app`, not both.",
		);
	}

	if (options.token) {
		const token = options.token;
		return {
			kind: "token",
			tokenFor: async () => token,
			listRepositories: async () => {
				const pages = await paginate<ApiRepository[]>(
					"/user/repos?affiliation=owner,organization_member&per_page=100",
					token,
				);
				const result: GithubRepository[] = [];
				for (const repo of pages.flat()) {
					if (repo.permissions?.admin === true) {
						result.push(await toRepository(repo, token));
					}
				}
				return result.sort(compareRepositories);
			},
			checkRepository: async ({ owner, repo }) => {
				const data = await getRepository(owner, repo, token);
				if (data.permissions?.admin !== true) throw unavailable(owner, repo);
				return toRepository(data, token);
			},
		};
	}

	if (!options.app) {
		throw new Error("github credentials: set either `token` or `app`.");
	}

	const app = options.app;
	const installationTokens = new Map<
		number,
		{ token: string; expiresAt: number }
	>();

	const appJwt = (): string => {
		const issuedAt = Math.floor(now() / 1000);
		const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
		// Backdated 60s for clock drift; GitHub rejects app JWTs that live longer than 10 minutes.
		const payload = base64url(
			JSON.stringify({
				iat: issuedAt - 60,
				exp: issuedAt + 9 * 60,
				iss: app.id,
			}),
		);
		const signature = createSign("RSA-SHA256")
			.update(`${header}.${payload}`)
			.sign(app.privateKey);
		return `${header}.${payload}.${base64url(signature)}`;
	};

	const installationToken = async (installationId: number) => {
		const cached = installationTokens.get(installationId);
		if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > now()) {
			return cached.token;
		}
		const response = await send(
			`/app/installations/${installationId}/access_tokens`,
			appJwt(),
			"POST",
		);
		if (!response.ok) return fail(response);
		const data = await readJson<ApiAccessToken>(response);
		installationTokens.set(installationId, {
			token: data.token,
			expiresAt: Date.parse(data.expires_at),
		});
		return data.token;
	};

	const installationFor = async (
		owner: string,
		repo: string,
	): Promise<ApiInstallation> => {
		const response = await send(
			`/repos/${owner}/${repo}/installation`,
			appJwt(),
		);
		if (response.status === 404) throw unavailable(owner, repo);
		if (!response.ok) return fail(response);
		const installation = await readJson<ApiInstallation>(response);
		if (!canAdminister(installation)) throw unavailable(owner, repo);
		return installation;
	};

	return {
		kind: "app",
		tokenFor: async ({ owner, repo }) =>
			installationToken((await installationFor(owner, repo)).id),
		listRepositories: async () => {
			const pages = await paginate<ApiInstallation[]>(
				"/app/installations?per_page=100",
				appJwt(),
			);
			const result: GithubRepository[] = [];
			for (const installation of pages.flat()) {
				if (!canAdminister(installation)) continue;
				const token = await installationToken(installation.id);
				const repoPages = await paginate<{ repositories: ApiRepository[] }>(
					"/installation/repositories?per_page=100",
					token,
				);
				for (const { repositories } of repoPages) {
					for (const repo of repositories) {
						result.push(await toRepository(repo, token));
					}
				}
			}
			return result.sort(compareRepositories);
		},
		checkRepository: async ({ owner, repo }) => {
			const installation = await installationFor(owner, repo);
			const token = await installationToken(installation.id);
			return toRepository(await getRepository(owner, repo, token), token);
		},
	};
};
