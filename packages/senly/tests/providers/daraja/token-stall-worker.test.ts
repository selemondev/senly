import { afterEach, expect, test, vi } from "vitest";

import { timed } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test("concurrent payment and refund workers share one stalled OAuth sequence and neither dispatches money", async () => {
	timed();
	const requests: string[] = [];
	const { prompt, reverse } = await connectDaraja((url) => {
		requests.push(url);
		return new Promise<Response>((resolve) =>
			setTimeout(() => resolve(token("late")), 31_000),
		);
	});
	const pending = Promise.all([prompt("pi_1"), reverse()]);
	await vi.advanceTimersByTimeAsync(27_000);
	expect(await pending).toEqual([
		{ type: "not_sent", reason: "request_not_sent" },
		{ type: "not_sent", reason: "request_not_sent" },
	]);
	await vi.advanceTimersByTimeAsync(31_000);
	expect(requests).toEqual(
		Array(4).fill(
			"https://sandbox.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials",
		),
	);
});

test.each(["collect", "refund"] as const)(
	"an unresponsive %s after OAuth leaves one uncertain request without replay",
	async (operation) => {
		timed();
		const posts: string[] = [];
		const { prompt, reverse } = await connectDaraja((url, init) => {
			if (init.method === "GET") return token();
			posts.push(new URL(url).pathname);
			return new Promise<Response>(() => {});
		});
		const pending = operation === "collect" ? prompt("pi_1") : reverse();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(await pending).toEqual({ type: "outcome_unknown" });
		expect(posts).toEqual([
			operation === "collect"
				? "/mpesa/stkpush/v1/processrequest"
				: "/mpesa/reversal/v1/request",
		]);
	},
);
