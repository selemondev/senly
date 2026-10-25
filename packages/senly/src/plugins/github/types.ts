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
	headers?: { get(name: string): string | null };
}>;

export type CreateGithubClientConfig = {
	/** Override the GitHub API base (tests + API version pinning). */
	apiBase?: string;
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

export type GithubUser = {
	id: number;
	login: string;
};

/** `invitationId` is set on 201 (an invitation was sent); 204 means the user already had access. */
export type AddCollaboratorResult = {
	invited: boolean;
	invitationId: number | null;
};

export type GithubInvitation = {
	id: number;
	login: string | null;
	expired: boolean;
	createdAt: string;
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
	/** Every pending invitation on the repository, including expired ones. */
	listInvitations(input: {
		owner: string;
		repo: string;
		token: string;
	}): Promise<GithubInvitation[]>;
	deleteInvitation(input: {
		owner: string;
		repo: string;
		invitationId: number;
		token: string;
	}): Promise<void>;
};

/** Set exactly one of `token` or `app`. */
export type GithubPluginOptions = {
	clientId: string;
	/** OAuth2 client secret. Used only server-side, never logged. */
	clientSecret: string;
	/** A personal access token with admin rights on the benefit repositories. Never stored or logged. */
	token?: string;
	/** A GitHub App installed on the benefit repositories with Administration write permission. */
	app?: { id: string; privateKey: string };
	/** GitHub API base for the client and the credentials (GitHub Enterprise Server, tests). */
	apiBase?: string;
	fetchImpl?: GithubFetch;
	/**
	 * Replaces the built-in client. It must implement `exchangeCode`, `getCurrentUser`, `addCollaborator`, `removeCollaborator`,
	 * `listInvitations` (every pending invitation on a repository, expired ones included) and `deleteInvitation` (cancels one by id).
	 */
	client?: GithubClient;
};

export type GithubJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
