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
	fetchImpl?: DiscordFetch;
};

export type DiscordTokenResponse = {
	access_token: string;
	refresh_token: string;
	expires_in: number;
	scope: string;
};

export type DiscordUser = {
	id: string;
	username: string;
};

export type AddGuildMemberResult = {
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
	clientId: string;
	/** OAuth2 client secret. Used only server-side, never logged. */
	clientSecret: string;
	/** Bot token for the merchant's app; the bot must be in the guild with `Manage Roles` and `Create Instant Invite`. Never logged. */
	botToken: string;
	client?: DiscordClient;
};

export type DiscordJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
