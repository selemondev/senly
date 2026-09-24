/**
 * Credentials come from the factory options, never process env, so one Senly
 * instance can host several isolated Discord apps.
 */

/**
 * Minimal `fetch` contract the Discord client depends on, injectable for tests.
 *
 * STRUCTURAL: `json()` is the still-undecoded HTTP body; every Discord route
 * returns a different shape, so the client parses each body at its own
 * boundary instead of this contract claiming a type it cannot know.
 */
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

/** Result of a guild-member add — distinguishes freshly added from pre-existing. */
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
	/**
	 * Bot token for the merchant's Discord application. The bot must be a member
	 * of the target guild with `Manage Roles`/`Create Instant Invite` (i.e.
	 * `guilds.join`) permission. Never logged.
	 */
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
