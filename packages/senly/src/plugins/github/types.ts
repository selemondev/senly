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
	apiBase?: string;
	fetchImpl?: GithubFetch;
	userAgent?: string;
};

/** OAuth grant from `POST /login/oauth/access_token`. */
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
	/** OAuth2 client secret. */
	clientSecret: string;
	/** A personal access token with admin rights on the benefit repositories. */
	token?: string;
	/** A GitHub App installed on the benefit repositories with Administration write permission. */
	app?: { id: string; privateKey: string };
	/** GitHub API base for the client and credentials, such as a GitHub Enterprise Server URL. */
	apiBase?: string;
	fetchImpl?: GithubFetch;
	/** Replaces the built-in GitHub client. */
	client?: GithubClient;
};

export type GithubJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
