import * as z from "zod";

import { realClock } from "@/core/context/clock";
import { retryUsageAlert } from "@/core/plugins";
import { parseRetryAfter } from "@/core/utils/retry-after";

import { slackErrors } from "./errors";
import type {
	CreateSlackClientConfig,
	InviteToChannelResult,
	SlackClient,
	SlackFetch,
} from "./types";

const DEFAULT_API_BASE = "https://slack.com/api";

export const slackUserId = z.string().regex(/^[UW][A-Z0-9]+$/);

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
): Required<SlackClient> => {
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
			throw slackErrors.apiError({
				message: summarize("ok:true but no invite_id returned"),
			});
		}

		return { inviteId };
	};

	const sendDirectMessage: Required<SlackClient>["sendDirectMessage"] = async ({
		botToken,
		userId,
		text,
		signal,
	}) => {
		signal.throwIfAborted();
		if (!slackUserId.safeParse(userId).success) throw slackErrors.apiError();
		const response = await doFetch(`${apiBase}/chat.postMessage`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${botToken}`,
				"Content-Type": "application/json",
			},
			signal,
			redirect: "error",
			body: JSON.stringify({
				channel: userId,
				text: text
					.replaceAll("&", "&amp;")
					.replaceAll("<", "&lt;")
					.replaceAll(">", "&gt;"),
				mrkdwn: false,
				parse: "none",
				unfurl_links: false,
				unfurl_media: false,
			}),
		}).catch(() => {
			throw slackErrors.apiError();
		});
		const rateLimited = () =>
			retryUsageAlert(
				parseRetryAfter(
					response.headers?.get("retry-after") ?? null,
					realClock.now(),
				) ?? undefined,
			);
		if (!response.ok) {
			await response.body?.cancel().catch(() => {});
			if (response.status === 429) throw rateLimited();
			throw slackErrors.apiError();
		}
		const result = slackEnvelopeSchema.safeParse(
			await response.json().catch(() => null),
		);
		if (!result.success) throw slackErrors.apiError();
		if (!result.data.ok) {
			if (
				result.data.error === "ratelimited" ||
				result.data.error === "rate_limited"
			)
				throw rateLimited();
			throw slackErrors.apiError();
		}
	};

	return { inviteToChannel, sendDirectMessage };
};
