/**
 * Public shapes for the GitHub Repository benefit plugin. The plugin closes over
 * its credentials (OAuth client id/secret, merchant repo-admin token) from the
 * factory options — never from process env — so a single Senly instance can host
 * several isolated GitHub apps.
 */

/**
 * Minimal `fetch` contract the GitHub HTTP client depends on. Injected so tests
 * can drive every branch (201 vs 204 on collaborator add, error bodies) without
 * a network, mirroring how `discord/client` layers over an injectable `fetch`.
 *
 * STRUCTURAL: `json()` is the still-undecoded HTTP body. The platform
 * `Response` types it as `any`, every GitHub route returns a different shape,
 * and this view exists precisely because GitHub's real response types are not
 * callable here — so the client parses each body into `GithubTokenResponse`,
 * `GithubUser` or `AddCollaboratorResult` at its own boundary instead of this
 * contract claiming a type it cannot know.
 */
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
	/**
	 * `User-Agent` sent on EVERY GitHub request — GitHub rejects requests without
	 * one. Defaults to a Senly identifier; override to name the merchant app.
	 */
	userAgent?: string;
};

/**
 * OAuth token grant returned by `POST /login/oauth/access_token`. GitHub OAuth
 * apps do NOT issue a refresh token by default, so there is no `refresh_token`
 * or `expires_in` here — the access token is long-lived.
 */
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

/**
 * Result of a collaborator add — distinguishes a freshly-sent invitation from a
 * user who is already a collaborator.
 */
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
	/**
	 * The MERCHANT's GitHub token (PAT or App installation token) with repo-admin
	 * rights on the target repository, used to invite collaborators. This is
	 * config, never DB-persisted, and never logged.
	 */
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
