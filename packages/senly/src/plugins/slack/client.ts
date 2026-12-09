import * as z from "zod";

import { slackErrors } from "./errors";
import type {
	CreateSlackClientConfig,
	InviteToChannelResult,
	SlackClient,
	SlackFetch,
} from "./types";

const DEFAULT_API_BASE = "https://slack.com/api";

const summarize = (detail: string): string =>
	`slack api: ${detail.slice(0, 300)}`;

const slackEnvelopeSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
	invite_id: z.string().optional(),
	invite: z.object({ id: z.string().optional() }).optional(),
});

export const createSlackClient = (
	config: CreateSlackClientConfig = {},
): SlackClient => {
	const apiBase = config.apiBase ?? DEFAULT_API_BASE;
	const doFetch: SlackFetch =
		config.fetchImpl ?? ((url, init) => fetch(url, init));

	const inviteToChannel = async (input: {
		channel: string;
		email: string;
		botToken: string;
	}): Promise<InviteToChannelResult> => {
		const form = new URLSearchParams({
			channel: input.channel,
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

		if (!response.ok) {
			const body = await response.text();
			throw slackErrors.apiError({
				message: summarize(`${response.status}: ${body}`),
			});
		}

		const data = slackEnvelopeSchema.parse(await response.json());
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
