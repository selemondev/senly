import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

import { createProviderRegistry } from "@senly/provider";
import { darajaCallbackSourceIps } from "@senly/provider/catalog";
import { daraja, registerPaybillUrls } from "@senly/provider/daraja";
import {
	createDarajaClient,
	createDarajaTransport,
} from "@senly/provider/daraja/client";
import {
	parseAccountBalanceResult,
	parseStkCallbackBody,
	transactionStatusResultSchema,
} from "@senly/provider/daraja/contracts";
import { isAllowedDarajaCallbackIp } from "@senly/provider/daraja/protocol";
import { SANDBOX_PASSKEY } from "@senly/sandbox";
import { type SandboxServer, serve } from "@senly/sandbox/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	darajaClientOptions,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";

interface ReceivedCallback {
	path: string;
	sourceAddress: string;
	body: string;
}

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
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await sandbox.close();
	receiver.closeAllConnections();
	receiver.close();
});

const loadClient = () => {
	const settings = {
		...TEST_DARAJA_SETTINGS,
		apiUrl: sandbox.url,
		collect: {
			...TEST_DARAJA_SETTINGS.collect,
			consumerKey: "local-key",
			consumerSecret: "local-secret",
			passKey: SANDBOX_PASSKEY,
		},
	};
	const request = createDarajaTransport(settings, () => {});
	return createDarajaClient({
		...darajaClientOptions(request, () => receiverUrl),
		settings: () => settings,
	});
};

describe("Senly's Daraja client against the local sandbox", () => {
	it("registers Paybill and verifies a local prompt through the configured provider", async () => {
		for (const [name, value] of Object.entries({
			NODE_ENV: "development",
			DARAJA_API_URL: sandbox.url,
			DARAJA_CONSUMER_KEY: "local-key",
			DARAJA_CONSUMER_SECRET: "local-secret",
			DARAJA_PASS_KEY: SANDBOX_PASSKEY,
			DARAJA_BUSINESS_SHORT_CODE: "174379",
			DARAJA_C2B_ENABLED: "true",
			DARAJA_CALLBACK_TOKEN_SECRET:
				"local-test-callback-secret-for-payment-tests",
		}))
			vi.stubEnv(name, value);
		const options = {
			providers: { mobile: daraja() },
			mode: "test" as const,
			baseURL: receiverUrl + "/billing",
		};
		const registry = await createProviderRegistry(options);
		try {
			const registration = await registerPaybillUrls({
				options,
				callbacks: registry.callbacks,
				responseType: "Completed",
			});
			expect(registration.status).toBe("registered");
			expect(new URL(registration.confirmation_url).origin).toBe(receiverUrl);
			const quote = {
				sessionId: "local",
				money: { amount: 25000, currency: "KES" as const },
			};
			const plan = await registry.payments.prepare({
				...quote,
				optionId: registry.payments.options(quote)[0]!.id,
				reference: "local-payment",
				idempotencyKey: "once",
				payer: { phone: "0708000001" },
			});
			if (plan.kind !== "ready") throw new Error("Expected a payment attempt");
			const sent = await registry.payments.collect(
				plan.attempt,
				NO_CANCEL.signal,
			);
			if (sent.kind !== "started" || !sent.evidence)
				throw new Error("Expected a prompt");
			await sandbox.sandbox.callbacksSettled();
			const [callback] = received;
			if (!callback) throw new Error("Expected a callback");
			const url = new URL(callback.path, receiverUrl);
			const event = await registry.dispatch(
				{
					method: "POST",
					path: url.pathname,
					query: url.searchParams,
					headers: new Headers(),
					receivedAt: new Date(),
					sourceIp: callback.sourceAddress,
					body: new TextEncoder().encode(callback.body),
				},
				NO_CANCEL.signal,
			);
			if (event.kind !== "event" || !event.event.evidence)
				throw new Error("Expected callback evidence");
			expect(
				await registry.payments.query(
					{
						...plan.attempt,
						providerReference: sent.providerReference,
						evidence: [sent.evidence, event.event.evidence],
					},
					NO_CANCEL.signal,
				),
			).toMatchObject({ status: "succeeded", money: quote.money });
		} finally {
			await registry.shutdown();
		}
	});
	it("pays an STK prompt the customer approves and trusts the sandbox callback", async () => {
		const client = loadClient();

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
	it("receives a balance with the issued IDs, account amounts and Nairobi completion time", async () => {
		const start = Math.floor(Date.now() / 1000);
		const ack = await loadClient().accountBalance(
			{
				result_url: receiverUrl + "/balance",
				timeout_url: receiverUrl + "/timeout",
			},
			NO_CANCEL,
		);
		await sandbox.sandbox.callbacksSettled();
		expect(received).toHaveLength(1);
		const report = parseAccountBalanceResult(
			transactionStatusResultSchema.parse(JSON.parse(received[0]!.body)),
		);
		expect(report).toMatchObject({
			conversation_id: ack.ConversationID,
			originator_conversation_id: ack.OriginatorConversationID,
			success: true,
		});
		expect(report.accounts.map((row) => row.name)).toEqual([
			"Working Account",
			"Utility Account",
		]);
		expect(report.completed_at).toBeGreaterThanOrEqual(start * 1000);
		expect(report.completed_at).toBeLessThanOrEqual(Date.now());
	});
});
