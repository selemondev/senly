import { afterEach, expect, test, vi } from "vitest";

import { timed } from "./client-fixture";
import { connectDaraja, token } from "./token-provider-fixture";

const notSent = { kind: "not_sent", reason: "request_not_sent" };

async function queuedPrompts() {
	timed();
	let requests = 0;
	const posts: string[] = [];
	const { prompt } = await connectDaraja((_url, init) => {
		if (init.method === "GET") {
			requests++;
			return requests === 1
				? Response.json(
						{
							errorCode: "400.008.01",
							errorMessage: "Invalid Authentication passed",
						},
						{ status: 400 },
					)
				: token("fresh");
		}
		posts.push(JSON.parse(String(init.body)).AccountReference);
		return Response.json({
			MerchantRequestID: "mr_" + posts.length,
			CheckoutRequestID: "ws_CO_" + posts.length,
			ResponseCode: "0",
		});
	});
	return { prompt, posts, requests: () => requests };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test("four queued payments share one OAuth refusal and all remain unsent", async () => {
	const { requests, posts, prompt } = await queuedPrompts();
	for (const reference of ["pi1", "pi2", "pi3", "pi4"]) {
		await expect(prompt(reference)).resolves.toEqual(notSent);
	}
	expect(requests()).toBe(1);
	expect(posts).toEqual([]);
});

test("the first two retries after 30 seconds share one fresh token and get distinct prompt IDs", async () => {
	const { requests, posts, prompt } = await queuedPrompts();
	await expect(prompt("pi1")).resolves.toEqual(notSent);
	await vi.advanceTimersByTimeAsync(29_999);
	await expect(prompt("pi2")).resolves.toEqual(notSent);
	expect(requests()).toBe(1);
	expect(posts).toEqual([]);
	await vi.advanceTimersByTimeAsync(1);
	const retried = await Promise.all([prompt("pi1"), prompt("pi2")]);
	expect(requests()).toBe(2);
	expect(posts).toEqual(["pi1", "pi2"]);
	expect(retried).toMatchObject([
		{ kind: "started", providerReference: "ws_CO_1" },
		{ kind: "started", providerReference: "ws_CO_2" },
	]);
});
