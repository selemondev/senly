/**
 * The bot token comes from the factory options, never process env, so one
 * Senly instance can host several isolated Slack apps. It is never persisted
 * or logged.
 */

/**
 * Minimal `fetch` contract the Slack client depends on, injectable for tests.
 *
 * STRUCTURAL: `json()` is the still-undecoded HTTP body, and Slack answers
 * HTTP 200 with either an `ok` result or an `{ok:false, error}` envelope, so
 * the client checks `ok` and parses the body at its own boundary.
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
