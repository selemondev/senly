// Credentials come from the factory options, never process env, so one instance can host several GitHub apps.

/** Minimal `fetch` the client needs. STRUCTURAL: each GitHub route returns a different shape, so `json()` stays undecoded. */
export type GithubFetch = (
	url: string,
	init?: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
	},
) => Promise<{
	status: number;
	ok: boolean;
	text: () => Promise<string>;
	json: () => Promise<unknown>;
}>;

export type CreateGithubClientConfig = {
	/** Override the GitHub API base (tests + API version pinning). */
	apiBase?: string;
	/** Injected fetch; defaults to the platform `fetch`. */
	fetchImpl?: GithubFetch;
	/** Sent on every request because GitHub rejects requests without one; defaults to a Senly identifier. */
	userAgent?: string;
};

/** OAuth grant from `POST /login/oauth/access_token`; OAuth apps issue no refresh token, so the access token is long-lived. */
export type GithubTokenResponse = {
	access_token: string;
	scope: string;
	token_type: string;
};

/** The identity slice of `GET /user` we consume. `id` is a numeric GitHub id. */
export type GithubUser = {
	id: number;
	login: string;
};

export type AddCollaboratorResult = {
	/** true when GitHub returned 201 (invitation created), false on 204 (already a collaborator). */
	invited: boolean;
};

export type GithubClient = {
	exchangeCode(input: {
		code: string;
		redirectUri: string;
		clientId: string;
		clientSecret: string;
	}): Promise<GithubTokenResponse>;
	getCurrentUser(accessToken: string): Promise<GithubUser>;
	addCollaborator(input: {
		owner: string;
		repo: string;
		username: string;
		permission?: string;
		token: string;
	}): Promise<AddCollaboratorResult>;
	removeCollaborator(input: {
		owner: string;
		repo: string;
		username: string;
		token: string;
	}): Promise<void>;
};

export type GithubPluginOptions = {
	/** OAuth2 client id of the merchant's GitHub OAuth App (identifies the customer). */
	clientId: string;
	/** OAuth2 client secret. Used only server-side, never logged. */
	clientSecret: string;
	/** The merchant's GitHub token (PAT or installation token) with repo-admin rights, used to invite collaborators. Never stored or logged. */
	token: string;
	/** Injected HTTP client for tests; defaults to `createGithubClient()`. */
	client?: GithubClient;
};

/** Payload shared by the deliver/revoke jobs. */
export type GithubJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
