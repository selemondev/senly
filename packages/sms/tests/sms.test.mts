import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { getEventListeners } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";

import nock from "nock";
import Twilio from "twilio";
import { afterAll, afterEach, test, vi } from "vitest";
import { z } from "zod";

import { africasTalking } from "../src/africas-talking/index.js";
import {
	createSms,
	defineSmsAdapter,
	defineEnv,
	type SmsStorage,
	type SmsTransport,
	type SmsSendResult,
	SmsBusyError,
} from "../src/index.js";
import { sqliteStorage } from "../src/sqlite.js";
import { termii } from "../src/termii/index.js";
import { twilio } from "../src/twilio/index.js";

nock.disableNetConnect();
afterAll(() => {
	nock.enableNetConnect();
});
afterEach(() => {
	vi.useRealTimers();
});
const connections = new Set<DatabaseSync>();
function db(file = ":memory:") {
	const handle = new DatabaseSync(file, { timeout: 3000 });
	connections.add(handle);
	return handle;
}
const storage = () => sqliteStorage(db(), "acme");
afterEach(() => {
	for (const handle of connections) if (handle.isOpen) handle.close();
	connections.clear();
	const outstanding = nock.pendingMocks();
	nock.cleanAll();
	assert.deepEqual(outstanding, []);
});
const account = "AC" + "1".repeat(32);
const sid = "SM" + "2".repeat(32);
const token = "a".repeat(32);
const service = "MG" + "3".repeat(32);
process.env.TWILIO_ACCOUNT_SID = account;
process.env.TWILIO_AUTH_TOKEN = token;
const host = "https://api.twilio.com";
const path = "/2010-04-01/Accounts/" + account + "/Messages";
const baseURL = "https://billing.example.com/api";
const callbackUrl = baseURL + "/sms/twilio/status";
const message = {
	to: "+14155550123",
	text: "Usage reached 80%.",
	idempotencyKey: "alert-1",
};
const from = "+14155550100";
const accepted = { sid, account_sid: account, status: "queued" };
const primary = twilio({ from, countries: ["US"] });
const backup = defineSmsAdapter({
	id: "sandbox",
	config: defineEnv({}),
	options: z.strictObject({}),
	create() {
		return {
			accountScope: "test",
			async send() {
				return { type: "accepted", providerMessageId: "sandbox-1" };
			},
		};
	},
});
test("an adapter without provider options accepts a route and account key", () => {
	const provider = backup({ key: "west", countries: ["US"] });
	assert.equal(provider.key, "west");
	assert.deepEqual(provider.countries, ["US"]);
});

const withBackup = (store: SmsStorage = storage()) =>
	createSms({
		baseURL,
		providers: [primary, backup({})],
		storage: store,
		failover: true,
	});
const signed = (
	url: string,
	status = "delivered",
	overrides: Record<string, string> = {},
	tamper = false,
) => {
	const fields = {
		AccountSid: account,
		MessageSid: sid,
		MessageStatus: status,
		ExtraField: "preserved",
		...overrides,
	};
	const signature = Twilio.getExpectedTwilioSignature(token, url, fields);
	if (tamper) fields.MessageStatus = "sent";
	return new Request(url, {
		method: "POST",
		body: new URLSearchParams(fields),
		headers: { "X-Twilio-Signature": signature },
	});
};
function capture() {
	let callback = "";
	const scope = nock(host).post(path + ".json", (body) => {
		callback = body.StatusCallback;
		return true;
	});
	return { scope, url: () => callback };
}

test("routes a US and a Canadian number independently despite the shared +1 prefix", () => {
	const sms = withBackup();
	assert.deepEqual(sms.route(message), {
		provider: "twilio",
		country: "US",
		fallbacks: ["sandbox"],
	});
	assert.deepEqual(sms.route({ to: "+14165550123" }), {
		provider: "sandbox",
		country: "CA",
		fallbacks: [],
	});
	assert.throws(
		() =>
			createSms({ baseURL, providers: [primary], storage: storage() }).route({
				to: "+254712345678",
			}),
		/No SMS provider/,
	);
});
test("sends one request for concurrent duplicates and rejects reuse for a different body", async () => {
	const sms = withBackup();
	const request = capture();
	request.scope.reply(201, accepted);
	const [first, second] = await Promise.all([
		sms.send(message),
		sms.send(message),
	]);
	assert.match(first.id, /^sms_/);
	assert.deepEqual(first, {
		id: first.id,
		provider: "twilio",
		type: "accepted",
		providerMessageId: sid,
	});
	assert.deepEqual(second, first);
	assert.equal(new URL(request.url()).searchParams.get("id"), first.id);
	await assert.rejects(
		sms.send({ ...message, text: "Another message" }),
		/different messages/,
	);
});
test("supports a Messaging Service as the only sender", async () => {
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [
			twilio({
				messagingServiceSid: service,
				validityPeriod: 60,
				smartEncoding: true,
			}),
		],
	});
	nock(host)
		.post(path + ".json", {
			To: message.to,
			Body: message.text,
			StatusCallback:
				/^https:\/\/billing\.example\.com\/api\/sms\/twilio\/status\?id=sms_/,
			MessagingServiceSid: service,
			ValidityPeriod: "60",
			SmartEncoded: "true",
		})
		.reply(201, accepted);
	assert.equal((await sms.send(message)).type, "accepted");
});
test("only fails over after confirmed non-submission and ignores the previous attempt's callback", async () => {
	const initial = capture();
	initial.scope.reply(429, { code: 20429, message: "Rate limited" });
	const sms = withBackup();
	const sent = await sms.send(message);
	assert.deepEqual(sent, {
		id: sent.id,
		type: "accepted",
		providerMessageId: "sandbox-1",
		provider: "sandbox",
	});
	assert.equal((await sms.handler(signed(initial.url()))).status, 404);
	assert.equal((await sms.messages.retrieve(sent.id))?.provider, "sandbox");
});
test("an explicit retry after a rate limit keeps the same ID and rejects stale reports", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const before = capture();
	before.scope.reply(429, { code: 20429, message: "Rate limited" });
	const strict = createSms({
		baseURL,
		providers: [primary, backup({})],
		storage: storage(),
	});
	const first = await strict.send(message);
	assert.deepEqual(first, {
		id: first.id,
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 1000,
		provider: "twilio",
	});
	assert.deepEqual(await strict.send(message), first);
	vi.advanceTimersByTime(1000);
	const after = capture();
	after.scope.reply(201, accepted);
	const second = await strict.send(message);
	assert.equal(second.id, first.id);
	assert.notEqual(before.url(), after.url());
	assert.equal((await strict.handler(signed(before.url()))).status, 404);
	assert.equal((await strict.handler(signed(after.url()))).status, 204);
});
test("an opt-out stops the entire send", async () => {
	nock(host)
		.post(path + ".json")
		.reply(400, { code: 21610, message: "Blocked" });
	const sent = await withBackup().send(message);
	assert.deepEqual(sent, {
		id: sent.id,
		type: "rejected",
		reason: "opted_out",
		provider: "twilio",
	});
});
test("a lost response survives restart and a signed callback reconciles the same message", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "sms-restart-"));
	t.onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	const file = join(folder, "db.sqlite");
	const writer = db(file);
	const initial = capture();
	initial.scope.replyWithError("connection lost");
	const first = await withBackup(sqliteStorage(writer, "acme")).send(message);
	assert.equal(first.type, "unknown");
	writer.close();
	const sms = withBackup(sqliteStorage(db(file), "acme"));
	assert.deepEqual(await sms.send(message), first);
	assert.equal((await sms.handler(signed(initial.url()))).status, 204);
	assert.deepEqual(await sms.messages.retrieve(first.id), {
		id: first.id,
		provider: "twilio",
		status: "delivered",
	});
	assert.equal((await sms.send(message)).id, first.id);
});
test("a successful HTTP response without a message ID leaves delivery uncertain", async () => {
	nock(host)
		.post(path + ".json")
		.reply(201, { account_sid: account, status: "accepted" });
	const sent = await withBackup().send(message);
	assert.deepEqual(sent, { id: sent.id, type: "unknown", provider: "twilio" });
});
test("looks up delivery by Senly ID, rejects a mismatched record and persists final failure", async () => {
	const sms = withBackup();
	nock(host)
		.post(path + ".json")
		.reply(201, accepted);
	const { id } = await sms.send(message);
	assert.equal(
		(await sms.messages.retrieve(id, { refresh: false }))?.status,
		"accepted",
	);
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(200, { ...accepted, sid: "SM" + "4".repeat(32) });
	await assert.rejects(sms.messages.retrieve(id), /Retry the lookup/);
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(200, { ...accepted, status: "undelivered", error_code: 30003 });
	const result = await sms.messages.retrieve(id);
	assert.deepEqual(result, {
		id,
		provider: "twilio",
		status: "undelivered",
		failureCode: "30003",
	});
	assert.deepEqual(await sms.messages.retrieve(id), result);
});
test("only accepts signed callbacks for the right message, attempt and account", async () => {
	const sms = withBackup();
	const initial = capture();
	initial.scope.reply(201, accepted);
	const { id } = await sms.send(message);
	const url = initial.url();
	for (const req of [
		signed(url, "delivered", {}, true),
		signed(url, "delivered", { AccountSid: "AC" + "4".repeat(32) }),
		signed(url + "&id=" + id),
	])
		assert.equal((await sms.handler(req)).status, 400);
	assert.equal(
		(
			await sms.handler(
				signed(url, "sent", { MessageSid: "SM" + "7".repeat(32) }),
			)
		).status,
		409,
	);
	assert.equal(
		(
			await sms.handler(
				signed(url.replace(/attemptId=.*/, "attemptId=" + randomUUID())),
			)
		).status,
		404,
	);
	assert.equal((await sms.handler(signed(callbackUrl + "/wrong"))).status, 404);
	for (const state of ["sent", "delivered", "delivered", "sent", "queued"])
		assert.equal((await sms.handler(signed(url, state))).status, 204);
	assert.equal((await sms.messages.retrieve(id))?.status, "delivered");
});
test("an early report takes precedence over a late submission response", async () => {
	const sms = withBackup();
	const initial = capture();
	let earlyStatus = 0;
	initial.scope.reply(201, async () => {
		earlyStatus = (await sms.handler(signed(initial.url()))).status;
		return accepted;
	});
	const sent = await sms.send(message);
	assert.equal(earlyStatus, 204);
	assert.equal(sent.type, "accepted");
	assert.equal((await sms.messages.retrieve(sent.id))?.status, "delivered");
});
test("two SQLite connections claim the same request once even if routing changes", async (t) => {
	const folder = mkdtempSync(join(tmpdir(), "sms-race-"));
	t.onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
	const file = join(folder, "db.sqlite");
	const one = db(file),
		two = db(file);
	const a = withBackup(sqliteStorage(one, "acme")),
		b = withBackup(sqliteStorage(two, "acme"));
	nock(host)
		.post(path + ".json")
		.once()
		.reply(201, accepted);
	const [first, second] = await Promise.all([a.send(message), b.send(message)]);
	assert.equal(first.id, second.id);
	const changed = createSms({
		baseURL,
		storage: sqliteStorage(two, "acme"),
		providers: [backup({})],
	});
	assert.equal((await changed.send(message)).provider, "twilio");
	assert.equal((await changed.messages.retrieve(first.id))?.status, "accepted");
	await assert.rejects(
		changed.send({ ...message, to: "+14165550123" }),
		/different messages/,
	);
	const other = withBackup(sqliteStorage(two, "second"));
	assert.equal(await other.messages.retrieve(first.id), null);
	const separate = await other.send({ ...message, to: "+14165550123" });
	assert.notEqual(separate.id, first.id);
});
test("rolled-back claims cannot authorize an external send", async () => {
	const conn = db();
	const sms = withBackup(sqliteStorage(conn, "acme"));
	conn.exec("BEGIN");
	try {
		await assert.rejects(sms.send(message), /outside a transaction/);
	} finally {
		conn.exec("ROLLBACK");
	}
});
test("invalid settings fail before submission", () => {
	assert.throws(() => twilio({ from, validityPeriod: 0 }));
	assert.throws(() =>
		createSms({ baseURL, providers: [primary, primary], storage: storage() }),
	);
	assert.throws(() =>
		createSms({
			baseURL: "http://example.com",
			providers: [primary],
			storage: storage(),
		}),
	);
	const bad = JSON.parse('{"from":"ACME","authToken":"forbidden"}');
	assert.throws(() => twilio(bad));
	process.env.TWILIO_ACCOUNT_SID = "invalid";
	try {
		assert.throws(() => withBackup(), /account SID/);
	} finally {
		process.env.TWILIO_ACCOUNT_SID = account;
	}
});

test("cancellation during the storage claim allows retry without failover", async () => {
	const durable = storage();
	const cancel = new AbortController();
	const sms = withBackup({
		...durable,
		async insert(row) {
			const saved = await durable.insert(row);
			cancel.abort();
			return saved;
		},
	});
	const stopped = await sms.send(message, cancel.signal);
	assert.deepEqual(stopped, {
		id: stopped.id,
		provider: "twilio",
		type: "not_sent",
		reason: "canceled",
	});
	nock(host)
		.post(path + ".json")
		.reply(201, accepted);
	const sent = await sms.send(message);
	assert.equal(sent.id, stopped.id);
	assert.equal(sent.type, "accepted");
});

test("an account change cannot refresh or take over an old message", async () => {
	const store = storage();
	const request = capture();
	request.scope.reply(201, accepted);
	const sent = await withBackup(store).send(message);
	const replacement = "AC" + "5".repeat(32);
	process.env.TWILIO_ACCOUNT_SID = replacement;
	try {
		const other = withBackup(store);
		assert.equal((await other.messages.retrieve(sent.id))?.status, "accepted");
		assert.equal(
			(
				await other.handler(
					signed(request.url(), "delivered", { AccountSid: replacement }),
				)
			).status,
			404,
		);
		assert.deepEqual(await other.send(message), sent);
	} finally {
		process.env.TWILIO_ACCOUNT_SID = account;
	}
});

test("a write failure after provider acceptance prevents resending until reconciliation", async () => {
	const durable = storage();
	const sms = withBackup({
		...durable,
		async compareAndSet(version, next) {
			if (next.state.type !== "accepted")
				return durable.compareAndSet(version, next);
			throw new Error("Storage unavailable");
		},
	});
	const request = capture();
	request.scope.reply(201, accepted);
	await assert.rejects(sms.send(message), /Storage unavailable/);
	const restored = withBackup(durable);
	const replay = await restored.send(message);
	assert.equal(replay.type, "unknown");
	assert.equal((await restored.handler(signed(request.url()))).status, 204);
	assert.equal(
		(await restored.messages.retrieve(replay.id))?.status,
		"delivered",
	);
});

test("an opt-out follows the recipient across providers and survives restart until consent changes", async () => {
	const store = storage();
	nock(host)
		.post(path + ".json")
		.reply(400, { code: 21610, message: "Blocked" });
	await withBackup(store).send(message);
	const sms = createSms({ baseURL, storage: store, providers: [backup({})] });
	assert.equal(await sms.suppressions.has(message.to), true);
	const later = await sms.send({ ...message, idempotencyKey: "next" });
	assert.equal(later.type, "rejected");
	assert.equal(later.type === "rejected" && later.reason, "opted_out");
	await sms.suppressions.remove(message.to);
	assert.equal(
		(await sms.send({ ...message, idempotencyKey: "consented" })).type,
		"accepted",
	);
	await sms.suppressions.add(message.to);
	assert.equal(
		(await sms.send({ ...message, idempotencyKey: "stop" })).type,
		"rejected",
	);
});
test("a retired account accepts its signed opt-out callback but cannot send", async (t) => {
	process.env.TWILIO_WEST_ACCOUNT_SID = account;
	process.env.TWILIO_WEST_AUTH_TOKEN = token;
	t.onTestFinished(() => {
		delete process.env.TWILIO_WEST_ACCOUNT_SID;
		delete process.env.TWILIO_WEST_AUTH_TOKEN;
	});
	const store = storage();
	const west = twilio({ key: "west", from });
	const initial = createSms({
		baseURL,
		storage: store,
		providers: [west, primary],
		failover: true,
	});
	assert.deepEqual(initial.route(message).fallbacks, ["twilio"]);
	const request = capture();
	request.scope.reply(201, accepted);
	const sent = await initial.send(message);
	assert.equal(sent.provider, "twilio:west");
	const sms = createSms({
		baseURL,
		storage: store,
		providers: [backup({})],
		retiredProviders: [west],
	});
	assert.equal(sms.route(message).provider, "sandbox");
	assert.equal(new URL(request.url()).pathname, "/api/sms/twilio/west/status");
	const callback = () =>
		signed(request.url(), "failed", { ErrorCode: "21610" });
	assert.equal((await sms.handler(callback())).status, 204);
	assert.equal(
		(await sms.send({ ...message, idempotencyKey: "later" })).type,
		"rejected",
	);
	await sms.suppressions.remove(message.to);
	assert.equal((await sms.handler(callback())).status, 204);
	assert.equal(await sms.suppressions.has(message.to), false);
});
test("an opt-out committed after the claim blocks dispatch", async () => {
	const store = storage();
	const sms = withBackup({
		...store,
		async startDispatch(row, deadline) {
			await store.setSuppressed(row.recipientHash!, true);
			return store.startDispatch(row, deadline);
		},
	});
	assert.equal((await sms.send(message)).type, "rejected");
});
test("a crash after the claim allows another worker to finish exactly once", async () => {
	const store = storage();
	let claimed = "";
	const sms = withBackup({
		...store,
		async insert(row) {
			await store.insert(row);
			claimed = row.id;
			throw new Error("crash");
		},
	});
	await assert.rejects(sms.send(message), /crash/);
	nock(host)
		.post(path + ".json")
		.once()
		.reply(201, accepted);
	const a = withBackup(store),
		b = withBackup(store);
	const results = await Promise.all([a.send(message), b.send(message)]);
	assert.ok(results.every((result) => result.id === claimed));
	assert.equal(
		(await a.messages.retrieve(claimed, { refresh: false }))?.status,
		"accepted",
	);
});

test("50 readers share one lookup and see the newer callback even if the lookup returns nothing", async () => {
	const sms = withBackup();
	const request = capture();
	request.scope.reply(201, accepted);
	const { id } = await sms.send(message);
	nock(host)
		.get(path + "/" + sid + ".json")
		.once()
		.reply(404, async () => {
			assert.equal((await sms.handler(signed(request.url()))).status, 204);
			return { code: 20404, message: "missing" };
		});
	const results = await Promise.all(
		Array.from({ length: 50 }, () => sms.messages.retrieve(id)),
	);
	assert.ok(results.every((result) => result?.status === "delivered"));
});
test("an explicit refresh bypasses a simultaneous cached read", async () => {
	const sms = withBackup();
	nock(host)
		.post(path + ".json")
		.reply(201, accepted);
	const { id } = await sms.send(message);
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(200, { ...accepted, status: "sent" });
	assert.equal((await sms.messages.retrieve(id))?.status, "sent");
	nock(host)
		.get(path + "/" + sid + ".json")
		.reply(200, { ...accepted, status: "delivered" });
	const [, forced] = await Promise.all([
		sms.messages.retrieve(id),
		sms.messages.retrieve(id, { refresh: true }),
	]);
	assert.equal(forced?.status, "delivered");
});

test("the callback handler rejects an oversized body before updating the message", async () => {
	const sms = withBackup();
	const initial = capture();
	initial.scope.reply(201, accepted);
	const { id } = await sms.send(message);
	const report = signed(initial.url(), "delivered", {
		ExtraField: "a".repeat(65536),
	});
	assert.equal((await sms.handler(report)).status, 413);
	assert.equal(
		(await sms.messages.retrieve(id, { refresh: false }))?.status,
		"accepted",
	);
});
function fake(
	id: string,
	send: SmsTransport["send"],
	options: Partial<SmsTransport> = {},
) {
	return defineSmsAdapter({
		id,
		config: defineEnv({}),
		options: z.strictObject({}),
		create() {
			return { accountScope: id, send, ...options };
		},
	})({});
}
const received = { type: "accepted", providerMessageId: "local-id" } as const;
test("a slow adapter cannot hold callers indefinitely or exhaust the queue", async () => {
	const started = Promise.withResolvers<void>();
	let calls = 0;
	const stuck = fake("stuck", async () => {
		calls++;
		started.resolve();
		return new Promise(() => {});
	});
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [stuck],
		concurrency: 1,
		queueLimit: 1,
		timeoutMs: 100,
	});
	const first = sms.send(message);
	await started.promise;
	const queued = sms.send({ ...message, idempotencyKey: "queued" });
	await assert.rejects(
		sms.send({ ...message, idempotencyKey: "extra" }),
		SmsBusyError,
	);
	const outcomes = await Promise.allSettled([first, queued]);
	assert.equal(outcomes[0].status, "fulfilled");
	assert.equal((await first).type, "unknown");
	assert.deepEqual(await sms.send(message), await first);
	assert.equal(
		(await sms.send({ ...message, idempotencyKey: "last" })).type,
		"not_sent",
	);
	assert.equal(calls, 1);
});

test("a late acceptance is saved even if the adapter ignores cancellation", async () => {
	const started = Promise.withResolvers<void>();
	const result = Promise.withResolvers<SmsSendResult>();
	const controller = new AbortController();
	const slow = fake("slow", async () => {
		started.resolve();
		return result.promise;
	});
	const sms = createSms({ baseURL, storage: storage(), providers: [slow] });
	const pending = sms.send(message, controller.signal);
	await started.promise;
	controller.abort();
	const uncertain = await pending;
	assert.equal(uncertain.type, "unknown");
	result.resolve(received);
	await nextTurn();
	assert.deepEqual(await sms.send(message), {
		...received,
		id: uncertain.id,
		provider: "slow",
	});
});

test("a second worker cannot reconcile an active dispatch using its own shorter timeout", async () => {
	const started = Promise.withResolvers<string>();
	const result = Promise.withResolvers<SmsSendResult>();
	const store = storage();
	let checks = 0;
	const slow = fake(
		"slow",
		async ({ id }) => {
			started.resolve(id);
			return result.promise;
		},
		{
			async reconcile() {
				checks++;
				return { type: "not_sent", reason: "unavailable" };
			},
		},
	);
	const one = createSms({
		baseURL,
		storage: store,
		providers: [slow],
		timeoutMs: 8000,
	});
	const two = createSms({
		baseURL,
		storage: store,
		providers: [slow],
		timeoutMs: 20,
	});
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const pending = one.send(message);
	const id = await started.promise;
	vi.advanceTimersByTime(40);
	assert.equal((await two.messages.reconcile(id))?.status, "unknown");
	assert.equal(checks, 0);
	result.resolve(received);
	assert.equal((await pending).type, "accepted");
});
test("provider reconciliation resolves an uncertain attempt without resending", async () => {
	let sends = 0;
	let attempt = "";
	const provider = fake(
		"recover",
		async ({ attemptId }) => {
			attempt = attemptId;
			sends++;
			return { type: "unknown" };
		},
		{
			async reconcile({ attemptId }) {
				assert.equal(attemptId, attempt);
				return received;
			},
		},
	);
	const sms = createSms({ baseURL, storage: storage(), providers: [provider] });
	const { id } = await sms.send(message);
	assert.equal((await sms.messages.reconcile(id))?.status, "accepted");
	assert.equal((await sms.send(message)).type, "accepted");
	assert.equal(sends, 1);
});
test("per-account backoff survives restart and failover and retains each attempt", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	let firstCalls = 0,
		secondCalls = 0;
	const first = fake("limited", async () => {
		firstCalls++;
		return { type: "not_sent", reason: "rate_limited", retryAfterMs: 60000 };
	});
	const second = fake("alternate", async () => {
		secondCalls++;
		return { type: "not_sent", reason: "unavailable" };
	});
	const opts = {
		baseURL,
		storage: storage(),
		providers: [first, second],
		failover: true,
	};
	const { id } = await createSms(opts).send(message);
	const sms = createSms(opts);
	await sms.send(message);
	assert.equal(firstCalls, 1);
	assert.equal(secondCalls, 1);
	vi.advanceTimersByTime(1000);
	await sms.send(message);
	assert.equal(firstCalls, 1);
	assert.equal(secondCalls, 2);
	const history = await sms.messages.attempts(id);
	assert.ok(history);
	assert.equal(history.updatedAt - history.createdAt, 1000);
	assert.equal(history.attempts.length, 3);
	assert.equal(history.attempts[0]?.retryAt, history.createdAt + 60000);
	assert.equal(history.attempts[2]?.retryAt, history.updatedAt + 2000);
	assert.ok(
		history.attempts.every(
			(a) => a.completedAt !== undefined && a.completedAt >= a.startedAt,
		),
	);
});
test("automatic retries stop after the configured number of attempts and use the same ID", async () => {
	const ids: string[] = [];
	const limited = fake("limited", async ({ id }) => {
		ids.push(id);
		return { type: "not_sent", reason: "rate_limited", retryAfterMs: 5 };
	});
	const sms = createSms({
		baseURL,
		providers: [limited],
		storage: storage(),
		retry: { attempts: 3, delayMs: 2 },
	});
	const { id } = await sms.send(message);
	assert.deepEqual(ids, [id, id, id]);
});
test("a shared delivery lookup continues when one reader cancels", async () => {
	const started = Promise.withResolvers<void>();
	const done = Promise.withResolvers<void>();
	const provider = fake("shared", async () => received, {
		async getDelivery(providerMessageId, signal) {
			started.resolve();
			await done.promise;
			signal.throwIfAborted();
			return { providerMessageId, status: "delivered" };
		},
	});
	const sms = createSms({ baseURL, storage: storage(), providers: [provider] });
	const { id } = await sms.send(message);
	const controller = new AbortController();
	const a = sms.messages.retrieve(id, { signal: controller.signal });
	const b = sms.messages.retrieve(id);
	await started.promise;
	controller.abort();
	await assert.rejects(a, { name: "AbortError" });
	done.resolve();
	assert.equal((await b)?.status, "delivered");
});
test("a hung delivery lookup times out and releases its readers", async () => {
	const provider = fake("stuck", async () => received, {
		async getDelivery() {
			return new Promise(() => {});
		},
	});
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [provider],
		timeoutMs: 50,
		concurrency: 1,
	});
	const { id } = await sms.send(message);
	await assert.rejects(sms.messages.retrieve(id), { name: "TimeoutError" });
	await assert.rejects(sms.messages.retrieve(id), SmsBusyError);
	assert.equal(
		(await sms.messages.retrieve(id, { refresh: false }))?.status,
		"accepted",
	);
});

test("retention removes expired messages automatically and keeps uncertain submissions", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const provider = fake("sandbox", async ({ text }) =>
		text === "lost" ? { type: "unknown" } : received,
	);
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [provider],
		retentionDays: 1,
	});
	const old = await sms.send(message);
	const lost = await sms.send({
		...message,
		text: "lost",
		idempotencyKey: "lost",
	});
	vi.advanceTimersByTime(86400001);
	for (let i = 0; i < 62; i++)
		await sms.send({ ...message, idempotencyKey: "recent-" + i });
	assert.equal(await sms.messages.retrieve(old.id), null);
	assert.equal((await sms.messages.retrieve(lost.id))?.status, "unknown");
	assert.equal(await sms.messages.prune(), 0);
});

test("diagnostics identify malformed provider responses without exposing message data", async (t) => {
	const diagnostics = channel("senly.sms.provider");
	const entries: unknown[] = [];
	const listener: Parameters<typeof diagnostics.subscribe>[0] = (entry) => {
		entries.push(entry);
	};
	diagnostics.subscribe(listener);
	t.onTestFinished(() => {
		diagnostics.unsubscribe(listener);
	});
	const provider = fake("broken", async () =>
		JSON.parse(JSON.stringify({ ...received, private: message })),
	);
	const sms = createSms({ baseURL, storage: storage(), providers: [provider] });
	assert.equal((await sms.send(message)).type, "unknown");
	const output = JSON.stringify(entries);
	assert.match(output, /SMS_INVALID_RESPONSE/);
	for (const privateField of Object.values(message))
		assert.ok(!output.includes(privateField));
});
test("an opt-out failure in a successful HTTP response blocks the next message", async () => {
	const sms = withBackup();
	nock(host)
		.post(path + ".json")
		.reply(201, { ...accepted, status: "failed", error_code: 21610 });
	assert.equal((await sms.send(message)).type, "rejected");
	assert.equal(await sms.suppressions.has(message.to), true);
	assert.equal(
		(await sms.send({ ...message, idempotencyKey: "later" })).type,
		"rejected",
	);
});
test("a second signed failure can supply the missing opt-out reason", async () => {
	const sms = withBackup();
	const request = capture();
	request.scope.reply(201, accepted);
	const { id } = await sms.send(message);
	assert.equal(
		(await sms.handler(signed(request.url(), "failed"))).status,
		204,
	);
	assert.equal(
		(await sms.handler(signed(request.url(), "failed", { ErrorCode: "21610" })))
			.status,
		204,
	);
	assert.equal(await sms.suppressions.has(message.to), true);
	assert.deepEqual(await sms.messages.retrieve(id), {
		id,
		provider: "twilio",
		status: "failed",
		failureCode: "21610",
	});
});
test("an earlier provider retry deadline survives cleanup after failover", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const a = fake("primary", async () => ({
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 172800000,
	}));
	const b = fake("secondary", async () => ({
		type: "not_sent",
		reason: "unavailable",
	}));
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [a, b],
		failover: true,
		retentionDays: 1,
	});
	const first = await sms.send(message);
	vi.advanceTimersByTime(86400001);
	assert.equal(await sms.messages.prune(), 0);
	assert.equal((await sms.send(message)).id, first.id);
	const record = await sms.messages.attempts(first.id);
	assert.deepEqual(
		record?.attempts.map((a) => a.provider),
		["primary", "secondary", "secondary"],
	);
});

test("the retry delay follows the first eligible account and decreases on replay", async () => {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
	const limited = (id: string, retryAfterMs: number) =>
		fake(id, async () => ({
			type: "not_sent",
			reason: "rate_limited",
			retryAfterMs,
		}));
	const sms = createSms({
		baseURL,
		storage: storage(),
		providers: [limited("east", 10), limited("west", 60_000)],
		failover: true,
	});
	const initial = await sms.send(message);
	assert.ok(initial.type === "not_sent");
	assert.equal(initial.retryAfterMs, 1000);
	vi.advanceTimersByTime(400);
	const replay = await sms.send(message);
	assert.ok(replay.type === "not_sent");
	assert.equal(replay.retryAfterMs, 600);
});

test("a stalled store bounds shared requests and releases canceled replay listeners", async () => {
	const store = storage();
	const read = Promise.withResolvers<null>();
	const sms = createSms({
		baseURL,
		storage: { ...store, findByKey: () => read.promise },
		providers: [backup({})],
		concurrency: 1,
		queueLimit: 0,
		timeoutMs: 40,
	});
	const first = sms.send(message);
	const replay = sms.send(message);
	const signal = AbortSignal.abort();
	try {
		await assert.rejects(sms.send(message, signal), { name: "AbortError" });
		assert.equal(getEventListeners(signal, "abort").length, 0);
		const failures = Promise.all(
			[first, replay].map((p) => assert.rejects(p, { name: "TimeoutError" })),
		);
		await failures;
		await assert.rejects(sms.send(message), SmsBusyError);
	} finally {
		read.resolve(null);
		await Promise.allSettled([first, replay]);
	}
}, 2000);

test("a stalled retention task cannot block sends or start unbounded cleanup jobs", async () => {
	const pending = Promise.withResolvers<number>();
	let jobs = 0;
	const sms = createSms({
		baseURL,
		storage: {
			...storage(),
			prune() {
				jobs++;
				return pending.promise;
			},
		},
		providers: [backup({})],
		timeoutMs: 50,
	});
	try {
		for (let i = 0; i < 129; i++)
			assert.equal((await sms.send(message)).type, "accepted");
		assert.equal(jobs, 1);
	} finally {
		pending.resolve(0);
	}
}, 2000);

test("an empty query or fragment cannot swallow the callback path", () => {
	for (const suffix of ["?", "#"]) {
		assert.throws(
			() =>
				createSms({
					baseURL: baseURL + suffix,
					storage: storage(),
					providers: [backup({})],
				}),
			/HTTPS/,
		);
		assert.throws(
			() => backup({}).connect({ callbackUrl: callbackUrl + suffix }),
			/HTTPS/,
		);
	}
});

test("Africa's Talking fails over once to an eligible Twilio account and never retries an uncertain submission", async () => {
	vi.stubEnv("AFRICAS_TALKING_USERNAME", "acme");
	vi.stubEnv("AFRICAS_TALKING_API_KEY", "test-key");
	try {
		const store = storage();
		const providers = [
			africasTalking({ from: "ACME", countries: ["KE", "UG"] }),
			twilio({ from, countries: ["KE"] }),
		];
		const client = () =>
			createSms({ baseURL, storage: store, providers, failover: true });
		const sms = client();
		const kenya = { ...message, to: "+254712345678" };
		assert.deepEqual(sms.route({ to: "+256772123456" }).fallbacks, []);
		const api = nock("https://api.africastalking.com");
		const path = "/version1/messaging";
		const failure = (statusCode: number) => ({
			SMSMessageData: { Recipients: [{ number: kenya.to, statusCode }] },
		});
		api.post(path).reply(201, failure(407));
		capture().scope.reply(201, accepted);
		const sent = await Promise.all(
			Array.from({ length: 32 }, () => sms.send(kenya)),
		);
		assert.equal(sent[0]?.type, "accepted");
		assert.equal(sent[0]?.provider, "twilio");
		assert.ok(sent.every((entry) => entry.id === sent[0]?.id));
		assert.deepEqual(await client().send(kenya), sent[0]);
		api.post(path).reply(503, "busy");
		const uncertain = { ...kenya, idempotencyKey: "uncertain" };
		const lost = await sms.send(uncertain);
		assert.equal(lost.type, "unknown");
		assert.equal(lost.provider, "africas-talking");
		assert.deepEqual(await client().send(uncertain), lost);
		api.post(path).reply(201, failure(406));
		assert.equal(
			(await sms.send({ ...kenya, idempotencyKey: "blocked" })).type,
			"rejected",
		);
		const alternate = createSms({
			baseURL,
			storage: store,
			providers: [twilio({ from })],
		});
		assert.equal(await alternate.suppressions.has(kenya.to), true);
		assert.equal(
			(await alternate.send({ ...kenya, idempotencyKey: "another" })).type,
			"rejected",
		);
	} finally {
		vi.unstubAllEnvs();
	}
});

test("a rate limit permits one eligible fallback unless the response contains a receipt", async () => {
	const ng = { ...message, to: "+2348012345678" };
	const api = "https://api.ng.termii.com";
	const send = "/api/sms/send";
	const africa = "https://api.africastalking.com";
	const submit = "/version1/messaging";
	vi.stubEnv("TERMII_API_KEY", "test-key");
	vi.stubEnv("TERMII_BASE_URL", api);
	vi.stubEnv("AFRICAS_TALKING_API_KEY", "test-key");
	vi.stubEnv("AFRICAS_TALKING_USERNAME", "acme");
	try {
		const store = storage();
		const providers = [
			termii({ from: "ACME", countries: ["NG"] }),
			africasTalking({ from: "ACME", countries: ["NG", "KE"] }),
			twilio({ from }),
		];
		const client = () =>
			createSms({ baseURL, storage: store, providers, failover: true });
		const sms = client();
		assert.deepEqual(sms.route(ng), {
			country: "NG",
			provider: "termii",
			fallbacks: ["africas-talking", "twilio"],
		});
		assert.equal(
			sms.route({ to: "+254712345678" }).provider,
			"africas-talking",
		);
		nock(api)
			.post(send)
			.reply(429, { message: "Too Many Requests" }, { "Retry-After": "60" });
		nock(africa)
			.post(submit)
			.reply(201, {
				SMSMessageData: { Recipients: [{ number: ng.to, statusCode: 407 }] },
			});
		capture().scope.reply(201, accepted);
		const results = await Promise.all(
			Array.from({ length: 32 }, () => sms.send(ng)),
		);
		const sent = results[0]!;
		assert.equal(sent.provider, "twilio");
		assert.equal(sent.type, "accepted");
		assert.ok(results.every((r) => r.id === sent.id));
		assert.deepEqual(await client().send(ng), sent);
		const receipt = { code: "ok", message_id: "3017544054459083819856413" };
		nock(api).post(send).reply(429, receipt);
		const conflict = { ...ng, idempotencyKey: "conflict" };
		const lost = await sms.send(conflict);
		assert.equal(lost.provider, "termii");
		assert.equal(lost.type, "unknown");
		assert.deepEqual(await client().send(conflict), lost);
		nock(africa)
			.post(submit)
			.reply(429, {
				SMSMessageData: {
					Recipients: [
						{ number: "+254712345678", statusCode: 101, messageId: "ATXid_1" },
					],
				},
			});
		const other = await sms.send({
			...ng,
			to: "+254712345678",
			idempotencyKey: "kenya",
		});
		assert.equal(other.provider, "africas-talking");
		assert.equal(other.type, "unknown");

		nock(api).post(send).reply(200, receipt);
		const paid = await sms.send({ ...ng, idempotencyKey: "paid" });
		assert.equal(paid.provider, "termii");
		assert.equal(paid.type, "accepted");
		nock(api)
			.get("/api/sms/inbox")
			.query({ message_id: receipt.message_id, api_key: "test-key" })
			.reply(200, [{ ...receipt, status: "Delivered" }]);
		const updated = await Promise.all(
			Array.from({ length: 32 }, () => sms.messages.retrieve(paid.id)),
		);
		assert.ok(updated.every((r) => r?.status === "delivered"));
		assert.equal(
			(await client().messages.retrieve(paid.id))?.status,
			"delivered",
		);
	} finally {
		vi.unstubAllEnvs();
	}
});
