import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import nock from "nock";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { createSms, previewSmsRoute } from "../src/index.js";
import { mobileSasa } from "../src/mobilesasa/index.js";
import { sqliteStorage } from "../src/sqlite.js";

nock.disableNetConnect();
afterAll(() => nock.enableNetConnect());
afterEach(() => {
	vi.unstubAllEnvs();
	const outstanding = nock.pendingMocks();
	nock.cleanAll();
	expect(outstanding).toEqual([]);
});

const host = "https://api.mobilesasa.com";
const path = "/v2/send/message";
const token = "mbs_example_only";
const secret = "test-webhook-secret";
const baseURL = "https://example.invalid/billing";
const callbackUrl = baseURL + "/sms/mobilesasa/status";
const messageId = "09bf0f69-70e3-493f-a47a-9485c26f88f1";
const accepted = {
	status: true,
	responseCode: "0200",
	message: "Accepted",
	messageId,
};
const message = {
	to: "+254712345678",
	text: "Invoice 42 paid. Asante!",
	idempotencyKey: "invoice:42",
	id: "sms_019a4527-8225-77de-942e-a7315b30ffea",
	attemptId: "e8cab402-ecd2-411c-a080-b17f8579823d",
};
const signal = new AbortController().signal;
const route = mobileSasa({ from: "Acme", countries: ["KE"] });
function connect() {
	vi.stubEnv("MOBILESASA_TOKEN", token);
	vi.stubEnv("MOBILESASA_WEBHOOK_SECRET", undefined);
	return route.connect({ callbackUrl });
}

test("Mobile Sasa validates the sender and isolates each account before sending", () => {
	expect(previewSmsRoute(route, { to: message.to }).provider).toBe(
		"mobilesasa",
	);
	expect(() => previewSmsRoute(route, { to: "+14155550100" })).toThrow();
	for (const from of ["", "Ac me", "abcdefghijkl"])
		expect(() => mobileSasa({ from })).toThrow();
	const account = mobileSasa({ from: "Acme", key: "east" });
	vi.stubEnv("MOBILESASA_EAST_TOKEN", undefined);
	expect(() => account.connect({ callbackUrl })).toThrow(
		/MOBILESASA_EAST_TOKEN/,
	);
	vi.stubEnv("MOBILESASA_EAST_TOKEN", "bad token");
	expect(() => account.connect({ callbackUrl })).toThrow(
		/MOBILESASA_EAST_TOKEN/,
	);
	vi.stubEnv("MOBILESASA_EAST_TOKEN", "mbs_second");
	const first = connect();
	expect(first.accountScope).not.toContain(token);
	expect(first.accountScope).not.toBe(
		account.connect({ callbackUrl }).accountScope,
	);
});

test("Mobile Sasa keeps the full Unicode message and tracks the attempt without sharing the idempotency key", async () => {
	const provider = connect();
	const text = "Risiti ✓ ".repeat(1000);
	nock(host)
		.matchHeader("authorization", "Bearer " + token)
		.matchHeader("content-type", "application/json")
		.post(path, {
			senderID: "Acme",
			phone: message.to,
			message: text,
			trackingId: message.id + "." + message.attemptId,
		})
		.reply(200, accepted);
	expect(await provider.send({ ...message, text }, signal)).toEqual({
		type: "accepted",
		providerMessageId: messageId,
	});
	expect(provider.verifyWebhook).toBeUndefined();
});

test("ambiguous replies never authorize a second submission", async () => {
	const provider = connect();
	for (const [code, data] of [
		[200, { status: true, responseCode: "0200" }],
		[200, { ...accepted, status: false }],
		[200, { ...accepted, responseCode: "0409" }],
		[200, { ...accepted, messageId: "" }],
		[200, "invalid JSON"],
		[200, { ...accepted, message: "x".repeat(65536) }],
		[429, accepted],
		[503, "service unavailable"],
	] as const) {
		nock(host).post(path).reply(code, data);
		expect(await provider.send(message, signal)).toEqual({ type: "unknown" });
	}
});

test("Mobile Sasa distinguishes explicit refusals, opt-outs and rate limits", async () => {
	const provider = connect();
	for (const [code, responseCode, detail, reason] of [
		[200, "0401", "Unauthorized", "authentication"],
		[200, "0402", "Insufficient balance", "provider_rejected"],
		[409, "0409", "Duplicate", "provider_rejected"],
		[422, "0422", "Invalid phone", "provider_rejected"],
		[
			422,
			"0422",
			"The phone has opted out of messages from this sender.",
			"opted_out",
		],
	] as const) {
		nock(host)
			.post(path)
			.reply(code, { status: false, responseCode, message: detail });
		expect(await provider.send(message, signal)).toEqual({
			type: "rejected",
			reason,
		});
	}
	nock(host)
		.post(path)
		.reply(
			429,
			{ status: false, responseCode: "0429" },
			{ "Retry-After": "6" },
		);
	expect(await provider.send(message, signal)).toEqual({
		type: "not_sent",
		reason: "rate_limited",
		retryAfterMs: 6000,
	});
});

test("the delivery lookup distinguishes carrier acceptance from final delivery", async () => {
	const lookup = connect().getDelivery!;
	for (const [label, status] of [
		["Sent", "sent"],
		["Delivered", "delivered"],
		["Expired", "undelivered"],
		["Unreachable", "undelivered"],
		["Rejected", "failed"],
		["Failed", "failed"],
	]) {
		nock(host)
			.matchHeader("authorization", "Bearer " + token)
			.post("/v1/dlr", { messageId })
			.reply(200, { status: true, responseCode: "0200", message: label });
		expect(await lookup(messageId, signal)).toEqual({
			providerMessageId: messageId,
			status,
		});
	}
	nock(host).post("/v1/dlr", { messageId }).reply(404);
	expect(await lookup(messageId, signal)).toBeNull();
	for (const body of [
		{ ...accepted, message: "unknown" },
		{ ...accepted, message: "Delivered", messageId: "other" },
	]) {
		nock(host).post("/v1/dlr", { messageId }).reply(200, body);
		await expect(lookup(messageId, signal)).rejects.toThrow(/did not confirm/);
	}
	await expect(lookup(messageId, AbortSignal.abort())).rejects.toMatchObject({
		name: "AbortError",
	});
});

function callbackRequest(body: BodyInit, time: number, mac: string) {
	const init = {
		method: "POST",
		duplex: "half" as const,
		headers: {
			"Content-Type": "application/json",
			"X-MobileSasa-Signature": "t=" + time + ",v1=" + mac,
		},
		body,
	};
	return new Request(callbackUrl, init);
}

test("only a fresh signed report for the stored attempt can mark a text delivered", async () => {
	vi.stubEnv("MOBILESASA_TOKEN", token);
	vi.stubEnv("MOBILESASA_WEBHOOK_SECRET", secret);
	const db = new DatabaseSync(":memory:");
	try {
		const storage = sqliteStorage(db, "acme");
		const client = createSms({ baseURL, providers: [route], storage });
		const { to, text, idempotencyKey } = message;
		let trackingId = "";
		nock(host)
			.post(path, (body) => {
				const send = z
					.object({
						trackingId: z.string(),
						callbackUrl: z.literal(callbackUrl),
					})
					.parse(body);
				trackingId = send.trackingId;
				return true;
			})
			.reply(200, accepted);
		const result = await client.send({ to, text, idempotencyKey });
		expect(result.type).toBe("accepted");
		const now = Math.floor(Date.now() / 1000);
		const report = (
			id: string,
			time = now,
			key = secret,
			reference = messageId,
		) => {
			const body = JSON.stringify(
				{
					reference,
					trackingId: id,
					status: "Delivered",
					isFromSandBox: false,
				},
				null,
				2,
			);
			const mac = createHmac("sha256", key)
				.update(time + "." + body)
				.digest("hex");
			return client.handler(callbackRequest(body, time, mac));
		};
		expect((await report("x".repeat(65536))).status).toBe(413);
		expect((await report("invalid")).status).toBe(400);
		expect((await report(trackingId, now, "other")).status).toBe(400);
		expect((await report(trackingId, now - 360)).status).toBe(400);
		expect((await report(trackingId, now + 360)).status).toBe(400);
		expect((await report(result.id + "." + message.attemptId)).status).toBe(
			404,
		);
		expect((await report(trackingId, now, secret, "wrong")).status).toBe(409);
		expect(
			(await client.messages.retrieve(result.id, { refresh: false }))?.status,
		).toBe("accepted");
		expect((await report(trackingId)).status).toBe(204);
		expect((await report(trackingId)).status).toBe(204);
		expect(
			(await client.messages.retrieve(result.id, { refresh: false }))?.status,
		).toBe("delivered");
	} finally {
		db.close();
	}
});

test("the client timeout cancels a stalled callback and frees the only verification slot", async () => {
	vi.stubEnv("MOBILESASA_TOKEN", token);
	vi.stubEnv("MOBILESASA_WEBHOOK_SECRET", secret);
	const db = new DatabaseSync(":memory:");
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	try {
		const client = createSms({
			baseURL,
			providers: [route],
			storage: sqliteStorage(db, "acme"),
			concurrency: 1,
			timeoutMs: 50,
		});
		const cancel = vi.fn();
		const time = Math.floor(Date.now() / 1000);
		const body = new ReadableStream<Uint8Array>({ cancel });
		const response = client.handler(
			callbackRequest(body, time, "0".repeat(64)),
		);
		await vi.advanceTimersByTimeAsync(50);
		expect((await response).status).toBe(503);
		expect(cancel).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
		const next = new Request(callbackUrl, { method: "POST" });
		expect((await client.handler(next)).status).toBe(400);
	} finally {
		vi.useRealTimers();
		db.close();
	}
});

test("signed callbacks preserve Unicode characters split across network chunks", async () => {
	vi.stubEnv("MOBILESASA_TOKEN", token);
	vi.stubEnv("MOBILESASA_WEBHOOK_SECRET", secret);
	const provider = route.connect({ callbackUrl });
	const report = JSON.stringify({
		trackingId: message.id + "." + message.attemptId,
		reference: messageId,
		status: "Delivered",
		description: "Risiti ✓",
	});
	const time = Math.floor(Date.now() / 1000);
	const mac = createHmac("sha256", secret)
		.update(time + "." + report)
		.digest("hex");
	const body = new ReadableStream<Uint8Array>({
		start(stream) {
			for (const byte of new TextEncoder().encode(report))
				stream.enqueue(Uint8Array.of(byte));
			stream.close();
		},
	});
	const verified = await provider.verifyWebhook!(
		callbackRequest(body, time, mac),
	);
	expect(verified?.delivery).toEqual({
		providerMessageId: messageId,
		status: "delivered",
	});
});
