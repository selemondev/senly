import { afterEach, describe, expect, it } from "vitest";

import { createHarness, stkPushBody } from "./harness";

let harness: ReturnType<typeof createHarness>;

afterEach(() => harness.sandbox.close());

describe("OAuth", () => {
	it("issues a token that lasts 3599 seconds", async () => {
		harness = createHarness();
		const response = await harness.call(
			"GET",
			"/oauth/v1/generate?grant_type=client_credentials",
			{ headers: { authorization: `Basic ${btoa("any:pair")}` } },
		);
		const body = await response.json();

		expect(body).toEqual({
			access_token: expect.any(String),
			expires_in: "3599",
		});
		const accepted = await harness.call(
			"POST",
			"/mpesa/stkpush/v1/processrequest",
			{
				body: JSON.stringify(stkPushBody("254708000001")),
				headers: { authorization: `Bearer ${body.access_token}` },
			},
		);
		expect(accepted.status).toBe(200);

		harness.advance(3_599_000);
		const expired = await harness.call(
			"POST",
			"/mpesa/stkpush/v1/processrequest",
			{
				body: JSON.stringify(stkPushBody("254708000001")),
				headers: { authorization: `Bearer ${body.access_token}` },
			},
		);
		expect(expired.status).toBe(404);
		expect(await expired.json()).toMatchObject({
			errorCode: "404.001.03",
			errorMessage: "Invalid Access Token",
		});
	});

	it.each([
		[
			"no credentials",
			"/oauth/v1/generate?grant_type=client_credentials",
			{},
			"400.008.01",
		],
		[
			"a key with no secret",
			"/oauth/v1/generate?grant_type=client_credentials",
			{ authorization: `Basic ${btoa("key:")}` },
			"400.008.01",
		],
		[
			"another grant type",
			"/oauth/v1/generate?grant_type=password",
			{ authorization: `Basic ${btoa("key:secret")}` },
			"400.008.02",
		],
	])("refuses %s", async (_name, path, headers, errorCode) => {
		harness = createHarness();
		const response = await harness.call("GET", path, { headers });

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ errorCode });
	});

	it("refuses an API call without a token", async () => {
		harness = createHarness();
		const response = await harness.call(
			"POST",
			"/mpesa/stkpush/v1/processrequest",
			{
				body: JSON.stringify(stkPushBody("254708000001")),
			},
		);

		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ errorCode: "404.001.03" });
	});
});

describe("STK push validation", () => {
	it.each([
		["Amount", { Amount: 0 }],
		["Amount", { Amount: 1.5 }],
		["PhoneNumber", { PhoneNumber: 254308000001 }],
		["PartyA", { PartyA: 2547 }],
		["CallBackURL", { CallBackURL: "merchant.example/stk" }],
		["Timestamp", { Timestamp: "2026-12-08" }],
		["CallBackURL", { CallBackURL: 7 }],
	])("answers 400.002.02 Invalid %s", async (field, change) => {
		harness = createHarness();
		const response = await harness.daraja("/mpesa/stkpush/v1/processrequest", {
			...stkPushBody("254708000001"),
			...change,
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			errorCode: "400.002.02",
			errorMessage: `Bad Request - Invalid ${field}`,
		});
	});

	it("accepts numbers sent as strings", async () => {
		harness = createHarness();
		const response = await harness.daraja("/mpesa/stkpush/v1/processrequest", {
			...stkPushBody("254708000001", "10"),
			BusinessShortCode: "174379",
			PhoneNumber: "254708000001",
		});

		expect(response.status).toBe(200);
	});

	it("answers Wrong credentials when the password does not use the passkey", async () => {
		harness = createHarness();
		const response = await harness.daraja("/mpesa/stkpush/v1/processrequest", {
			...stkPushBody("254708000001"),
			Password: btoa("174379wrong-passkey20261208100000"),
		});

		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			errorCode: "500.001.1001",
			errorMessage: "Wrong credentials",
		});
	});

	it("answers 400.002.05 to a body that is not JSON", async () => {
		harness = createHarness();
		const response = await harness.call(
			"POST",
			"/mpesa/stkpush/v1/processrequest",
			{
				body: "{not json",
				headers: { authorization: `Bearer ${await harness.token()}` },
			},
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ errorCode: "400.002.05" });
	});

	it("answers 400.002.02 to a query for an unknown CheckoutRequestID", async () => {
		harness = createHarness();
		const response = await harness.query("ws_CO_081220261014374708374149");

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			errorMessage: "Bad Request - Invalid CheckoutRequestID",
		});
	});

	it("keeps the amount in KES minor units", async () => {
		harness = createHarness();
		const response = await harness.daraja(
			"/mpesa/stkpush/v1/processrequest",
			stkPushBody("254708000000", 250),
		);
		const { CheckoutRequestID } = await response.json();

		const prompt = await (
			await harness.call("GET", `/sandbox/prompts/${CheckoutRequestID}`)
		).json();
		expect(prompt.amount).toEqual({ minorUnits: 25_000, currency: "KES" });
	});
});
