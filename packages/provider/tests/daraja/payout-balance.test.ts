import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { daraja } from "../../src/daraja";
import type { TransactionStatusResultBody } from "../../src/daraja/api/contracts";

const signal = new AbortController().signal;
const env = {
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "pass-key",
	DARAJA_CONSUMER_KEY: "key",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_CALLBACK_TOKEN_SECRET: "test-secret-for-shop-daraja-callbacks",
	DARAJA_B2C_INITIATOR_NAME: "sender",
	DARAJA_B2C_SECURITY_CREDENTIAL: "test-credential",
	DARAJA_CALLBACK_SOURCE_IPS: "203.0.113.8",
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
const payout = {
	reference: "payout-1",
	idempotencyKey: "payout-1",
	money: { amount: 1000, currency: "KES" as const },
	destination: "0708374149",
};
const ids = {
	OriginatorConversationID: payout.reference,
	ConversationID: "conversation-1",
};
const ack = { ...ids, ResponseCode: "0", ResponseDescription: "Accepted" };
const complete = {
	...ids,
	ResultType: 0,
	ResultCode: 0,
	ResultDesc: "Completed",
	TransactionID: "NLJ7RT61SV",
};
function paid(amount = 10, phone = "254708374149") {
	return {
		...complete,
		ResultParameters: {
			ResultParameter: [
				{ Key: "TransactionAmount", Value: amount },
				{ Key: "TransactionReceipt", Value: complete.TransactionID },
				{ Key: "ReceiverPartyPublicName", Value: phone + " - John Doe" },
				{ Key: "TransactionCompletedDateTime", Value: "19.12.2019 11:45:50" },
			],
		},
	};
}
const requests: Record<string, string>[] = [];
let reply: () => Response;
beforeEach(() => {
	requests.length = 0;
	reply = () => Response.json(ack);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "test", expires_in: 3600 });
		requests.push({ ...JSON.parse(String(init.body)), url });
		return reply();
	});
});
afterEach(() => vi.unstubAllGlobals());
async function receive(
	name: "balance" | "payout",
	result: TransactionStatusResultBody["Result"],
	key = "ResultURL",
	overrides: Record<string, string> = {},
) {
	const restart = await connect(overrides);
	const callback = restart.callbacks.find((c) => c.name === name)!;
	return callback.dispatch(
		{
			query: new URL(requests[0]![key]!).searchParams,
			sourceIp: "203.0.113.8",
			receivedAt: new Date(),
			headers: new Headers(),
			body: new TextEncoder().encode(JSON.stringify({ Result: result })),
		},
		signal,
	);
}

test("only explicit, complete same-account B2C configuration enables payouts and automatic callback relays", async () => {
	const off = {
		DARAJA_B2C_INITIATOR_NAME: "",
		DARAJA_B2C_SECURITY_CREDENTIAL: "",
	};
	const collect = await connect(off);
	expect(collect.callbacks.map((c) => c.name)).toEqual(["stk", "reversal"]);
	expect(collect.payout).toBeUndefined();
	expect(collect.funding).toBeUndefined();
	const primary = {
		...off,
		DARAJA_INITIATOR_NAME: "primary",
		DARAJA_SECURITY_CREDENTIAL: "primary-credential",
	};
	const refund = await connect(primary);
	expect(refund.payout).toBeUndefined();
	expect(refund.callbacks.map((c) => c.name)).toEqual([
		"stk",
		"reversal",
		"balance",
	]);
	const combined = await connect({
		...primary,
		DARAJA_B2C_SHORT_CODE: "174379",
	});
	expect(combined.payout).toBeDefined();
	const utility = { name: "Utility Account", maxAgeMs: 900000 };
	expect(combined.funding).toEqual({ refund: utility, payout: utility });
	const till = await connect({
		...primary,
		DARAJA_B2C_SHORT_CODE: "174379",
		DARAJA_TILL_NUMBER: "123456",
		DARAJA_TRANSACTION_TYPE: "till",
	});
	expect(till.funding).toEqual({
		refund: { ...utility, name: "Working Account" },
		payout: utility,
	});
	expect(combined.callbacks.map((c) => c.name)).toEqual([
		"stk",
		"reversal",
		"payout",
		"balance",
	]);
	for (const callback of combined.callbacks) {
		if (callback.relay.delivery !== "queue")
			throw new Error("Expected a queued event.");
		expect(callback.relay.allowedIps).toEqual(
			expect.arrayContaining(["196.201.214.200", "203.0.113.8"]),
		);
		expect(callback.relay.responseBody).toBe(
			JSON.stringify({ ResultCode: 0, ResultDesc: "Accepted" }),
		);
	}
	await expect(connect({ DARAJA_B2C_SHORT_CODE: "124578" })).rejects.toThrow(
		"must match",
	);
	await expect(connect({ DARAJA_B2C_CONSUMER_KEY: "key" })).rejects.toThrow(
		"together",
	);
	await expect(
		connect({ DARAJA_B2C_SECURITY_CREDENTIAL: "   " }),
	).rejects.toThrow("DARAJA_B2C_SECURITY_CREDENTIAL");
});

test("payout resolves only from matching signed acceptance and final recipient, amount and receipt", async () => {
	const provider = await connect();
	expect(provider.normalizeRecipient!(payout.destination)).toBe("254708374149");
	expect(provider.payoutRules?.KES).toEqual({
		step: 100,
		min: 100,
		max: 25000000,
	});
	const sent = await provider.payout!.send(payout, signal);
	if (sent.type !== "started" || !sent.evidence)
		throw new Error("Expected payout acknowledgement");
	expect(requests[0]).toMatchObject({
		url: "https://sandbox.safaricom.co.ke/mpesa/b2c/v3/paymentrequest",
		PartyA: "174379",
		PartyB: "254708374149",
		Amount: 10,
		CommandID: "BusinessPayment",
		InitiatorName: "sender",
		OriginatorConversationID: payout.reference,
	});
	const query = (...evidence: string[]) =>
		provider.payout!.query(
			{
				reference: payout.reference,
				providerReference: sent.providerReference,
				evidence,
			},
			signal,
		);
	async function event(result: TransactionStatusResultBody["Result"]) {
		const res = await receive("payout", result);
		if (res.type !== "event" || !res.evidence)
			throw new Error("Expected a payout hint");
		expect(res.facts).toEqual([
			{ type: "payout_hint", providerReference: ids.ConversationID },
		]);
		return res.evidence;
	}
	const evidence = await event(paid());
	expect(
		await query(
			sent.evidence,
			await event({ ...complete, ResultCode: "500.002.1001" }),
		),
	).toMatchObject({ status: "review" });
	expect(await query(sent.evidence)).toEqual({ status: "pending" });
	expect(await query(evidence)).toEqual({ status: "pending" });
	expect(await query(sent.evidence, evidence, evidence)).toMatchObject({
		status: "succeeded",
		account: "174379",
		money: payout.money,
		destination: payout.destination,
		transactionId: complete.TransactionID,
		occurredAt: new Date("2019-12-19T08:45:50Z"),
	});
	for (const mismatch of [
		paid(11),
		paid(10, "254708374150"),
		complete,
		{ ...paid(), ResultCode: 1 },
	]) {
		expect(await query(sent.evidence, await event(mismatch))).toMatchObject({
			status: "review",
		});
	}
	expect(
		await query(sent.evidence, await event({ ...complete, ResultCode: 1 })),
	).toMatchObject({ status: "failed", providerCode: "1" });
	expect(
		await receive("payout", {
			...paid(),
			OriginatorConversationID: "different",
		}),
	).toEqual({ type: "untrusted" });
	expect(
		await receive("payout", paid(), "ResultURL", {
			DARAJA_BUSINESS_SHORT_CODE: "123456",
		}),
	).toEqual({ type: "untrusted" });
	expect(await receive("balance", paid())).toEqual({ type: "untrusted" });
	expect(await receive("payout", paid(), "QueueTimeOutURL")).toMatchObject({
		eventId: expect.any(String),
		facts: [],
	});
	expect(requests).toHaveLength(1);
});

test("invalid payouts stay local and an uncertain transfer is never repeated", async () => {
	const provider = await connect();
	for (const amount of [101, 25000100])
		expect(
			await provider.payout!.send(
				{ ...payout, money: { ...payout.money, amount } },
				signal,
			),
		).toMatchObject({ type: "refused" });
	expect(
		await provider.payout!.send({ ...payout, destination: "1234" }, signal),
	).toMatchObject({ type: "refused" });
	expect(requests).toHaveLength(0);
	reply = () => Response.json({ errorCode: "401.002.01" }, { status: 401 });
	expect(await provider.payout!.send(payout, signal)).toEqual({
		type: "outcome_unknown",
	});
	expect(requests).toHaveLength(1);
});

test("balance keeps distinct same-currency accounts and rejects partial or duplicate reports", async () => {
	const provider = await connect();
	const started = await provider.maintenance!.balance!(
		{ reference: "report-1" },
		signal,
	);
	expect(started).toMatchObject({
		type: "started",
		reference: ids.OriginatorConversationID,
		providerReference: ids.ConversationID,
		evidence: expect.any(String),
	});
	if (started.type !== "started") throw new Error("Missing acknowledgement");
	expect(requests[0]).toMatchObject({
		url: "https://sandbox.safaricom.co.ke/mpesa/accountbalance/v1/query",
		PartyA: "174379",
		CommandID: "AccountBalance",
		Initiator: "sender",
	});
	const account = "Working Account|KES|700000.00|690000.01|9999.99|0.00";
	const charges = "Charges Paid Account|KES|-1540.00|-1540.00|0.00|0.00";
	const report = (value: string) =>
		receive("balance", {
			...complete,
			ResultParameters: {
				ResultParameter: [
					{ Key: "AccountBalance", Value: value },
					{ Key: "BOCompletedTime", Value: 20220221121544 },
				],
			},
		});
	const asOf = new Date("2022-02-21T09:15:44Z");
	expect(await report(account + "&" + charges)).toMatchObject({
		type: "event",
		reference: "report-1",
		evidence: started.evidence,
		facts: [
			{
				type: "balance",
				account: "174379",
				name: "Working Account",
				money: { currency: "KES", amount: 69000001 },
				asOf,
			},
			{
				type: "balance",
				account: "174379",
				name: "Charges Paid Account",
				money: { currency: "KES", amount: -154000 },
				asOf,
			},
		],
	});
	for (const invalid of [account, "malformed"])
		expect(await report(account + "&" + invalid)).toEqual({
			type: "untrusted",
		});
});

test("a completed payout reports only the balances present in that result", async () => {
	const provider = await connect();
	await provider.payout!.send(payout, signal);
	const result = paid();
	result.ResultParameters.ResultParameter.push(
		{ Key: "B2CWorkingAccountAvailableFunds", Value: "1410.25" },
		{ Key: "B2CChargesPaidAccountAvailableFunds", Value: "-1540.00" },
	);
	const asOf = new Date("2019-12-19T08:45:50Z");
	expect(await receive("payout", result)).toMatchObject({
		type: "event",
		facts: [
			{ type: "payout_hint", providerReference: ids.ConversationID },
			{
				type: "balance",
				account: "174379",
				name: "Working Account",
				asOf,
				money: { currency: "KES", amount: 141025 },
			},
			{
				type: "balance",
				account: "174379",
				name: "Charges Paid Account",
				asOf,
				money: { currency: "KES", amount: -154000 },
			},
		],
	});
});

test.each(["health", "payout"])(
	"a concurrent payout uses the fresh grant when %s starts first",
	async (first) => {
		const renewal = Promise.withResolvers<Response>();
		const posted: (string | null)[] = [];
		let grants = 0;
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			if (init.method === "GET") {
				if (++grants === 1) return Response.json({ access_token: "first" });
				return renewal.promise;
			}
			posted.push(new Headers(init.headers).get("Authorization"));
			return Response.json(ack);
		});
		const shop = await connect();
		const send = () => shop.payout!.send(payout, signal);
		expect((await send()).type).toBe("started");
		const checkHealth = () =>
			shop.maintenance!.health!({ network: "mpesa" }, signal);
		const earlier = first === "payout" ? send() : undefined;
		const check = checkHealth();
		const waiting = earlier ?? send();
		renewal.resolve(
			Response.json({ access_token: "replacement", expires_in: "3599" }),
		);
		expect((await check).status).toBe("passed");
		expect((await waiting).type).toBe("started");
		expect((await send()).type).toBe("started");
		expect(grants).toBe(2);
		expect(posted).toEqual([
			"Bearer first",
			"Bearer replacement",
			"Bearer replacement",
		]);
	},
);

test("a refused health check stops payouts from using a previously accepted grant", async () => {
	let grants = 0;
	let posts = 0;
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		if (init.method === "GET")
			return ++grants === 1
				? Response.json({ access_token: "first" })
				: new Response(null, { status: 401 });
		posts++;
		return Response.json(ack);
	});
	const shop = await connect();
	expect((await shop.payout!.send(payout, signal)).type).toBe("started");
	expect(await shop.maintenance!.health!({}, signal)).toMatchObject({
		status: "failed",
		code: "DARAJA_CREDENTIALS_REJECTED",
	});
	expect((await shop.payout!.send(payout, signal)).type).toBe("not_sent");
	expect({ grants, posts }).toEqual({ grants: 2, posts: 1 });
});

test.each(["cancelled", "lost"])(
	"a %s health reply retires the previous grant",
	async (outcome) => {
		let grants = 0;
		const posted: (string | null)[] = [];
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			if (init.method === "GET") {
				grants++;
				if (grants === 2 && outcome === "lost")
					throw new Error("Connection lost after the grant was issued");
				return Response.json({ access_token: "grant-" + grants });
			}
			posted.push(new Headers(init.headers).get("Authorization"));
			return Response.json(ack);
		});
		const shop = await connect();
		await shop.payout!.send(payout, signal);
		const controller = new AbortController();
		const check = shop.maintenance!.health!({}, controller.signal);
		if (outcome === "cancelled") controller.abort();
		expect((await check).status).toBe("inconclusive");
		expect((await shop.payout!.send(payout, signal)).type).toBe("started");
		expect(posted).toEqual(["Bearer grant-1", "Bearer grant-3"]);
	},
);
