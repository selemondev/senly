import { afterEach, expect, test, vi } from "vitest";

import { accepted, connected, timed } from "./client-fixture";
type Reply =
	| number
	| "hang"
	| "missing"
	| "network"
	| "badCredentials"
	| "badGrant"
	| "ok"
	| "error";
function oauth(
	sequence: Reply[] = [],
	fallback: Reply = "ok",
	expires = "3599",
) {
	const calls: { url: string; authorization: string | null }[] = [];
	const posts: (string | null)[] = [];
	const session = connected((url, init) => {
		const authorization = new Headers(init.headers).get("Authorization");
		if (init.method === "POST") {
			posts.push(authorization);
			return accepted();
		}
		calls.push({ url, authorization });
		const reply = sequence.shift() ?? fallback;
		if (reply === "hang")
			return new Promise<Response>((_resolve, reject) =>
				init.signal?.addEventListener("abort", () =>
					reject(init.signal?.reason),
				),
			);
		if (reply === "network") throw new TypeError("sensitive details");
		if (reply === "missing") return Response.json({ expires_in: "3599" });
		if (reply === "badCredentials" || reply === "badGrant")
			return Response.json(
				{
					errorCode: reply === "badGrant" ? "400.008.02" : "400.008.01",
					errorMessage: "Invalid Authentication passed",
				},
				{ status: 400 },
			);
		if (reply === "ok")
			return Response.json({
				access_token: "token-" + calls.length,
				expires_in: expires,
			});
		return Response.json(
			{
				errorCode: reply === 429 ? "429.001.01" : "500.003.1001",
				errorMessage: "server unavailable",
			},
			{ status: reply === "error" ? 200 : reply },
		);
	});
	return {
		...session,
		calls,
		posts,
		outcome: () => session.send().catch((error: Error) => error),
	};
}
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});
test("concurrent calls authenticate once, only OAuth gets Basic credentials and each POST gets Bearer", async () => {
	const { calls, posts, send } = oauth();
	await Promise.all([send(), send()]);
	expect(calls).toEqual([
		{
			url: "https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
			authorization:
				"Basic " +
				Buffer.from("test-consumer-key:test-consumer-secret").toString(
					"base64",
				),
		},
	]);
	expect(posts).toEqual(["Bearer token-1", "Bearer token-1"]);
});
test("a token Daraja issues for 599 seconds is not used after it expires", async () => {
	timed();
	const { posts, send } = oauth([], "ok", "599");
	await send();
	await vi.advanceTimersByTimeAsync(600000);
	await send();
	expect(posts).toEqual(["Bearer token-1", "Bearer token-2"]);
});
test.each(["badCredentials", "badGrant", 401] as const)(
	"OAuth refusal %s is never retried and stops requests for 30 seconds",
	async (reply) => {
		timed();
		const { calls, posts, send, unsent, outcome } = oauth([reply]);
		expect(unsent.has(await outcome())).toBe(true);
		await vi.advanceTimersByTimeAsync(29999);
		expect(unsent.has(await outcome())).toBe(true);
		expect(calls).toHaveLength(1);
		expect(posts).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(1);
		await send();
		expect(posts).toEqual(["Bearer token-2"]);
	},
);
test.each([
	{ failures: [500] },
	{ failures: [503, 503] },
	{ failures: ["network"] },
	{ failures: ["missing"] },
	{ failures: [429, "error"] },
] satisfies { failures: Reply[] }[])(
	"retries a temporary failure $failures before sending any payment",
	async ({ failures }) => {
		timed();
		const { calls, posts, outcome } = oauth([...failures]);
		const pending = outcome();
		await vi.advanceTimersByTimeAsync(999);
		expect(calls).toHaveLength(1);
		expect(posts).toHaveLength(0);
		await vi.advanceTimersByTimeAsync(6001);
		await pending;
		expect(posts).toEqual(["Bearer token-" + (failures.length + 1)]);
	},
);
test("a hung OAuth request is cancelled after five seconds before the next attempt", async () => {
	timed();
	const { calls, posts, outcome } = oauth(["hang"]);
	const pending = outcome();
	await vi.advanceTimersByTimeAsync(5999);
	expect(calls).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1);
	await pending;
	expect(posts).toEqual(["Bearer token-2"]);
});
test("four failed OAuth requests spaced 1, 2, 4 seconds apart mark the payment unsent and enter cooldown", async () => {
	timed();
	const { calls, posts, outcome, unsent } = oauth([503, 503, 503, 503]);
	const pending = outcome();
	await vi.advanceTimersByTimeAsync(0);
	for (const [count, delay] of [
		[1, 1000],
		[2, 2000],
		[3, 4000],
	] as const) {
		await vi.advanceTimersByTimeAsync(delay - 1);
		expect(calls).toHaveLength(count);
		await vi.advanceTimersByTimeAsync(1);
		expect(calls).toHaveLength(count + 1);
	}
	expect(unsent.has(await pending)).toBe(true);
	await vi.advanceTimersByTimeAsync(29999);
	expect(unsent.has(await outcome())).toBe(true);
	expect(calls).toHaveLength(4);
	expect(posts).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	await outcome();
	expect(posts).toEqual(["Bearer token-5"]);
});
test("a failed refresh shares the valid token across concurrent callers until cooldown ends", async () => {
	timed();
	const { calls, posts, send, outcome } = oauth(["ok", 503, 503, 503, 503]);
	await send();
	await vi.advanceTimersByTimeAsync(3060000);
	const both = Promise.all([outcome(), outcome()]);
	await vi.advanceTimersByTimeAsync(7000);
	await both;
	await vi.advanceTimersByTimeAsync(29000);
	await outcome();
	expect(calls).toHaveLength(5);
	expect(posts).toEqual(Array(4).fill("Bearer token-1"));
	await vi.advanceTimersByTimeAsync(1000);
	await send();
	expect(posts.at(-1)).toBe("Bearer token-6");
});
test.each([3569000, 3600000])(
	"a failed refresh cannot fall back to the last minute of a token or past expiry at %ims",
	async (ms) => {
		timed();
		const { calls, posts, send, outcome, unsent } = oauth(["ok"], 503);
		await send();
		await vi.advanceTimersByTimeAsync(ms);
		const pending = outcome();
		await vi.advanceTimersByTimeAsync(7000);
		expect(unsent.has(await pending)).toBe(true);
		expect(calls).toHaveLength(5);
		expect(posts).toEqual(["Bearer token-1"]);
	},
);

test("a revoked consumer credential cannot reuse a token cached before the refusal", async () => {
	timed();
	const { calls, posts, send, outcome, unsent } = oauth([
		"ok",
		"badCredentials",
	]);
	await send();
	await vi.advanceTimersByTimeAsync(3060000);
	expect(unsent.has(await outcome())).toBe(true);
	expect(unsent.has(await outcome())).toBe(true);
	expect(posts).toEqual(["Bearer token-1"]);
	expect(calls).toHaveLength(2);
});
