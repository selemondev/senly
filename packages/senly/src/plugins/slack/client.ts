/**
 * Injectable HTTP client for the Slack Web API.
 *
 * Mirrors `plugins/discord/client.ts`: a factory returning a bag of async
 * methods over an injectable transport so tests drive every branch without a
 * network. The transport is a plain injectable `fetch` (defaulting to the
 * platform `fetch`) because Slack needs form-encoded bodies and a per-call
 * `Authorization: Bearer <bot token>`.
 *
 * IMPORTANT: the Slack Web API returns HTTP 200 even on failure, carrying the
 * real outcome in a JSON `{ok:false, error:"..."}` envelope. We therefore check
 * the `ok` field, not just the HTTP status.
 *
 * SECURITY: the bot token flows through this module but is NEVER logged. Errors
 * surface Slack's status/`error` code only — never the token.
 */
import { slackErrors } from "./errors";
import type {
	CreateSlackClientConfig,
	InviteToChannelResult,
	SlackClient,
	SlackFetch,
} from "./types";

const DEFAULT_API_BASE = "https://slack.com/api";

// Trim a Slack diagnostic to a short, token-free string. Slack's `error` codes
// (e.g. `channel_not_found`, `not_in_channel`) describe the failure and never
// echo our secrets, but we still cap length so nothing unbounded lands in a log.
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
	// The platform `fetch` returns a `Response`, which structurally satisfies
	// `SlackFetch`; the cast documents that narrowing.
	const doFetch: SlackFetch =
		config.fetchImpl ?? (fetch as unknown as SlackFetch);

	const inviteToChannel = async (input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult> => {
		const form = new URLSearchParams({
			channel: input.channel,
			// Slack accepts a comma-separated `emails` list for shared invites; a
			// single address is just a one-element list.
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

		// Transport-level failure (5xx, network gateway, etc.): no usable envelope.
		if (!response.ok) {
			const body = await response.text();
			throw slackErrors.apiError({
				message: summarize(`${response.status}: ${body}`),
			});
		}

		// HTTP 200 but the real outcome lives in the JSON envelope.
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
