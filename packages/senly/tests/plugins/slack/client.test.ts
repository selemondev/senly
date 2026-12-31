import { describe, expect, it } from "vitest";

import { createSlackClient } from "@/core/plugins/slack/client";
import type { SlackFetch } from "@/core/plugins/slack/types";

type RecordedRequest = {
	url: string;
	method?: string;
	headers?: Record<string, string>;
	body?: string;
};

const makeFetch = (
	responder: (req: RecordedRequest) => {
		status: number;
		body?: unknown;
		text?: string;
	},
) => {
	const calls: RecordedRequest[] = [];
	const fetchImpl: SlackFetch = async (url, init) => {
		const req: RecordedRequest = { url, ...init };
		calls.push(req);
		const { status, body, text } = responder(req);
		return {
			status,
			ok: status >= 200 && status < 300,
			text: async () => text ?? (body ? JSON.stringify(body) : ""),
			json: async () => body,
		};
	};
	return { fetchImpl, calls };
};

describe("createSlackClient.inviteToChannel", () => {
	it("POSTs a form-encoded invite with Bearer auth and returns the invite id on ok:true", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: { ok: true, invite_id: "I01234567" },
		}));
		const client = createSlackClient({ fetchImpl });

		const result = await client.inviteToChannel({
			channel: "C0AABBCC",
			email: "ada@example.com",
			botToken: "xoxb-bot-token",
		});

		expect(result.inviteId).toBe("I01234567");

		const call = calls[0];

		if (!call) throw new Error("No request was recorded");
		expect(call.url).toBe("https://slack.com/api/conversations.inviteShared");
		expect(call.method).toBe("POST");
		expect(call.headers?.Authorization).toBe("Bearer xoxb-bot-token");
		expect(call.headers?.["Content-Type"]).toBe(
			"application/x-www-form-urlencoded",
		);
		const params = new URLSearchParams(call.body);
		expect(params.get("channel")).toBe("C0AABBCC");
		expect(params.get("emails")).toBe("ada@example.com");
	});

	it("throws SLACK_INVITE_FAILED on an HTTP 200 with ok:false", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 200,
			body: { ok: false, error: "channel_not_found" },
		}));
		const client = createSlackClient({ fetchImpl });

		await expect(
			client.inviteToChannel({
				channel: "C0BAD",
				email: "ada@example.com",
				botToken: "xoxb-bot-token",
			}),
		).rejects.toMatchObject({ code: "SLACK_INVITE_FAILED" });
	});

	it("throws SLACK_API_ERROR on a non-2xx", async () => {
		const { fetchImpl } = makeFetch(() => ({
			status: 500,
			text: "Internal Server Error",
		}));
		const client = createSlackClient({ fetchImpl });

		await expect(
			client.inviteToChannel({
				channel: "C0AABBCC",
				email: "ada@example.com",
				botToken: "xoxb-bot-token",
			}),
		).rejects.toMatchObject({ code: "SLACK_API_ERROR" });
	});
});

describe("createSlackClient.sendDirectMessage", () => {
	const message = {
		userId: "U01234567",
		botToken: "xoxb-token",
		text: "Traffic & <!channel>: 8 of 10 units used.",
		idempotencyKey: "threshold-80",
		signal: new AbortController().signal,
	};

	it("posts as a bot to a user and disables mentions, formatting and previews", async () => {
		const { fetchImpl, calls } = makeFetch(() => ({
			status: 200,
			body: { ok: true },
		}));
		const client = createSlackClient({ fetchImpl });
		await client.sendDirectMessage(message);
		expect(calls).toMatchObject([
			{
				url: "https://slack.com/api/chat.postMessage",
				method: "POST",
				headers: { Authorization: "Bearer xoxb-token" },
				redirect: "error",
			},
		]);
		expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
			channel: "U01234567",
			text: "Traffic &amp; &lt;!channel&gt;: 8 of 10 units used.",
			mrkdwn: false,
			parse: "none",
			unfurl_links: false,
			unfurl_media: false,
		});
	});

	it.each([
		[429, "too_many_requests"],
		[200, "rate_limited"],
		[200, "ratelimited"],
	] as const)(
		"honors Retry-After for HTTP %i and %s",
		async (status, error) => {
			const client = createSlackClient({
				fetchImpl: async () =>
					Response.json(
						{ ok: false, error },
						{
							status,
							headers: { "Retry-After": "7" },
						},
					),
			});
			await expect(client.sendDirectMessage(message)).rejects.toMatchObject({
				retryAfterMs: 7000,
			});
		},
	);

	it("keeps Slack error details private and does not retry uncertain submissions", async () => {
		for (const fetchImpl of [
			async () => Response.json({ ok: false, error: "sensitive reason" }),
			async () => new Response("sensitive reason"),
			async () => {
				throw new Error("sensitive reason");
			},
		]) {
			await expect(
				createSlackClient({ fetchImpl }).sendDirectMessage(message),
			).rejects.toMatchObject({
				code: "SLACK_API_ERROR",
				message: expect.not.stringContaining("sensitive reason"),
			});
		}
	});
});
