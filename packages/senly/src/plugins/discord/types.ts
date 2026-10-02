// Credentials come from the factory options, never process env, so one instance can host several Discord apps.

/** Minimal `fetch` the client needs. STRUCTURAL: each Discord route returns a different shape, so `json()` stays undecoded. */
export type DiscordFetch = (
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

export type CreateDiscordClientConfig = {
	/** Override the Discord API base (tests + Discord API version pinning). */
	apiBase?: string;
	/** Injected fetch; defaults to the platform `fetch`. */
	fetchImpl?: DiscordFetch;
};

/** OAuth token grant returned by `POST /oauth2/token`. */
export type DiscordTokenResponse = {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	scope: string;
};

/** The identity slice of `GET /users/@me` we consume. */
export type DiscordUser = {
	id: string;
	username: string;
};

export type AddGuildMemberResult = {
	/** true when Discord returned 201 (member created), false on 204 (already a member). */
	added: boolean;
};

export type DiscordClient = {
	exchangeCode(input: {
		code: string;
		redirectUri: string;
		clientId: string;
		clientSecret: string;
	}): Promise<DiscordTokenResponse>;
	getCurrentUser(accessToken: string): Promise<DiscordUser>;
	addGuildMember(input: {
		guildId: string;
		userId: string;
		botToken: string;
		accessToken: string;
		roles?: string[];
	}): Promise<AddGuildMemberResult>;
	addGuildMemberRole(input: {
		guildId: string;
		userId: string;
		roleId: string;
		botToken: string;
	}): Promise<void>;
	removeGuildMemberRole(input: {
		guildId: string;
		userId: string;
		roleId: string;
		botToken: string;
	}): Promise<void>;
};

export type DiscordPluginOptions = {
	/** OAuth2 client id of the merchant's Discord application. */
	clientId: string;
	/** OAuth2 client secret. Used only server-side, never logged. */
	clientSecret: string;
	/** Bot token for the merchant's app; the bot must be in the guild with `Manage Roles` and `Create Instant Invite`. Never logged. */
	botToken: string;
	/** Injected HTTP client for tests; defaults to `createDiscordClient()`. */
	client?: DiscordClient;
};

/** Payload shared by the deliver/revoke jobs. */
export type DiscordJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
