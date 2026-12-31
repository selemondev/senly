import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { daraja } from "../../src/daraja";
import type { TransactionStatusResultBody } from "../../src/daraja/api/contracts";

const signal = new AbortController().signal;
const env = {
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-passkey",
	DARAJA_CONSUMER_KEY: "test-key",
	DARAJA_CONSUMER_SECRET: "test-secret",
	DARAJA_CALLBACK_TOKEN_SECRET: "test-secret-for-shop-reversal-callbacks",
	DARAJA_INITIATOR_NAME: "shop",
	DARAJA_SECURITY_CREDENTIAL: "test-credential",
};
function connect(overrides: Record<string, string> = {}) {
	const vars = new Map(Object.entries({ ...env, ...overrides }));
	return daraja().connect({
		key: "store",
		mode: "test",
		baseURL: "https://store.test/api",
		readEnv: (name) => vars.get(name),
	});
}
const refund = {
	reference: "refund-1",
	idempotencyKey: "refund-1",
	money: { amount: 15000, currency: "KES" as const },
	originalTransactionId: "SKC82PACB8",
};
const ids = {
	OriginatorConversationID: "request-1",
	ConversationID: "conversation-1",
};
const ack = { ...ids, ResponseCode: "0", ResponseDescription: "Accepted" };
const params = [
	{ Key: "Amount", Value: 150 },
	{ Key: "TransCompletedTime", Value: 20211114132711 },
	{ Key: "OriginalTransactionID", Value: refund.originalTransactionId },
];
const success = {
	...ids,
	ResultType: 0,
	ResultCode: 0,
	ResultDesc: "Completed",
	TransactionID: "SKE52PAWR9",
	ResultParameters: { ResultParameter: params },
};
let reply: () => Response;
const requests: Record<string, string>[] = [];
beforeEach(() => {
	requests.length = 0;
	reply = () => Response.json(ack);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "test", expires_in: 3600 });
		if (url !== "https://sandbox.safaricom.co.ke/mpesa/reversal/v1/request")
			throw new Error("Unexpected endpoint");
		requests.push(JSON.parse(String(init.body)));
		return reply();
	});
});
afterEach(() => vi.unstubAllGlobals());

async function start() {
	const provider = await connect();
	const started = await provider.refund!.send(refund, signal);
	if (started.type !== "started" || !started.evidence)
		throw new Error("Expected accepted refund");
	const accepted = started.evidence;
	const restarted = await connect();
	const callback = restarted.callbacks.find((c) => c.name === "reversal")!;
	const url = new URL(requests[0]!.ResultURL!);
	const request = {
		headers: new Headers(),
		query: url.searchParams,
		sourceIp: "196.201.214.200",
		receivedAt: new Date(),
		body: new TextEncoder().encode(JSON.stringify({ Result: success })),
	};
	const receive = (result: TransactionStatusResultBody["Result"]) =>
		callback.dispatch(
			{
				...request,
				body: new TextEncoder().encode(JSON.stringify({ Result: result })),
			},
			signal,
		);
	async function event(result: TransactionStatusResultBody["Result"]) {
		const response = await receive(result);
		if (response.type !== "event" || !response.evidence)
			throw new Error("Expected final callback");
		return { ...response, evidence: response.evidence };
	}
	const query = (...evidence: string[]) =>
		restarted.refund!.query(
			{
				reference: refund.reference,
				providerReference: started.providerReference,
				evidence,
			},
			signal,
		);
	return { accepted, callback, request, event, receive, query };
}

test("collect remains available without an initiator and incomplete reversal credentials fail at connect", async () => {
	const collect = await connect({
		DARAJA_INITIATOR_NAME: "",
		DARAJA_SECURITY_CREDENTIAL: "",
	});
	expect(collect.collect).toBeDefined();
	expect(collect.refund).toBeUndefined();
	await expect(connect({ DARAJA_INITIATOR_NAME: "" })).rejects.toThrow(
		"DARAJA_INITIATOR_NAME",
	);
	await expect(connect({ DARAJA_SECURITY_CREDENTIAL: "   " })).rejects.toThrow(
		"DARAJA_SECURITY_CREDENTIAL",
	);
	await expect(connect({ DARAJA_INITIATOR_PASSWORD: "pass" })).rejects.toThrow(
		"DARAJA_INITIATOR_PASSWORD",
	);
});

test("settles once from matching acknowledgement and signed final callback evidence after restart", async () => {
	const { accepted, event, query } = await start();
	expect(requests[0]).toMatchObject({
		Amount: 150,
		TransactionID: "SKC82PACB8",
		CommandID: "TransactionReversal",
		ReceiverParty: "174379",
		Initiator: "shop",
		SecurityCredential: "test-credential",
		RecieverIdentifierType: "11",
	});
	const result = await event(success);
	expect(result).toMatchObject({
		reference: refund.reference,
		facts: [{ type: "refund_hint", providerReference: "request-1" }],
	});
	expect((await event(success)).eventId).toBe(result.eventId);
	expect(await query(accepted)).toEqual({ status: "pending" });
	expect(await query(result.evidence)).toEqual({ status: "pending" });
	expect(await query(result.evidence, accepted, result.evidence)).toEqual({
		status: "succeeded",
		reference: refund.reference,
		providerReference: "request-1",
		account: "174379",
		money: refund.money,
		originalTransactionId: "SKC82PACB8",
		transactionId: "SKE52PAWR9",
		occurredAt: new Date("2021-11-14T10:27:11Z"),
	});
	expect(requests).toHaveLength(1);
});

test("a timeout or interim result cannot become proof, and an untrusted callback cannot target a refund", async () => {
	const { request, callback, receive } = await start();
	const timeout = new URL(requests[0]!.QueueTimeOutURL!);
	expect(
		await callback.dispatch(
			{ ...request, query: timeout.searchParams },
			signal,
		),
	).toMatchObject({ type: "event", facts: [] });
	expect(await receive({ ...success, ResultType: 1 })).toMatchObject({
		type: "event",
		facts: [],
	});
	for (const patch of [
		{ sourceIp: "192.0.2.1" },
		{ query: new URLSearchParams() },
		{ receivedAt: new Date(Date.now() + 86401000) },
	]) {
		expect(await callback.dispatch({ ...request, ...patch }, signal)).toEqual({
			type: "untrusted",
		});
	}
	const other = await connect({ DARAJA_BUSINESS_SHORT_CODE: "123456" });
	expect(
		await other.callbacks
			.find((c) => c.name === "reversal")!
			.dispatch(request, signal),
	).toEqual({ type: "untrusted" });
	expect(
		await receive({
			...success,
			ResultParameters: {
				ResultParameter: [...params, { Key: "Amount", Value: 2 }],
			},
		}),
	).toEqual({ type: "untrusted" });
});

test("a conflicting conversation, payment, amount or second final result requires review", async () => {
	const { accepted, event, query } = await start();
	for (const result of [
		{ ...success, ResultCode: "R000002" },
		{ ...success, ConversationID: "another" },
		{ ...success, OriginatorConversationID: "another" },
		{
			...success,
			ResultParameters: { ResultParameter: [{ Key: "Amount", Value: 100 }] },
		},
		{
			...success,
			ResultParameters: {
				ResultParameter: [{ Key: "OriginalTransactionID", Value: "another" }],
			},
		},
	])
		expect(await query(accepted, (await event(result)).evidence)).toEqual({
			status: "review",
			reason: "conflicting_evidence",
		});
	const good = (await event(success)).evidence;
	expect(await query(accepted, good + "x")).toMatchObject({ status: "review" });
	expect(
		await query(
			accepted,
			good,
			(await event({ ...success, TransactionID: "another" })).evidence,
		),
	).toMatchObject({ status: "review" });
});

test("only a definitive rejection fails a refund", async () => {
	const { accepted, event, query } = await start();
	const status = async (ResultCode: string) =>
		query(
			accepted,
			(
				await event({
					...ids,
					ResultCode,
					ResultType: 0,
					ResultDesc: "Result",
					TransactionID: "SKE0000000",
				})
			).evidence,
		);
	expect(await status("R000002")).toMatchObject({
		status: "failed",
		providerCode: "R000002",
		money: refund.money,
		originalTransactionId: "SKC82PACB8",
	});
	for (const code of ["R000001", "unknown", "0"])
		expect(await status(code)).toMatchObject({ status: "review" });
});

test("a fractional shilling is refused before dispatch", async () => {
	const provider = await connect();
	expect(
		await provider.refund!.send(
			{ ...refund, money: { amount: 151, currency: "KES" } },
			signal,
		),
	).toMatchObject({ type: "refused" });
	expect(requests).toHaveLength(0);
});

test("a transport failure or rejected token cannot cause a second reversal", async () => {
	const provider = await connect();
	reply = () => {
		throw new Error("Lost response");
	};
	expect(await provider.refund!.send(refund, signal)).toEqual({
		type: "outcome_unknown",
	});
	reply = () => Response.json({ errorCode: "401.002.01" }, { status: 401 });
	expect(
		await provider.refund!.send(
			{ ...refund, reference: "refund-2", idempotencyKey: "refund-2" },
			signal,
		),
	).toEqual({ type: "outcome_unknown" });
	expect(requests).toHaveLength(2);
});
