import { afterEach, describe, expect, it } from "vitest";

import { createHarness } from "./harness";

let harness: ReturnType<typeof createHarness>;

afterEach(() => harness.sandbox.close());

const pendingIds = async (): Promise<string[]> => {
	const { prompts } = await (
		await harness.call("GET", "/sandbox/prompts")
	).json();
	return prompts.map(
		(prompt: { checkoutRequestId: string }) => prompt.checkoutRequestId,
	);
};

describe("control API", () => {
	it.each([
		["approve", "completed", 0],
		["cancel", "cancelled", 1032],
		["wrong-pin", "failed", 2001],
		["timeout", "timed_out", 1037],
	])(
		"%s settles an interactive prompt as %s and sends ResultCode %i at once",
		async (action, status, code) => {
			harness = createHarness();
			const checkoutRequestId = await harness.push("254708000000");
			expect(await pendingIds()).toEqual([checkoutRequestId]);

			const response = await harness.call(
				"POST",
				`/sandbox/prompts/${checkoutRequestId}/${action}`,
			);
			await harness.sandbox.callbacksSettled();

			expect(response.status).toBe(200);
			expect(await response.json()).toMatchObject({
				status,
				result: { code },
			});
			expect(await pendingIds()).toEqual([]);
			expect(
				harness.delivered.map(
					(callback) => callback.body.Body.stkCallback.ResultCode,
				),
			).toEqual([code]);
			const query = await (await harness.query(checkoutRequestId)).json();
			expect(query.ResultCode).toBe(String(code));
		},
	);

	it("approves a prompt that would otherwise wait for the default delay", async () => {
		harness = createHarness({ callbackDelayMs: 3000 });
		const checkoutRequestId = await harness.push("254712345678");

		await harness.call("POST", `/sandbox/prompts/${checkoutRequestId}/cancel`);

		harness.advance(5000);
		const query = await (await harness.query(checkoutRequestId)).json();
		expect(query.ResultCode).toBe("1032");
	});

	it("refuses a second action on a settled prompt and an unknown prompt", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000000");
		await harness.call("POST", `/sandbox/prompts/${checkoutRequestId}/approve`);

		const again = await harness.call(
			"POST",
			`/sandbox/prompts/${checkoutRequestId}/cancel`,
		);
		const unknown = await harness.call(
			"POST",
			"/sandbox/prompts/ws_CO_nope/approve",
		);

		expect(again.status).toBe(409);
		expect(await again.json()).toEqual({
			error: "The prompt is already completed.",
		});
		expect(unknown.status).toBe(404);
	});

	it("reset forgets prompts, callbacks and the request log", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000001");
		await harness.sandbox.callbacksSettled();

		const reset = await harness.call("POST", "/sandbox/reset");

		expect(reset.status).toBe(204);
		expect((await harness.query(checkoutRequestId)).status).toBe(400);
		expect(
			(await (await harness.call("GET", "/sandbox/callbacks")).json())
				.callbacks,
		).toEqual([]);
	});
});

describe("callback delivery", () => {
	it("retries a callback the merchant refuses and records each attempt", async () => {
		const statuses = [503, 500, 200];
		harness = createHarness({
			callbackRetryDelaysMs: [0, 0, 0],
			deliver: async () =>
				new Response(null, { status: statuses.shift() ?? 200 }),
		});
		await harness.push("254708000001");
		await harness.sandbox.callbacksSettled();

		const { callbacks } = await (
			await harness.call("GET", "/sandbox/callbacks")
		).json();
		expect(callbacks).toMatchObject([
			{
				state: "delivered",
				attempts: [
					{ status: 503, error: "HTTP 503" },
					{ status: 500, error: "HTTP 500" },
					{ status: 200, error: null },
				],
			},
		]);
	});

	it("gives up after the last retry and keeps the network error", async () => {
		harness = createHarness({
			callbackRetryDelaysMs: [0],
			deliver: async () => {
				throw new TypeError("connect ECONNREFUSED 127.0.0.1:3000");
			},
		});
		await harness.push("254708000001");
		await harness.sandbox.callbacksSettled();

		const { callbacks } = await (
			await harness.call("GET", "/sandbox/callbacks")
		).json();
		expect(callbacks).toMatchObject([
			{
				state: "failed",
				attempts: [
					{ status: null, error: "connect ECONNREFUSED 127.0.0.1:3000" },
					{ status: null, error: "connect ECONNREFUSED 127.0.0.1:3000" },
				],
			},
		]);
	});

	it("records a lost callback as dropped", async () => {
		harness = createHarness();
		await harness.push("254708000011");
		await harness.sandbox.callbacksSettled();

		const { callbacks } = await (
			await harness.call("GET", "/sandbox/callbacks")
		).json();
		expect(callbacks).toMatchObject([{ state: "dropped", attempts: [] }]);
		expect(harness.delivered).toEqual([]);
	});
});
