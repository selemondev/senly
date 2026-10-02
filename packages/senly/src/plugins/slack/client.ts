// Plain fetch because Slack needs form-encoded bodies and a per-call bot token; the token is never logged.
import { slackErrors } from "./errors";
import type {
	CreateSlackClientConfig,
	InviteToChannelResult,
	SlackClient,
	SlackFetch,
} from "./types";

const DEFAULT_API_BASE = "https://slack.com/api";

// Cap the detail so nothing unbounded lands in a log.
const summarize = (detail: string): string =>
	`slack api: ${detail.slice(0, 300)}`;

type SlackEnvelope = {
	ok: boolean;
	error?: string;
	invite_id?: string;
	// Slack sometimes nests the invite under `invite`.
	invite?: { id?: string };
};

export const createSlackClient = (
	config: CreateSlackClientConfig = {},
): SlackClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	// The platform `Response` structurally satisfies the `SlackFetch` seam.
	const doFetch: SlackFetch =
		config.fetchImpl ?? (fetch as unknown as SlackFetch);

	const inviteToChannel = async (input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult> => {
		const form = new URLSearchParams({
			channel: input.channel,
			// Slack takes a comma-separated `emails` list; one address is a one-element list.
			emails: input.email,
		});

		const response = await doFetch(`${apiBase}/conversations.inviteShared`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${input.botToken}`,
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: form.toString(),
		});

		// A non-2xx status is a transport failure with no usable envelope.
		if (!response.ok) {
			const body = await response.text();
			throw slackErrors.apiError({
				message: summarize(`${response.status}: ${body}`),
			});
		}

		// Slack answers 200 even on failure; the real outcome is in the JSON envelope.
		const data = (await response.json()) as SlackEnvelope;
		if (!data.ok) {
			throw slackErrors.inviteFailed({
				message: summarize(data.error ?? "unknown_error"),
			});
		}

		const inviteId = data.invite_id ?? data.invite?.id;
		if (!inviteId) {
			throw slackErrors.inviteFailed({
				message: summarize("ok:true but no invite_id returned"),
			});
		}

		return { inviteId };
	};

	return { inviteToChannel };
};
