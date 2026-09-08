/**
 * Injectable HTTP client for the GitHub REST API.
 *
 * Mirrors `plugins/discord/client.ts`: a factory that returns a bag of async
 * methods over an injectable transport so tests drive every branch (201 vs 204
 * on collaborator-add, non-2xx error bodies) without touching the network.
 *
 * GitHub has three transport requirements that a fixed-baseURL Bearer client
 * cannot express — a `User-Agent` header on EVERY request (GitHub rejects
 * requests without one), an `Accept` that differs between token exchange
 * (`application/json`) and the REST API (`application/vnd.github+json`), and raw
 * status-code semantics (201 "invitation created" vs 204 "already a
 * collaborator") — so the transport here is a plain injectable `fetch`,
 * defaulting to the platform `fetch`.
 *
 * SECURITY: OAuth tokens and the merchant token flow through this module but are
 * NEVER logged. Errors surface GitHub's status + (token-free) error body only.
 */
import { githubErrors } from "./errors";
import type {
	AddCollaboratorResult,
	CreateGithubClientConfig,
	GithubClient,
	GithubFetch,
	GithubTokenResponse,
	GithubUser,
} from "./types";

const DEFAULT_API_BASE = "https://api.github.com";
const TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token";
const DEFAULT_USER_AGENT = "senly-github-plugin";
const GITHUB_ACCEPT = "application/vnd.github+json";

// Trim a GitHub error body to a short, token-free diagnostic. GitHub error
// bodies describe the request failure (message/documentation_url), never echo
// our secrets, but we still cap the length so nothing unbounded lands in a log.
const summarizeError = (status: number, body: string): string =>
	`github api ${status}: ${body.slice(0, 300)}`;

export const createGithubClient = (
	config: CreateGithubClientConfig = {},
): GithubClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	const userAgent = config.userAgent ?? DEFAULT_USER_AGENT;
	// The platform `fetch` returns a `Response`, which structurally satisfies
	// `GithubFetch`; the cast documents that narrowing.
	const doFetch: GithubFetch =
		config.fetchImpl ?? (fetch as unknown as GithubFetch);

	const exchangeCode = async (input: {
		code: string;
		redirectUri: string;
		clientId: string;
		clientSecret: string;
	}): Promise<GithubTokenResponse> => {
		const form = new URLSearchParams({
			client_id: input.clientId,
			client_secret: input.clientSecret,
			code: input.code,
			redirect_uri: input.redirectUri,
		});

		// `Accept: application/json` makes GitHub return a JSON token grant instead
		// of the default form-encoded body.
		const response = await doFetch(TOKEN_ENDPOINT, {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Accept: "application/json",
				"User-Agent": userAgent,
			},
			body: form.toString(),
		});

		if (!response.ok) {
			const body = await response.text();
			throw githubErrors.tokenExchangeFailed({
				message: summarizeError(response.status, body),
			});
		}

		const data = (await response.json()) as GithubTokenResponse;
		return data;
	};

	const getCurrentUser = async (accessToken: string): Promise<GithubUser> => {
		const response = await doFetch(`${apiBase}/user`, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				Accept: GITHUB_ACCEPT,
				"User-Agent": userAgent,
			},
		});

		if (!response.ok) {
			const body = await response.text();
			throw githubErrors.apiError({
				message: summarizeError(response.status, body),
			});
		}

		const data = (await response.json()) as GithubUser;
		return data;
	};

	const addCollaborator = async (input: {
		owner: string;
		repo: string;
		username: string;
		permission?: string;
		token: string;
	}): Promise<AddCollaboratorResult> => {
		const headers: Record<string, string> = {
			Authorization: `Bearer ${input.token}`,
			Accept: GITHUB_ACCEPT,
			"User-Agent": userAgent,
			"Content-Type": "application/json",
		};
		const body = input.permission
			? JSON.stringify({ permission: input.permission })
			: undefined;

		const response = await doFetch(
			`${apiBase}/repos/${input.owner}/${input.repo}/collaborators/${input.username}`,
			{ method: "PUT", headers, body },
		);

		// 201 Created = an invitation was created (the user must accept it); 204 No
		// Content = they are already a collaborator. Both are success (the delivery
		// is idempotent from the customer's perspective).
		if (response.status === 201) return { invited: true };
		if (response.status === 204) return { invited: false };

		const errorBody = await response.text();
		throw githubErrors.apiError({
			message: summarizeError(response.status, errorBody),
		});
	};

	const removeCollaborator = async (input: {
		owner: string;
		repo: string;
		username: string;
		token: string;
	}): Promise<void> => {
		const response = await doFetch(
			`${apiBase}/repos/${input.owner}/${input.repo}/collaborators/${input.username}`,
			{
				method: "DELETE",
				headers: {
					Authorization: `Bearer ${input.token}`,
					Accept: GITHUB_ACCEPT,
					"User-Agent": userAgent,
				},
			},
		);

		// 204 No Content on success; removing a non-collaborator is also 204.
		if (response.status === 204) return;

		const body = await response.text();
		throw githubErrors.apiError({
			message: summarizeError(response.status, body),
		});
	};

	return {
		exchangeCode,
		getCurrentUser,
		addCollaborator,
		removeCollaborator,
	};
};
