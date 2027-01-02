/** STRUCTURAL: Slack answers 200 with either a result or an `{ok:false}` envelope, so `json()` stays undecoded. */
export type SlackFetch = (
	url: string,
	init?: {
		method?: string;
		signal?: AbortSignal;
		redirect?: "error";
		headers?: Record<string, string>;
		body?: string;
	},
) => Promise<{
	status: number;
	headers?: Pick<Headers, "get">;
	body?: Pick<ReadableStream, "cancel"> | null;
	ok: boolean;
	text: () => Promise<string>;
	json: () => Promise<unknown>;
}>;

export type CreateSlackClientConfig = {
	apiBase?: string;
	fetchImpl?: SlackFetch;
};

export type InviteToChannelResult = {
	inviteId: string;
};

export type SlackClient = {
	sendDirectMessage?(input: {
		userId: string;
		botToken: string;
		text: string;
		idempotencyKey: string;
		signal: AbortSignal;
	}): Promise<void>;
	/** Invites an external email via Slack Connect; implementations MUST check `ok`, since Slack returns 200 on failure. */
	inviteToChannel(input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult>;
};

export type SlackPluginOptions = {
	/** Bot token for the merchant's Slack app; needs the `conversations.inviteShared` scope and membership in the target channel. */
	botToken: string;
	client?: SlackClient;
	resolveUserId?: (input: {
		customerId: string;
		signal: AbortSignal;
	}) => string | null | Promise<string | null>;
};

export type SlackJobPayload = {
	benefitGrantId: string;
	benefitId: string;
	customerId: string;
};
