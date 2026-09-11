/**
 * Public shapes for the Slack Connect benefit plugin. This is the SIMPLEST
 * integration Senly ships: there is NO OAuth, no token storage, and no HTTP
 * endpoints. A Slack Connect invite is sent to the customer's email address —
 * which Senly already holds on the customer record — so the plugin only needs
 * hooks + jobs + an injectable HTTP client.
 *
 * The plugin closes over its bot token from the factory options (never from
 * process env), so a single Senly instance can host several isolated Slack
 * apps. The bot token is config, never persisted and never logged.
 */

/**
 * Minimal `fetch` contract the Slack HTTP client depends on. Injected so tests
 * can drive every branch (HTTP 200 with `{ok:false}`, non-2xx) without a
 * network, mirroring how `discord/client` layers over an injectable `fetch`.
 *
 * STRUCTURAL: `json()` is the still-undecoded HTTP body. The platform
 * `Response` types it as `any`, Slack answers HTTP 200 with either an `ok`
 * result or an `{ok:false, error}` envelope, and this view exists precisely
 * because Slack's real response types are not callable here — so the client
 * checks `ok` and parses the body into `InviteToChannelResult` at its own
 * boundary instead of this contract claiming a type it cannot know.
 */
export type SlackFetch = (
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

export type CreateSlackClientConfig = {
	/** Override the Slack API base (tests + API version pinning). */
	apiBase?: string;
	/** Injected fetch; defaults to the platform `fetch`. */
	fetchImpl?: SlackFetch;
};

/** Result of a Slack Connect channel invite. */
export type InviteToChannelResult = {
	/** Slack's `invite_id` for the shared-channel invite (used as external_ref). */
	inviteId: string;
};

export type SlackClient = {
	/**
	 * Invite an external email to a Slack channel via Slack Connect.
	 * Slack returns HTTP 200 even on failure with `{ok:false, error:"..."}`, so
	 * implementations MUST check the `ok` field, not just the HTTP status.
	 */
	inviteToChannel(input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult>;
};

export type SlackPluginOptions = {
	/**
	 * Bot/user token for the merchant's Slack app. Must carry the
	 * `conversations.inviteShared` scope and be a member of the target channel.
	 * Config only — never persisted, never logged.
	 */
	botToken: string;
	/** Injected HTTP client for tests; defaults to `createSlackClient()`. */
	client?: SlackClient;
};

/** Payload shared by the deliver/revoke jobs. */
export type SlackJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
