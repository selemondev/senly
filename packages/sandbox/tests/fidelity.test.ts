import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { createHarness, PASSWORD } from "./harness";

interface RecordedRequest {
	label: string;
	path: string;
	status: number;
	request: { CheckoutRequestID?: string };
	response: string;
}

interface RecordedCallback {
	path: string;
	headers: Record<string, string>;
}

const lines = (name: string) =>
	readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "");

const recordedRequests: RecordedRequest[] = lines("requests.jsonl").map(
	(line) => JSON.parse(line),
);
const recordedCallbacks: RecordedCallback[] = lines("callbacks.jsonl").map(
	(line) => JSON.parse(line),
);

const recorded = (label: string) => {
	const found = recordedRequests.find((entry) => entry.label === label);
	if (found === undefined) throw new Error(`No recorded ${label} request.`);
	return {
		status: found.status,
		request: found.request,
		body: JSON.parse(found.response),
	};
};

const keysOf = (body: Record<string, string>) => Object.keys(body).sort();

const CHECKOUT_REQUEST_ID = /^ws_CO_\d{14}\d\d{9}$/;
const MERCHANT_REQUEST_ID =
	/^[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\d{7}$/;

let harness: ReturnType<typeof createHarness>;

afterEach(() => harness.sandbox.close());

describe("fidelity with the recorded Safaricom sandbox", () => {
	it("answers an STK push with the keys, codes and id formats Safaricom sends", async () => {
		const live = recorded("stk:push");
		harness = createHarness();

		const response = await harness.daraja("/mpesa/stkpush/v1/processrequest", {
			BusinessShortCode: 174379,
			Password: PASSWORD,
			Timestamp: "20261208100000",
			TransactionType: "CustomerPayBillOnline",
			Amount: 1,
			PartyA: 254708374149,
			PartyB: 174379,
			PhoneNumber: 254708374149,
			CallBackURL: "https://merchant.example/stk",
			AccountReference: "SENLY",
			TransactionDesc: "Senly check",
		});
		const body = await response.json();

		expect(response.status).toBe(live.status);
		expect(keysOf(body)).toEqual(keysOf(live.body));
		expect(live.body.CheckoutRequestID).toMatch(CHECKOUT_REQUEST_ID);
		expect(body.CheckoutRequestID).toMatch(CHECKOUT_REQUEST_ID);
		expect(body.CheckoutRequestID.endsWith("708374149")).toBe(true);
		expect(live.body.MerchantRequestID).toMatch(MERCHANT_REQUEST_ID);
		expect(body.MerchantRequestID).toMatch(MERCHANT_REQUEST_ID);
		expect({
			ResponseCode: body.ResponseCode,
			ResponseDescription: body.ResponseDescription,
			CustomerMessage: body.CustomerMessage,
		}).toEqual({
			ResponseCode: live.body.ResponseCode,
			ResponseDescription: live.body.ResponseDescription,
			CustomerMessage: live.body.CustomerMessage,
		});
	});

	it("answers a query for a pending prompt the way Safaricom does", async () => {
		const live = recorded("stk:query");
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000000");

		const response = await harness.query(checkoutRequestId);

		expect(response.status).toBe(live.status);
		expect(await response.json()).toEqual({
			requestId: checkoutRequestId,
			errorCode: live.body.errorCode,
			errorMessage: live.body.errorMessage,
		});
		expect(live.body.requestId).toBe(live.request.CheckoutRequestID);
	});

	it("sends callbacks from the address Safaricom's callbacks carried", async () => {
		const liveAddresses = new Set(
			recordedCallbacks.flatMap((callback) =>
				callback.path.startsWith("/result/")
					? [callback.headers["x-forwarded-for"]]
					: [],
			),
		);
		harness = createHarness();
		await harness.push("254708000001");
		await harness.sandbox.callbacksSettled();

		expect(harness.delivered.map((callback) => callback.forwardedFor)).toEqual([
			...liveAddresses,
		]);
	});

	it("sends the STK callback body Daraja documents", async () => {
		harness = createHarness();
		const checkoutRequestId = await harness.push("254708000001");
		await harness.sandbox.callbacksSettled();

		expect(harness.delivered).toEqual([
			{
				url: "https://merchant.example/stk",
				forwardedFor: "196.201.214.200",
				body: {
					Body: {
						stkCallback: {
							MerchantRequestID: expect.stringMatching(MERCHANT_REQUEST_ID),
							CheckoutRequestID: checkoutRequestId,
							ResultCode: 0,
							ResultDesc: "The service request is processed successfully.",
							CallbackMetadata: {
								Item: [
									{ Name: "Amount", Value: 1 },
									{
										Name: "MpesaReceiptNumber",
										Value: expect.stringMatching(/^UL8[A-Z0-9]{7}$/),
									},
									{ Name: "TransactionDate", Value: 20261208100000 },
									{ Name: "PhoneNumber", Value: 254708000001 },
								],
							},
						},
					},
				},
			},
		]);
	});
});
