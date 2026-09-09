/**
 * Slack HTTP client coverage. The transport is a hand-built `SlackFetch` that
 * records every request and replays a scripted response, so we assert the exact
 * URL/method/headers/body Slack receives — and the HTTP-200-but-`ok:false`
 * failure semantics of the Web API — with no network.
 */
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

		const [call] = calls;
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
