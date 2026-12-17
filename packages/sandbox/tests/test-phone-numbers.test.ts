import { afterEach, describe, expect, it } from "vitest";

import { createHarness, stkPushBody } from "./harness";

let harness: ReturnType<typeof createHarness>;

afterEach(() => harness.sandbox.close());

const resultOf = async (checkoutRequestId: string) => {
	const response = await harness.query(checkoutRequestId);
	const body = await response.json();
	return response.status === 200
		? { ResultCode: body.ResultCode, ResultDesc: body.ResultDesc }
		: { status: response.status, errorCode: body.errorCode };
};

const callbackCodes = () =>
	harness.delivered.map(
		(callback) => callback.body.Body.stkCallback.ResultCode,
	);

describe("test phone numbers", () => {
	it.each([
		["254708000001", "0", "The service request is processed successfully.", 1],
		[
			"254708000002",
			"1",
			"The balance is insufficient for the transaction.",
			1,
		],
		["254708000003", "1037", "DS timeout user cannot be reached", 1],
		["254708000004", "1032", "Request cancelled by user", 1],
		["254708000005", "2001", "The initiator information is invalid.", 1],
		[
			"254708000006",
			"1001",
			"Unable to lock subscriber, a transaction is already in process for the current subscriber",
			1,
		],
		["254708000007", "1019", "Transaction has expired", 1],
		[
			"254708000008",
			"1025",
			"An error occurred while sending a push request",
			1,
		],
		["254708000010", "0", "The service request is processed successfully.", 2],
		["254708000011", "0", "The service request is processed successfully.", 0],
	])(
		"%s settles at once with ResultCode %s and sends the callback %i time(s)",
		async (phone, resultCode, resultDesc, callbacks) => {
			harness = createHarness();
			const checkoutRequestId = await harness.push(phone);
			await harness.sandbox.callbacksSettled();

			expect(await resultOf(checkoutRequestId)).toEqual({
				ResultCode: resultCode,
				ResultDesc: resultDesc,
			});
			expect(callbackCodes()).toEqual(
				Array.from({ length: callbacks }, () => Number(resultCode)),
			);
		},
	);

	it("254708000009 stays pending for 30 seconds, then pays", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000009");

		harness.advance(29_999);
		expect(await resultOf(checkoutRequestId)).toEqual({
			status: 500,
			errorCode: "500.001.1001",
		});
		expect(harness.delivered).toEqual([]);

		harness.advance(1);
		expect(await resultOf(checkoutRequestId)).toMatchObject({
			ResultCode: "0",
		});
		await harness.sandbox.callbacksSettled();
		expect(callbackCodes()).toEqual([0]);
	});

	it("254708000000 waits for the customer and times out with 1037 after 60 seconds", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000000");

		harness.advance(59_999);
		expect(await resultOf(checkoutRequestId)).toEqual({
			status: 500,
			errorCode: "500.001.1001",
		});

		harness.advance(1);
		expect(await resultOf(checkoutRequestId)).toMatchObject({
			ResultCode: "1037",
		});
		await harness.sandbox.callbacksSettled();
		expect(callbackCodes()).toEqual([1037]);
	});

	it("pays any other number after the default delay", async () => {
		harness = createHarness({ callbackDelayMs: 3000 });
		const checkoutRequestId = await harness.push("254712345678");

		harness.advance(2999);
		expect(await resultOf(checkoutRequestId)).toMatchObject({ status: 500 });
		harness.advance(1);
		expect(await resultOf(checkoutRequestId)).toMatchObject({
			ResultCode: "0",
		});
	});

	it("lets the X-Sandbox-Scenario header override the phone number", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000001", {
			"X-Sandbox-Scenario": "wrong_pin",
		});

		expect(await resultOf(checkoutRequestId)).toMatchObject({
			ResultCode: "2001",
		});
	});

	it("refuses an unknown X-Sandbox-Scenario and logs why", async () => {
		harness = createHarness();
		const response = await harness.daraja(
			"/mpesa/stkpush/v1/processrequest",
			stkPushBody("254708000001"),
			{ "X-Sandbox-Scenario": "teapot" },
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			errorCode: "400.002.02",
			errorMessage: "Bad Request - Invalid X-Sandbox-Scenario",
		});
		const log = await (await harness.call("GET", "/sandbox/requests")).json();
		expect(log.requests.at(-1)).toMatchObject({
			status: 400,
			reason: expect.stringContaining('Unknown scenario "teapot"'),
		});
	});
});
