import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createProviderRegistry, type ProviderRegistry } from "../../src";
import { daraja } from "../../src/daraja";
import { SANDBOX_PASS_KEY } from "../../src/daraja/api/protocol";

const signal = new AbortController().signal;
const baseURL = "https://shop.example/api";
const ids = {
	MerchantRequestID: "merchant-1",
	CheckoutRequestID: "checkout-1",
};
const ack = { ResponseCode: "0", ...ids };
const payment = {
	sessionId: "session",
	money: { amount: 15000, currency: "KES" as const },
};
const reference = "attempt.with.a.long.reference";
const phone = "254712345678";
const config = {
	DARAJA_BUSINESS_SHORT_CODE: "174379",
	DARAJA_PASS_KEY: "test-key",
	DARAJA_CONSUMER_KEY: "key",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_CALLBACK_TOKEN_SECRET: "a-test-secret-unique-to-the-store",
	DARAJA_TRANSACTION_TYPE: "",
	DARAJA_CALLBACK_SOURCE_IPS: "",
	DARAJA_TILL_NUMBER: "",
};
const requests: Record<string, string>[] = [];
let reply: () => Response | Promise<Response> = () => Response.json(ack);
let query = { ...ack, ResultCode: "0" };
const connect = () =>
	createProviderRegistry({
		providers: { store: daraja() },
		mode: "test",
		baseURL,
	});

beforeEach(() => {
	for (const [name, value] of Object.entries(config)) vi.stubEnv(name, value);
	requests.length = 0;
	reply = () => Response.json(ack);
	query = { ...ack, ResultCode: "0" };
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
			throw new Error("Unexpected host");
		if (init.method === "GET")
			return Response.json({ access_token: "fake", expires_in: 3600 });
		const body = JSON.parse(String(init.body));
		requests.push(body);
		if (url.endsWith("/query")) return Response.json(query);
		return reply();
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

function choice(registry: ProviderRegistry, amount = payment.money.amount) {
	const quote = { ...payment, money: { ...payment.money, amount } };
	return {
		...quote,
		optionId: registry.payments.options(quote)[0]!.id,
		reference,
		idempotencyKey: "once",
		payer: { phone: "0712 345 678" },
	};
}

function notification() {
	const url = new URL(requests[0]!.CallBackURL!);
	return {
		path: url.pathname,
		method: "POST",
		sourceIp: "196.201.214.200",
		receivedAt: new Date(),
		headers: new Headers(),
		query: url.searchParams,
		body: body(),
	};
}

async function start() {
	const registry = await connect();
	const plan = await registry.payments.prepare(choice(registry));
	if (plan.type !== "ready") throw new Error("Expected a prepared attempt");
	const started = await registry.payments.collect(plan.attempt, signal);
	if (started.type !== "started" || !started.evidence)
		throw new Error("Expected an accepted prompt");
	const check = {
		...plan.attempt,
		providerReference: started.providerReference,
	};
	const received = notification();
	async function callback(payload: Uint8Array) {
		const result = await registry.dispatch(
			{ ...received, body: payload },
			signal,
		);
		if (result.type !== "event" || !result.event.evidence)
			throw new Error("Expected a verified event");
		return { ...result.event, evidence: result.event.evidence };
	}
	return {
		registry,
		started,
		received,
		callback,
		check,
		accepted: started.evidence,
		verify: (...evidence: string[]) =>
			registry.payments.query({ ...check, evidence }, signal),
	};
}

const items: { Name: string; Value: string | number }[] = [
	{ Name: "PhoneNumber", Value: phone },
	{ Name: "TransactionDate", Value: 20261223123456 },
	{ Name: "Amount", Value: 150 },
	{ Name: "MpesaReceiptNumber", Value: "ABC1234567" },
];

function body(metadata = items, patch: Record<string, string | number> = {}) {
	return new TextEncoder().encode(
		JSON.stringify({
			Body: {
				stkCallback: {
					...ids,
					ResultCode: 0,
					ResultDesc: "Success",
					CallbackMetadata: { Item: metadata },
					...patch,
				},
			},
		}),
	);
}

test("prompts require a Kenyan phone and whole KES within the transaction limit", async () => {
	const registry = await connect();
	const { payments } = registry;
	expect(
		payments.options({ ...payment, money: { amount: 15000, currency: "USD" } }),
	).toEqual([]);
	expect(await payments.prepare({ ...choice(registry), payer: {} })).toEqual({
		type: "needs_input",
		field: "phone",
	});
	expect(
		await payments.prepare({ ...choice(registry), payer: { phone: "000" } }),
	).toMatchObject({ type: "refused", error: { code: "invalid_phone_number" } });
	expect(
		payments.options({ ...payment, money: { amount: 151, currency: "KES" } }),
	).toEqual([]);
	const upper = { ...payment, money: { ...payment.money, amount: 25_000_000 } };
	expect(payments.options(upper)).toHaveLength(1);
	const overLimit = { ...payment.money, amount: 25_000_100 };
	expect(payments.options({ ...payment, money: overLimit })).toEqual([]);
	expect(
		await payments.prepare({ ...choice(registry), money: overLimit }),
	).toMatchObject({
		type: "refused",
		error: { code: "PAYMENT_OPTION_UNAVAILABLE" },
	});
	expect(requests).toHaveLength(0);
});

test("live credentials, a till target and HTTPS are checked before a prompt", async () => {
	const provider = daraja();
	await expect(
		provider.connect({ mode: "test", baseURL: "http://localhost:3000" }),
	).rejects.toThrow("HTTPS");
	await expect(provider.connect({ mode: "live", baseURL })).rejects.toThrow(
		"sandbox",
	);
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "123456");
	vi.stubEnv("DARAJA_PASS_KEY", SANDBOX_PASS_KEY);
	await expect(provider.connect({ mode: "live", baseURL })).rejects.toThrow(
		"sandbox",
	);
	vi.stubEnv("DARAJA_TRANSACTION_TYPE", "till");
	await expect(connect()).rejects.toThrow();
	vi.stubEnv("DARAJA_TILL_NUMBER", "1234567890");
	await start();
	expect(requests[0]).toMatchObject({
		TransactionType: "CustomerBuyGoodsOnline",
		PartyB: "1234567890",
	});
});

test("sandbox overrides cannot redirect provider credentials to remote hosts or run in production", async () => {
	const provider = daraja();
	const local = "http://127.0.0.1:8989";
	vi.stubEnv("NODE_ENV", "development");
	for (const url of [
		"https://untrusted.example",
		"http://localhost@untrusted.example",
		"http://localhost:8989/?key=1",
		"http://127.0.0.1.example",
	]) {
		vi.stubEnv("DARAJA_API_URL", url);
		await expect(provider.connect({ mode: "test", baseURL })).rejects.toThrow(
			"DARAJA_API_URL",
		);
	}
	vi.stubEnv("DARAJA_API_URL", local);
	await expect(provider.connect({ mode: "live", baseURL })).rejects.toThrow(
		"DARAJA_API_URL",
	);
	await expect(
		provider.connect({ mode: "test", baseURL: "http://remote.example" }),
	).rejects.toThrow("HTTPS");
	vi.stubEnv("NODE_ENV", "production");
	await expect(provider.connect({ mode: "test", baseURL })).rejects.toThrow(
		"DARAJA_API_URL",
	);
	expect(requests).toHaveLength(0);
});

test("repeated notifications share an event ID and different outcomes stay distinct", async () => {
	const { callback, received } = await start();
	const success = await callback(received.body);
	const replay = await callback(
		body([...items].reverse(), { ResultDesc: "Processed successfully" }),
	);
	const cancelled = await callback(
		body([], { ResultCode: 1032, ResultDesc: "Request cancelled by user" }),
	);
	expect(success.eventId).toEqual(expect.any(String));
	expect(replay.eventId).toBe(success.eventId);
	expect(cancelled.eventId).toEqual(expect.any(String));
	expect(cancelled.eventId).not.toBe(success.eventId);
});

test("a signed callback only hints at the attempt, and a matching query settles it after restart", async () => {
	const { started, received, callback, check, accepted } = await start();
	expect(started.nextAction.type).toBe("approve_on_phone");
	expect(requests[0]).toMatchObject({
		PartyA: phone,
		Amount: 150,
		PartyB: "174379",
		AccountReference: expect.stringMatching(/^[a-z0-9]{12}$/),
	});
	const event = await callback(received.body);
	expect(event).toMatchObject({
		reference,
		facts: [{ type: "attempt_hint", providerReference: ids.CheckoutRequestID }],
	});
	expect(accepted + event.evidence + received.query.toString()).not.toContain(
		phone,
	);
	const restarted = await connect();
	expect(
		await restarted.payments.query(
			{ ...check, evidence: [event.evidence, accepted, event.evidence] },
			signal,
		),
	).toMatchObject({
		status: "succeeded",
		reference,
		transactionId: "ABC1234567",
		money: payment.money,
		occurredAt: new Date("2026-12-23T09:34:56Z"),
	});
	expect(requests[1]?.CheckoutRequestID).toBe(ids.CheckoutRequestID);
});

test("rejects an untrusted sender, malformed callbacks, stale, changed or repeated tokens and another account", async () => {
	const { received, registry } = await start();
	const repeated = new URLSearchParams(received.query);
	repeated.append("t", repeated.get("t")!);
	for (const patch of [
		{
			sourceIp: "127.0.0.1",
			headers: new Headers({ "x-forwarded-for": received.sourceIp }),
		},
		{ sourceIp: null },
		{ query: repeated },
		{ query: new URLSearchParams("t=wrong") },
		{ query: new URLSearchParams() },
		{ receivedAt: new Date(Date.now() + 86401000) },
		{ body: new Uint8Array() },
		{ body: body([...items, items[2]!]) },
		{ body: body([{ Name: "TransactionDate", Value: 20261330112233 }]) },
	])
		expect(
			(await registry.dispatch({ ...received, ...patch }, signal)).type,
		).toBe("untrusted");
	vi.stubEnv("DARAJA_BUSINESS_SHORT_CODE", "123456");
	expect((await (await connect()).dispatch(received, signal)).type).toBe(
		"untrusted",
	);
});

test("one missing receipt can arrive later, in either order, but two receipts conflict", async () => {
	const { accepted, callback, verify } = await start();
	const first = await callback(body(items.slice(0, 3)));
	const last = await callback(body());
	expect(await verify(accepted)).toMatchObject({
		status: "review",
		reason: "incomplete_evidence",
	});
	expect(await verify(last.evidence)).toMatchObject({
		status: "review",
		reason: "incomplete_evidence",
	});
	expect(await verify(accepted, first.evidence)).toMatchObject({
		status: "confirmed_without_receipt",
		money: payment.money,
	});
	for (const order of [
		[first, last],
		[last, first],
	])
		expect(
			(await verify(accepted, ...order.map((x) => x.evidence))).status,
		).toBe("succeeded");
	const other = await callback(
		body([
			...items.slice(0, 3),
			{ Name: "MpesaReceiptNumber", Value: "XYZ9876543" },
		]),
	);
	expect(await verify(accepted, last.evidence, other.evidence)).toEqual({
		status: "review",
		reason: "conflicting_evidence",
	});
});

test("amount, phone, request IDs, evidence and query must agree", async () => {
	const { accepted, callback, verify } = await start();
	const { evidence } = await callback(body());
	const altered = async (name: string, value: string | number) =>
		callback(
			body(
				items.map((item) =>
					item.Name === name ? { Name: name, Value: value } : item,
				),
			),
		);
	expect(
		await verify(accepted, (await altered("Amount", 151)).evidence),
	).toEqual({ status: "review", reason: "payment_mismatch" });
	for (const mismatch of [
		(await altered("PhoneNumber", "254712345679")).evidence,
		(await callback(body(items, { MerchantRequestID: "other" }))).evidence,
		(await callback(body(items, { CheckoutRequestID: "other" }))).evidence,
		evidence.replace("ABC1234567", "XYZ9876543"),
	])
		expect((await verify(accepted, mismatch)).status).toBe("review");
	for (const patch of [
		{ MerchantRequestID: "other" },
		{ CheckoutRequestID: "other" },
		{ ResultCode: "1032" },
	]) {
		query = { ...ack, ResultCode: "0", ...patch };
		expect((await verify(accepted, evidence)).status).toBe("review");
	}
});

test("a verified cancellation maps to Daraja's error while a non-final code remains pending", async () => {
	const { accepted, verify } = await start();
	query.ResultCode = "1001";
	expect(await verify(accepted)).toEqual({ status: "pending" });
	query.ResultCode = "1032";
	expect(await verify(accepted)).toMatchObject({
		status: "failed",
		error: { code: "transaction_cancelled" },
	});
});

test("distinguishes explicit rejection from a lost or unreadable acknowledgement without resending", async () => {
	for (const [response, type] of [
		[
			() => Response.json({ errorCode: "400.002.02" }, { status: 400 }),
			"refused",
		],
		[() => Response.json({ ResponseCode: "0" }), "outcome_unknown"],
		[
			() => {
				throw new Error("connection lost");
			},
			"outcome_unknown",
		],
	] as const) {
		requests.length = 0;
		reply = response;
		const registry = await connect();
		const plan = await registry.payments.prepare(choice(registry));
		if (plan.type !== "ready") throw new Error("Expected a prepared attempt");
		expect((await registry.payments.collect(plan.attempt, signal)).type).toBe(
			type,
		);
		expect(requests).toHaveLength(1);
	}
});

test("only configured extra callback addresses are allowed and the signed token is still required", async () => {
	vi.stubEnv("DARAJA_CALLBACK_SOURCE_IPS", "192.0.2.1, 999.0.0.1");
	await expect(connect()).rejects.toThrow("DARAJA_CALLBACK_SOURCE_IPS");
	vi.stubEnv("DARAJA_CALLBACK_SOURCE_IPS", "192.0.2.1, 192.0.2.2");
	const { registry, received } = await start();
	const request = { ...received, sourceIp: "192.0.2.2" };
	expect((await registry.dispatch(request, signal)).type).toBe("event");
	expect(
		(
			await registry.dispatch(
				{ ...request, query: new URLSearchParams() },
				signal,
			)
		).type,
	).toBe("untrusted");
});

test("a callback that arrives before the prompt response stays unconfirmed until the acknowledgement is available", async () => {
	const registry = await connect();
	const plan = await registry.payments.prepare(choice(registry));
	if (plan.type !== "ready") throw new Error("Expected a prepared attempt");
	let early: string | undefined;
	reply = async () => {
		const result = await registry.dispatch(notification(), signal);
		if (result.type !== "event" || !result.event.evidence)
			throw new Error("Expected an early callback");
		early = result.event.evidence;
		return Response.json(ack);
	};
	const started = await registry.payments.collect(plan.attempt, signal);
	if (!early || started.type !== "started" || !started.evidence)
		throw new Error("Expected an early event and a prompt acknowledgement");
	const restarted = await connect();
	const attempt = { ...plan.attempt, providerReference: null };
	expect(
		await restarted.payments.query({ ...attempt, evidence: [early] }, signal),
	).toEqual({ status: "review", reason: "incomplete_evidence" });
	expect(requests).toHaveLength(1);
	expect(
		await restarted.payments.query(
			{ ...attempt, evidence: [early, started.evidence] },
			signal,
		),
	).toMatchObject({ status: "succeeded", transactionId: "ABC1234567" });
	expect(requests).toHaveLength(2);
});

test("an OAuth failure is safe to retry before a payment was dispatched", async () => {
	const methods: string[] = [];
	vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
		methods.push(init.method!);
		return new Response(null, { status: 401 });
	});
	const registry = await connect();
	const plan = await registry.payments.prepare(choice(registry));
	if (plan.type !== "ready") throw new Error("Expected a prepared attempt");
	expect(await registry.payments.collect(plan.attempt, signal)).toEqual({
		type: "not_sent",
		reason: "request_not_sent",
	});
	expect(methods).toEqual(["GET"]);
});

test("simulated Daraja prompts use the documented test numbers and Paybill codes without a connection", () => {
	const method = daraja({ channel: "mpesa" }).methods.mpesa!;
	const simulation = method.simulation!;
	for (const [number, expected, code] of [
		["0708000001", "success", null],
		["0708000002", "insufficient_funds", "1"],
		["0708000003", "no_response", "1037"],
		["0708000004", "cancelled", "1032"],
		["0708000005", "wrong_pin", "2001"],
		["0712345678", "success", null],
	] as const) {
		const canonical = method.normalizePhone!(number)!;
		expect(simulation.outcome(canonical)).toBe(expected);
		expect(simulation.outcome("+" + canonical.replace(/^\+/, ""))).toBe(
			expected,
		);
		if (expected !== "success")
			expect(simulation.failures[expected]).toBe(code);
	}
	expect(simulation.transfer).toEqual({
		accepted: "0",
		invalidAccount: "C2B00012",
		invalidAmount: "C2B00013",
		closedAccount: "C2B00014",
	});
	expect(requests).toHaveLength(0);
});

test("the injected environment controls whether a local sandbox can receive credentials", async () => {
	vi.stubEnv("NODE_ENV", "development");
	const environment = new Map(
		Object.entries({
			...config,
			DARAJA_API_URL: "http://127.0.0.1:8989",
			DARAJA_ENVIRONMENT: " production ",
		}),
	);
	const connectWithSettings = () =>
		daraja().connect({
			baseURL,
			mode: "test",
			readEnv: (name) => environment.get(name),
		});
	await expect(connectWithSettings()).rejects.toThrow("DARAJA_API_URL");
	environment.set("DARAJA_ENVIRONMENT", "unknown");
	await expect(connectWithSettings()).rejects.toThrow("DARAJA_ENVIRONMENT");
	environment.set("DARAJA_ENVIRONMENT", "sandbox");
	expect((await connectWithSettings()).mode).toBe("test");
	expect(requests).toHaveLength(0);
});
