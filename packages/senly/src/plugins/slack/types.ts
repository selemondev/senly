// The bot token comes from the factory options, never process env, so one instance can host several Slack apps.

/** Minimal `fetch` the client needs. STRUCTURAL: Slack answers 200 with either a result or an `{ok:false}` envelope, so `json()` stays undecoded. */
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
	/** Invites an external email via Slack Connect; implementations MUST check `ok`, since Slack returns 200 on failure. */
	inviteToChannel(input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult>;
};

export type SlackPluginOptions = {
	/** Token for the merchant's Slack app; needs the `conversations.inviteShared` scope and membership in the target channel. Never stored or logged. */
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
