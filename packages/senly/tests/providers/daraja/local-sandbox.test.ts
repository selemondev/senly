import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import { SANDBOX_PASSKEY } from "@senly/sandbox";
import { type SandboxServer, serve } from "@senly/sandbox/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { darajaCallbackSourceIps } from "@/core/providers/catalog";
import { parseStkCallbackBody } from "@/core/providers/daraja/contracts";
import { isAllowedDarajaCallbackIp } from "@/core/providers/daraja/utils";

interface ReceivedCallback {
	path: string;
	sourceAddress: string;
	body: string;
}

const originalEnvironment = { ...process.env };
const NO_CANCEL = { signal: new AbortController().signal };

let sandbox: SandboxServer;
let receiver: ReturnType<typeof createServer>;
let receiverUrl: string;
let received: ReceivedCallback[];

const readText = async (incoming: IncomingMessage): Promise<string> => {
	let text = "";
	for await (const chunk of incoming) text += String(chunk);
	return text;
};

beforeEach(async () => {
	received = [];
	receiver = createServer((incoming, outgoing) => {
		void readText(incoming).then((body) => {
			received.push({
				path: incoming.url ?? "",
				sourceAddress: incoming.socket.remoteAddress ?? "",
				body,
			});
			outgoing.writeHead(200, { "content-type": "application/json" });
			outgoing.end('{"ResultCode":0,"ResultDesc":"Accepted"}');
		});
	});
	const listening = Promise.withResolvers<void>();
	receiver.listen(0, "127.0.0.1", () => listening.resolve());
	await listening.promise;
	// SAFETY: a TCP server listening on a port reports an AddressInfo, never a pipe path.
	receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
	sandbox = await serve({ port: 0, callbackRetryDelaysMs: [] });
	Object.assign(process.env, {
		NODE_ENV: "test",
		DARAJA_API_URL: sandbox.url,
		DARAJA_CONSUMER_KEY: "local-key",
		DARAJA_CONSUMER_SECRET: "local-secret",
		DARAJA_BUSINESS_SHORT_CODE: "174379",
		DARAJA_PASS_KEY: SANDBOX_PASSKEY,
	});
});

afterEach(async () => {
	await sandbox.close();
	receiver.closeAllConnections();
	receiver.close();
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnvironment)) delete process.env[key];
	}
	Object.assign(process.env, originalEnvironment);
});

const loadClient = async () => {
	const { getToken, invalidateToken } =
		await import("@/core/providers/daraja/constant");
	const { initFetch } = await import("@/core/utils/fetch");
	const { resolveDarajaApiUrl } =
		await import("@/core/providers/daraja/settings");
	const { createDarajaClient } = await import("@/core/providers/daraja/client");
	initFetch({ baseURL: resolveDarajaApiUrl(), getToken, invalidateToken });
	return createDarajaClient({ baseURL: receiverUrl });
};

describe("Senly's Daraja client against the local sandbox", () => {
	it("pays an STK prompt the customer approves and trusts the sandbox callback", async () => {
		const client = await loadClient();

		const ack = await client.stkPush(
			{
				phone_number: "0708000000",
				amount: 25_000,
				account_reference: "INV-1",
			},
			NO_CANCEL,
		);
		expect(ack.ResponseCode).toBe("0");

		await expect(
			client.stkQuery(
				{ checkout_request_id: ack.CheckoutRequestID },
				NO_CANCEL,
			),
		).rejects.toMatchObject({ context: { provider_code: "500.001.1001" } });

		const approved = await fetch(
			`${sandbox.url}/sandbox/prompts/${ack.CheckoutRequestID}/approve`,
			{ method: "POST" },
		);
		expect(approved.status).toBe(200);
		await sandbox.sandbox.callbacksSettled();

		const status = await client.stkQuery(
			{ checkout_request_id: ack.CheckoutRequestID },
			NO_CANCEL,
		);
		expect(status).toMatchObject({ ResultCode: "0" });

		expect(received).toHaveLength(1);
		const [callback] = received;
		expect(callback?.path).toBe("/payment_intents/callback");
		expect(
			parseStkCallbackBody(JSON.parse(callback?.body ?? "")),
		).toMatchObject({
			checkout_request_id: ack.CheckoutRequestID,
			result_code: 0,
			success: true,
			amount: 25_000,
			phone_number: "254708000000",
			provider_receipt_number: expect.stringMatching(/^[A-Z0-9]{10}$/),
		});
		expect(
			isAllowedDarajaCallbackIp(
				callback?.sourceAddress ?? "",
				darajaCallbackSourceIps({
					NODE_ENV: "test",
					DARAJA_API_URL: sandbox.url,
				}),
			),
		).toBe(true);
	});
});
