// Plain fetch because GitHub needs a `User-Agent`, a different `Accept` for token exchange, and raw status codes.
// Tokens are never logged; errors carry only GitHub's status and token-free body.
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

// Cap the body so nothing unbounded lands in a log.
const summarizeError = (status: number, body: string): string =>
	`github api ${status}: ${body.slice(0, 300)}`;

export const createGithubClient = (
	config: CreateGithubClientConfig = {},
): GithubClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	const userAgent = config.userAgent ?? DEFAULT_USER_AGENT;
	// The platform `Response` structurally satisfies the `GithubFetch` seam.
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

		// `Accept: application/json` makes GitHub return JSON instead of a form-encoded token grant.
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

		// 201 means invited (they must accept), 204 means already a collaborator; both succeed so delivery stays idempotent.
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

		// GitHub also answers 204 when removing a non-collaborator.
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
