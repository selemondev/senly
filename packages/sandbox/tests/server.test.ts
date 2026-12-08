import { afterEach, describe, expect, it } from "vitest";

import { type SandboxServer, serve } from "../src/server";
import { PASSWORD, stkPushBody } from "./harness";

let server: SandboxServer;

afterEach(() => server.close());

describe("HTTP server", () => {
	it("serves OAuth, STK push and the control API over a real port", async () => {
		server = await serve({
			port: 0,
			callbackDelayMs: 0,
			deliver: async () => new Response(),
		});
		const { access_token } = await (
			await fetch(
				`${server.url}/oauth/v1/generate?grant_type=client_credentials`,
				{
					headers: { authorization: `Basic ${btoa("key:secret")}` },
				},
			)
		).json();

		const push = await fetch(`${server.url}/mpesa/stkpush/v1/processrequest`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${access_token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(stkPushBody("254708000000")),
		});
		const { CheckoutRequestID } = await push.json();
		const query = await fetch(`${server.url}/mpesa/stkpushquery/v1/query`, {
			method: "POST",
			headers: { authorization: `Bearer ${access_token}` },
			body: JSON.stringify({
				BusinessShortCode: 174379,
				Password: PASSWORD,
				Timestamp: "20261208100000",
				CheckoutRequestID,
			}),
		});
		const approve = await fetch(
			`${server.url}/sandbox/prompts/${CheckoutRequestID}/approve`,
			{ method: "POST" },
		);

		expect(push.status).toBe(200);
		expect(query.status).toBe(500);
		expect(await approve.json()).toMatchObject({ status: "completed" });
		expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
	});
});
