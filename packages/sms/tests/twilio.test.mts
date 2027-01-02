import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";

import nock from "nock";
import Twilio from "twilio";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, test, vi } from "vitest";

import { SmsBodyTooLargeError } from "../src/contract.js";
import { twilio } from "../src/twilio/index.js";

nock.disableNetConnect();
afterAll(() => {
	nock.enableNetConnect();
});
afterEach(() => {
	vi.useRealTimers();
});
afterEach(() => {
	const outstanding = nock.pendingMocks();
	nock.cleanAll();
	assert.deepEqual(outstanding, []);
});
const account = "AC" + "1".repeat(32);
const token = "a".repeat(32);
process.env.TWILIO_ACCOUNT_SID = account;
process.env.TWILIO_AUTH_TOKEN = token;
const callbackUrl = "https://example.invalid/sms/twilio/status";
const provider = twilio({ from: "+14155550100" }).connect({ callbackUrl });
const sid = "SM" + "2".repeat(32);
const path = "/2010-04-01/Accounts/" + account + "/Messages";
const host = "https://api.twilio.com";
const message = {
	to: "+14155550123",
	text: "Usage reached 80%.",
	idempotencyKey: "one",
	id: "sms_" + uuidv7(),
	attemptId: randomUUID(),
};
const url =
	callbackUrl + "?id=" + message.id + "&attemptId=" + message.attemptId;
const details = { account_sid: account, sid, status: "delivered" };
const fields = {
	AccountSid: account,
	MessageSid: sid,
	MessageStatus: "failed",
	ErrorCode: "21610",
	Extra: "a+b c",
};
function webhook(body: BodyInit, signal?: AbortSignal, params = fields) {
	const init = {
		method: "POST",
		body,
		signal,
		duplex: "half" as const,
		headers: {
			"Content-Type": "application/x-www-form-urlencoded",
			"X-Twilio-Signature": Twilio.getExpectedTwilioSignature(
				token,
				url,
				params,
			),
		},
	};
	return new Request(url, init);
}

test("canceled sends never dispatch and concurrent sends retain separate signals", async () => {
	const canceled = AbortSignal.abort();
	assert.deepEqual(await provider.send(message, canceled), {
		type: "not_sent",
		reason: "canceled",
	});
	const stop = new AbortController();
	const other = new AbortController();
	nock(host)
		.post(path + ".json", (body) => body.Body === message.text)
		.delay(100)
		.reply(201, details)
		.on("request", () => stop.abort());
	nock(host)
		.post(path + ".json", (body) => body.Body === "other")
		.reply(201, details);
	const results = await Promise.all([
		provider.send(message, stop.signal),
		provider.send(
			{ ...message, text: "other", attemptId: randomUUID() },
			other.signal,
		),
	]);
	assert.deepEqual(results, [
		{ type: "unknown" },
		{ type: "accepted", providerMessageId: sid },
	]);
	for (const signal of [stop.signal, other.signal])
		assert.equal(getEventListeners(signal, "abort").length, 0);
});
test("lookup aborts are distinct from missing messages and provider failures", async () => {
	const stop = new AbortController();
	nock(host)
		.get(path + "/" + sid + ".json")
		.delay(100)
		.reply(200, details)
		.on("request", () => stop.abort("private"));
	await assert.rejects(provider.getDelivery!(sid, stop.signal), {
		name: "AbortError",
		message: "SMS lookup canceled.",
	});
	assert.equal(getEventListeners(stop.signal, "abort").length, 0);
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(503, { message: "private" });
	await assert.rejects(
		provider.getDelivery!(sid, new AbortController().signal),
		{
			message:
				"Twilio did not confirm delivery. Retry the lookup with the same message SID.",
		},
	);
});
test("concurrent rate limits keep their own Retry-After values", async () => {
	const date = new Date(Date.now() + 60000).toUTCString();
	nock(host)
		.post(path + ".json", (body) => body.Body === message.text)
		.delay(15)
		.reply(429, { code: 20429 }, { "Retry-After": "4" });
	nock(host)
		.post(path + ".json", (body) => body.Body === "other")
		.reply(429, { code: 20429 }, { "Retry-After": date });
	const start = Date.now();
	const [a, b] = await Promise.all([
		provider.send(message, new AbortController().signal),
		provider.send({ ...message, text: "other" }, new AbortController().signal),
	]);
	assert.deepEqual(a, {
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 4000,
	});
	assert.ok(
		b.type === "not_sent" &&
			b.retryAfterMs !== undefined &&
			b.retryAfterMs >= Date.parse(date) - Date.now() &&
			b.retryAfterMs <= Date.parse(date) - start,
	);
});
test("opt-out reports from lookups and signed callbacks carry the same delivery state", async () => {
	const expected = {
		providerMessageId: sid,
		status: "failed",
		failureCode: "21610",
		optedOut: true,
	};
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(200, { ...details, status: "failed", error_code: 21610 });
	assert.deepEqual(
		await provider.getDelivery!(sid, new AbortController().signal),
		expected,
	);
	const checked = await provider.verifyWebhook!(
		webhook(new URLSearchParams(fields)),
	);
	assert.deepEqual(checked?.delivery, expected);
	const malformed = { ...fields, Extra: "%" };
	assert.equal(
		await provider.verifyWebhook!(
			webhook(
				new URLSearchParams(malformed).toString().replace("%25", "%"),
				undefined,
				malformed,
			),
		),
		null,
	);
});
test("delivery callbacks accept exactly 64 KiB and stop reading beyond it", async () => {
	const boundary = { ...fields, Extra: "" };
	boundary.Extra = "A".repeat(
		65536 - new URLSearchParams(boundary).toString().length,
	);
	const form = new URLSearchParams(boundary).toString();
	const valid = await provider.verifyWebhook!(
		webhook(form, undefined, boundary),
	);
	assert.equal(valid?.delivery.status, "failed");
	let canceled = false;
	const stream = new ReadableStream({
		start(c) {
			c.enqueue(new TextEncoder().encode(form));
			c.enqueue(Uint8Array.of(65));
		},
		cancel() {
			canceled = true;
		},
	});
	const oversized = webhook(stream);
	oversized.headers.set("Content-Length", "5");
	await assert.rejects(
		provider.verifyWebhook!(oversized),
		SmsBodyTooLargeError,
	);
	assert.equal(canceled, true);
});
test("stalled webhook reads stop on request abort and on timeout", async () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	for (const abort of [true, false]) {
		const controller = new AbortController();
		let canceled = false;
		const req = webhook(
			new ReadableStream({
				cancel() {
					canceled = true;
				},
			}),
			controller.signal,
		);
		const result = provider.verifyWebhook!(req);
		if (abort) controller.abort();
		else vi.advanceTimersByTime(5000);
		assert.equal(await result, null);
		assert.equal(canceled, true);
		assert.equal(getEventListeners(req.signal, "abort").length, 0);
	}
});

test("named accounts identify the exact missing or invalid variable and keep credentials out of errors", () => {
	const provider = twilio({ from: message.to, key: "test-west" });
	const sid = "TWILIO_TEST_WEST_ACCOUNT_SID";
	const secret = "TWILIO_TEST_WEST_AUTH_TOKEN";
	const previous = [process.env[sid], process.env[secret]];
	try {
		delete process.env[sid];
		delete process.env[secret];
		assert.throws(
			() => provider.connect({ callbackUrl }),
			/TWILIO_TEST_WEST_ACCOUNT_SID, TWILIO_TEST_WEST_AUTH_TOKEN/,
		);
		process.env[sid] = account;
		process.env[secret] = "not a valid token";
		assert.throws(
			() => provider.connect({ callbackUrl }),
			(error) => {
				assert.ok(error instanceof Error);
				assert.match(error.message, /TWILIO_TEST_WEST_AUTH_TOKEN/);
				assert.doesNotMatch(error.message, /not a valid token/);
				return true;
			},
		);
	} finally {
		for (const [i, name] of [sid, secret].entries()) {
			const value = previous[i];
			if (value === undefined) delete process.env[name];
			else process.env[name] = value;
		}
	}
});
