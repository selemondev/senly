import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import nock from "nock";
import { afterAll, afterEach, test, vi } from "vitest";

import { termii } from "../src/termii/index.js";

nock.disableNetConnect();
afterAll(() => nock.enableNetConnect());
afterEach(() => {
	vi.unstubAllEnvs();
	const outstanding = nock.pendingMocks();
	nock.cleanAll();
	assert.deepEqual(outstanding, []);
});

const host = "https://api.ng.termii.com";
const path = "/api/sms/send";
const inbox = "/api/sms/inbox";
const apiKey = "test-only+key&123";
const id = "3017544054459083819856413";
const query = { api_key: apiKey, message_id: id };
const registration = {
	callbackUrl: "https://example.invalid/sms/termii/status",
};
const message = {
	to: "+2348012345678",
	text: "Usage is at 80% of 10,000 units.",
	id: "local",
	attemptId: "attempt",
	idempotencyKey: "notice",
};
const signal = new AbortController().signal;
function connect() {
	vi.stubEnv("TERMII_BASE_URL", host + "/");
	vi.stubEnv("TERMII_API_KEY", apiKey);
	return termii({ from: "ACME" }).connect(registration);
}

test("Termii scopes credentials and endpoints to the account and sends one international number", async () => {
	const provider = connect();
	const other = termii({
		from: "ACME",
		channel: "generic",
		type: "unicode",
		key: "other",
	});
	vi.stubEnv("TERMII_OTHER_API_KEY", undefined);
	assert.throws(() => other.connect(registration), /TERMII_OTHER_API_KEY/);
	vi.stubEnv("TERMII_OTHER_API_KEY", "second");
	vi.stubEnv("TERMII_OTHER_BASE_URL", "api.termii.com");
	const second = other.connect(registration);
	assert.notEqual(provider.accountScope, second.accountScope);
	assert.ok(!provider.accountScope.includes(apiKey));
	const fields = { to: message.to.slice(1), from: "ACME", sms: message.text };
	nock(host)
		.matchHeader("content-type", "application/json")
		.post(path, { ...fields, type: "plain", channel: "dnd", api_key: apiKey })
		.reply(
			200,
			'{"code":"ok","message_id":' + id + ',"message_id_str":"' + id + '"}',
		);
	nock("https://api.termii.com")
		.post(path, {
			...fields,
			type: "unicode",
			channel: "generic",
			api_key: "second",
		})
		.reply(200, { message_id: id, message: "Successfully Sent" });
	for (const account of [provider, second])
		assert.deepEqual(await account.send(message, signal), {
			type: "accepted",
			providerMessageId: id,
		});
});

test("Termii rejects bad sender IDs, destinations and unsafe base URLs before sending", async () => {
	const provider = connect();
	for (const from of ["ab", "twelveletters", "A\nB"])
		assert.throws(() => termii({ from }));
	for (const url of [
		"http://api.termii.com",
		"https://api.termii.com.evil.invalid",
		host + "/path",
		host + "?q=123",
		host + "@other.invalid",
		"https://api.termii.com#secret",
	]) {
		vi.stubEnv("TERMII_BASE_URL", url);
		assert.throws(
			() => termii({ from: "ACME" }).connect(registration),
			/TERMII_BASE_URL/,
		);
	}
	assert.deepEqual(
		await provider.send(
			{ ...message, to: message.to + "," + message.to },
			signal,
		),
		{ type: "rejected", reason: "invalid_recipient" },
	);
	assert.deepEqual(await provider.send(message, AbortSignal.abort()), {
		type: "not_sent",
		reason: "canceled",
	});
});

test("Termii never confirms malformed, contradictory or incomplete acknowledgements", async () => {
	const provider = connect();
	const ok = { message_id: id, code: "ok" };
	for (const response of [
		{ code: "ok" },
		{ ...ok, message_id_str: "different" },
		{ ...ok, code: "failed" },
		{ ...ok, message: "Insufficient balance" },
		{ ...ok, status: "failed" },
		{ ...ok, success: false },
		{ ...ok, error: "private" },
		'{"code":"ok","message_id":-123}',
		'{"code":"ok","message_id":1e10}',
		" ".repeat(65536) + JSON.stringify(ok),
		"{",
	]) {
		nock(host).post(path).reply(200, response);
		assert.deepEqual(await provider.send(message, signal), { type: "unknown" });
	}
});

test("a delivery lookup sends the exact message ID and ignores unrelated records", async () => {
	const signal = new AbortController().signal;
	const lookup = connect().getDelivery!;
	for (const [status, expected] of [
		["Delivered", "delivered"],
		["Message Sent", "sent"],
		["Message Failed", "failed"],
		["DND Active on Phone Number", "undelivered"],
	]) {
		nock(host)
			.get(inbox)
			.query(query)
			.reply(200, [{ message_id: id, status }]);
		assert.deepEqual(await lookup(id, signal), {
			providerMessageId: id,
			status: expected,
		});
	}
	nock(host).get(inbox).query(query).reply(200, []);
	assert.equal(await lookup(id, signal), null);
	const row = { message_id: id, status: "Delivered" };
	for (const response of [
		[{ ...row, message_id: "other" }],
		[row, row],
		[{ ...row, status: "Received" }],
		[{ ...row, sms_type: "voice" }],
		[{ ...row, channel: "whatsapp" }],
	]) {
		nock(host).get(inbox).query(query).reply(200, response);
		await assert.rejects(lookup(id, signal), /Termii did not confirm/);
	}
	assert.equal(getEventListeners(signal, "abort").length, 0);
});

test("lookup failures protect credentials and distinguish cancellation from a missing record", async () => {
	const lookup = connect().getDelivery!;
	await assert.rejects(lookup("", signal), /message ID/);
	await assert.rejects(lookup(id, AbortSignal.abort(apiKey)), {
		name: "AbortError",
		message: "SMS lookup canceled.",
	});
	nock(host).get(inbox).query(query).reply(404);
	assert.equal(await lookup(id, signal), null);
	nock(host).get(inbox).query(query).reply(500, { error: apiKey });
	await assert.rejects(lookup(id, signal), {
		message:
			"Termii did not confirm delivery. Retry the lookup with the same message ID.",
	});
});

test("Termii permits fallback on a clear rate limit and stops on conflicting or unreadable responses", async () => {
	const provider = connect();
	nock(host)
		.post(path)
		.reply(429, { message: "Too many requests" }, { "Retry-After": "15" });
	assert.deepEqual(await provider.send(message, signal), {
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 15000,
	});
	for (const body of [
		{ success: true },
		{ status: "Sent" },
		{ message: "Successfully Sent" },
		{ message_id_str: id },
		"{",
		" ".repeat(65537),
	]) {
		nock(host).post(path).reply(429, body);
		assert.deepEqual(await provider.send(message, signal), { type: "unknown" });
	}
	nock(host).post(path).reply(403, "invalid API key");
	assert.deepEqual(await provider.send(message, signal), {
		type: "rejected",
		reason: "authentication",
	});
});
