import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import nock from "nock";
import { afterAll, afterEach, test, vi } from "vitest";

import { africasTalking } from "../src/africas-talking/index.js";

nock.disableNetConnect();
afterAll(() => nock.enableNetConnect());
afterEach(() => {
	vi.unstubAllEnvs();
	const outstanding = nock.pendingMocks();
	nock.cleanAll();
	assert.deepEqual(outstanding, []);
});

const host = "https://api.africastalking.com";
const path = "/version1/messaging";
const callbackUrl = "https://example.invalid/sms/africas-talking/status";
const message = {
	to: "+254712345678",
	text: "Usage: 80% + VAT & credits ✓",
	id: "local",
	attemptId: "attempt",
	idempotencyKey: "alert",
};
const receipt = {
	number: message.to,
	statusCode: 101,
	status: "Success",
	messageId: "ATXid_123",
};
const result = (...Recipients: unknown[]) => ({
	SMSMessageData: { Recipients },
});
const accepted = { type: "accepted", providerMessageId: receipt.messageId };
function connect() {
	vi.stubEnv("AFRICAS_TALKING_USERNAME", "acme");
	vi.stubEnv("AFRICAS_TALKING_API_KEY", "live-key");
	return africasTalking({ from: "ACME", enqueue: false }).connect({
		callbackUrl,
	});
}

test("live and sandbox accounts keep the endpoint, credentials and form fields separate", async () => {
	const live = connect();
	const adapter = africasTalking({ key: "demo", enqueue: true });
	vi.stubEnv("AFRICAS_TALKING_DEMO_API_KEY", undefined);
	assert.throws(
		() => adapter.connect({ callbackUrl }),
		/AFRICAS_TALKING_DEMO_API_KEY/,
	);
	vi.stubEnv("AFRICAS_TALKING_DEMO_USERNAME", "sandbox");
	vi.stubEnv("AFRICAS_TALKING_DEMO_API_KEY", "test-key");
	const demo = adapter.connect({ callbackUrl });
	const fields = { to: message.to, message: message.text, bulkSMSMode: "1" };
	nock(host)
		.matchHeader("apiKey", "live-key")
		.matchHeader("accept", "application/json")
		.post(path, { ...fields, from: "ACME", username: "acme", enqueue: "0" })
		.reply(201, result(receipt));
	nock("https://api.sandbox.africastalking.com")
		.matchHeader("apiKey", "test-key")
		.post(path, { ...fields, username: "sandbox", enqueue: "1" })
		.reply(201, result({ ...receipt, statusCode: 102, status: "Queued" }));
	const signal = new AbortController().signal;
	assert.deepEqual(
		await Promise.all([live.send(message, signal), demo.send(message, signal)]),
		[accepted, accepted],
	);
});

test("recipient errors are distinct from authentication, rate limits and uncertain responses", async () => {
	const transport = connect();
	const signal = new AbortController().signal;
	for (const [code, reason] of [
		[401, "provider_rejected"],
		[402, "invalid_sender"],
		[403, "invalid_recipient"],
		[404, "invalid_recipient"],
		[406, "opted_out"],
		[502, "provider_rejected"],
	] as const) {
		nock(host)
			.post(path)
			.reply(201, result({ number: message.to, statusCode: code }));
		assert.deepEqual(await transport.send(message, signal), {
			type: "rejected",
			reason,
		});
	}
	const listeners = getEventListeners(signal, "abort").length;
	nock(host).post(path).reply(401, "secret");
	assert.deepEqual(await transport.send(message, signal), {
		type: "rejected",
		reason: "authentication",
	});
	nock(host).post(path).reply(429, "", { "Retry-After": "12" });
	assert.deepEqual(await transport.send(message, signal), {
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 12000,
	});
	for (const response of [
		result(),
		result(receipt, receipt),
		result({ ...receipt, number: "+254712345679" }),
		result({ ...receipt, messageId: "" }),
		result({ ...receipt, statusCode: 407 }),
		result({ ...receipt, statusCode: 407, status: "UserInBlacklist" }),
		result({ ...receipt, statusCode: 405, status: "Success " }),
		result({ ...receipt, statusCode: 406, status: "CouldNotRoute" }),
		result({ ...receipt, statusCode: 500 }),
		result({ ...receipt, statusCode: 501 }),
		"invalid",
		" ".repeat(65536) + JSON.stringify(result(receipt)),
	]) {
		nock(host).post(path).reply(201, response);
		assert.deepEqual(await transport.send(message, signal), {
			type: "unknown",
		});
	}
	assert.ok(getEventListeners(signal, "abort").length <= listeners);
});

test("cancellation before dispatch is safe and interruption after dispatch is uncertain", async () => {
	const transport = connect();
	assert.deepEqual(await transport.send(message, AbortSignal.abort()), {
		type: "not_sent",
		reason: "canceled",
	});
	const stop = new AbortController();
	nock(host)
		.post(path)
		.delay(100)
		.reply(201, result(receipt))
		.on("request", () => stop.abort());
	assert.deepEqual(await transport.send(message, stop.signal), {
		type: "unknown",
	});
	assert.equal(getEventListeners(stop.signal, "abort").length, 0);
});

test("the bulk endpoint receives only one recipient per attempt", async () => {
	const transport = connect();
	assert.deepEqual(
		await transport.send(
			{ ...message, to: message.to + ",+254712345679" },
			new AbortController().signal,
		),
		{ type: "rejected", reason: "invalid_recipient" },
	);
});

test("connection refusal permits failover on Node and Bun while a reset after submission does not", async () => {
	const transport = connect();
	const signal = new AbortController().signal;
	const request = vi.spyOn(globalThis, "fetch");
	try {
		for (const code of ["ECONNREFUSED", "ECONNRESET"]) {
			const cause = Object.assign(new TypeError("Connection failed"), { code });
			const expected =
				code === "ECONNREFUSED"
					? { type: "not_sent", reason: "unavailable" }
					: { type: "unknown" };
			for (const error of [new TypeError("fetch failed", { cause }), cause]) {
				request.mockRejectedValueOnce(error);
				assert.deepEqual(await transport.send(message, signal), expected);
			}
		}
	} finally {
		request.mockRestore();
	}
});
