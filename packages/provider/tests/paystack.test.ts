import { createHmac } from "node:crypto";

import {
	createProviderRegistry,
	type PaymentQuote,
	type ProviderRegistry,
} from "@senly/provider";
import { paystack } from "@senly/provider/paystack";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const key = "sk_test_first";
const signingSecret = "whsec_shop";
const reference = "order-123";
const signal = new AbortController().signal;
const url = "https://checkout.paystack.com/start";
const init = { status: true, data: { reference, authorization_url: url } };
const charge = {
	reference,
	id: 42,
	integration: 123,
	domain: "test",
	status: "success",
	channel: "card",
	amount: 15000,
	currency: "KES",
	paid_at: "2026-10-10T12:00:00.000Z",
};
const config = {
	PAYSTACK_SECRET_KEY: key,
	PAYSTACK_WEBHOOK_SECRET: signingSecret,
	PAYSTACK_INTEGRATION_ID: "123",
	PAYSTACK_CALLBACK_URL: "https://shop.example/complete",
};
const calls: { url: string; init: RequestInit }[] = [];
let reply: Response;
const registries: ProviderRegistry[] = [];
async function store(provider: ReturnType<typeof paystack> = paystack()) {
	const registry = await createProviderRegistry({
		mode: "test",
		baseURL: "https://shop.example/api",
		providers: { shop: provider },
	});
	registries.push(registry);
	return registry;
}
beforeEach(() => {
	for (const [name, value] of Object.entries(config)) vi.stubEnv(name, value);
	calls.length = 0;
	reply = Response.json(init);
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		calls.push({ url, init });
		return reply;
	});
});
afterEach(async () => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	for (const registry of registries.splice(0)) await registry.shutdown();
});

const quote = {
	sessionId: "session",
	money: { amount: 15000, currency: "KES" },
} as const;
function choice({ payments }: ProviderRegistry, pricing: PaymentQuote = quote) {
	return {
		...pricing,
		optionId: payments.options(pricing)[0]!.id,
		reference,
		idempotencyKey: "once",
		payer: { email: "buyer@example.com" },
	};
}
async function prepare(
	registry: ProviderRegistry,
	pricing: PaymentQuote = quote,
) {
	const plan = await registry.payments.prepare(choice(registry, pricing));
	if (plan.type !== "ready") throw new Error("Missing payment attempt.");
	return plan.attempt;
}

test("default checkout sends only the selected channel and requires an email", async () => {
	const registry = await store();
	const { payments } = registry;
	expect(payments.options(quote).map(({ label }) => label)).toEqual([
		"Card",
		"Mobile money",
	]);
	expect(await payments.prepare({ ...choice(registry), payer: {} })).toEqual({
		type: "needs_input",
		field: "email",
	});
	expect(calls).toHaveLength(0);
	const attempt = await prepare(registry);
	const started = await payments.collect(attempt, signal);
	expect(started).toEqual({
		type: "started",
		providerReference: reference,
		evidence: expect.any(String),
		nextAction: { type: "redirect", url },
	});
	if (started.type !== "started" || !started.evidence)
		throw new Error("Missing Paystack checkout evidence.");
	expect(calls[0]?.url).toBe("https://api.paystack.co/transaction/initialize");
	expect(calls[0]?.init).toMatchObject({
		redirect: "error",
		method: "POST",
		headers: { Authorization: "Bearer sk_test_first" },
	});
	expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
		email: "buyer@example.com",
		reference,
		amount: "15000",
		currency: "KES",
		channels: ["card"],
		callback_url: "https://shop.example/complete",
		metadata: JSON.stringify({ senly: started.evidence }),
	});
	reply = Response.json({ status: true, data: charge });
	expect(
		await payments.query(
			{
				...attempt,
				providerReference: reference,
				evidence: [started.evidence],
			},
			signal,
		),
	).toEqual({ status: "review", reason: "incomplete_evidence" });
});

test("provider checkout forwards only channels supported for this currency", async () => {
	const registry = await store(
		paystack({ checkout: { experience: "provider" } }),
	);
	expect(registry.payments.options(quote).map(({ label }) => label)).toEqual([
		"Paystack",
	]);
	await registry.payments.collect(await prepare(registry), signal);
	expect(JSON.parse(String(calls[0]?.init.body)).channels).toEqual([
		"card",
		"mobile_money",
	]);
	const usd = { ...quote, money: { amount: 200, currency: "USD" } } as const;
	const attempt = await prepare(registry, usd);
	expect(attempt.binding.channel).toEqual(["card"]);
});

test("Paystack minimums filter underpriced options before a request", async () => {
	const { payments } = await store(paystack({ channel: "card" }));
	for (const [currency, minimum] of [
		["NGN", 5000],
		["GHS", 10],
		["KES", 300],
		["ZAR", 100],
		["USD", 200],
	] as const) {
		expect(
			payments.options({ ...quote, money: { amount: minimum - 1, currency } }),
		).toEqual([]);
		expect(
			payments.options({ ...quote, money: { amount: minimum, currency } }),
		).toHaveLength(1);
	}
});

test("Paystack validation refusals remain distinct from uncertain requests", async () => {
	const registry = await store();
	const attempt = await prepare(registry);
	reply = Response.json(
		{ status: false, type: "validation_error", code: "missing_params" },
		{ status: 400 },
	);
	expect(await registry.payments.collect(attempt, signal)).toMatchObject({
		type: "refused",
		error: { code: "paystack_invalid_request" },
	});
	for (const response of [
		Response.json(
			{ status: false, type: "validation_error", code: "duplicate_reference" },
			{ status: 400 },
		),
		Response.json({ ...init, data: { ...init.data, reference: "other" } }),
		Response.json({
			...init,
			data: {
				...init.data,
				authorization_url: "https://checkout.paystack.com.evil.example/",
			},
		}),
		new Response(null, { status: 503 }),
	]) {
		reply = response;
		expect(await registry.payments.collect(attempt, signal)).toEqual({
			type: "outcome_unknown",
		});
	}
});

test("a pending payment survives secret rotation without losing transaction ID precision", async () => {
	const registry = await store();
	const check = { ...(await prepare(registry)), providerReference: reference };
	vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_test_second");
	const next = await store();
	reply = new Response(
		JSON.stringify({ status: true, data: charge }).replace(
			'"id":42',
			'"id":18446744073709551615',
		),
	);
	expect(await next.payments.query(check, signal)).toMatchObject({
		status: "succeeded",
		transactionId: "18446744073709551615",
		money: quote.money,
	});
	expect(calls[0]).toMatchObject({
		url: "https://api.paystack.co/transaction/verify/order-123",
		init: { headers: { Authorization: "Bearer sk_test_second" } },
	});
	vi.stubEnv("PAYSTACK_INTEGRATION_ID", "321");
	const other = await store();
	await expect(other.payments.query(check, signal)).rejects.toThrow(
		/binding mismatch/,
	);
	expect(calls).toHaveLength(1);
});

test("only matching verified receipts can settle a payment", async () => {
	const registry = await store(paystack({ channel: "card" }));
	const check = { ...(await prepare(registry)), providerReference: null };
	for (const change of [
		{ domain: "live" },
		{ integration: 456 },
		{ reference: "other" },
		{ amount: 1 },
		{ currency: "USD" },
		{ channel: "mobile_money" },
		{ paid_at: null },
		{ id: "invalid" },
		{ status: "reversed" },
	]) {
		reply = Response.json({ status: true, data: { ...charge, ...change } });
		expect((await registry.payments.query(check, signal)).status).toBe(
			"review",
		);
	}
	reply = Response.json({
		status: true,
		data: { ...charge, status: "pending" },
	});
	expect(await registry.payments.query(check, signal)).toEqual({
		status: "pending",
	});
	reply = Response.json({
		status: true,
		data: { ...charge, status: "failed" },
	});
	expect(await registry.payments.query(check, signal)).toMatchObject({
		status: "failed",
		error: { code: "paystack_payment_failed", providerCode: "failed" },
	});
});

function webhook(
	shop: ProviderRegistry,
	body: string,
	headers: Record<string, string>,
	receivedAt: Date,
) {
	return shop.dispatch(
		{
			method: "POST",
			path: new URL(shop.callbacks[0]!.url).pathname,
			headers: new Headers(headers),
			query: new URLSearchParams(),
			sourceIp: null,
			receivedAt,
			body: new TextEncoder().encode(body),
		},
		signal,
	);
}

test("webhooks verify raw bytes, the signing window and key rotation before issuing a hint", async () => {
	const registry = await store();
	expect(registry.callbacks[0]?.relay).toEqual({ delivery: "forward" });
	expect(registry.callbacks[0]?.url).toMatch(/\/providers\/shop\/webhook$/);
	const raw = JSON.stringify(
		{ event: "charge.success", data: charge },
		null,
		2,
	);
	const time = 1791633600;
	const mac = createHmac("sha512", signingSecret)
		.update(time + "." + raw)
		.digest("hex");
	const signature =
		"t=" + time + ",v1=whk_old:" + "0".repeat(128) + ",v1=whk_new:" + mac;
	const legacy = createHmac("sha512", key).update(raw).digest("hex");
	function dispatch(
		shop: ProviderRegistry,
		header: string,
		body = raw,
		age = 0,
	) {
		return webhook(
			shop,
			body,
			{ "paystack-signature": header, "x-paystack-signature": legacy },
			new Date((time + age) * 1000),
		);
	}
	expect(await dispatch(registry, signature)).toMatchObject({
		type: "event",
		event: {
			eventId: "charge.success:order-123",
			reference,
			facts: [{ type: "attempt_hint", providerReference: reference }],
		},
	});
	for (const result of [
		await dispatch(registry, ""),
		await dispatch(registry, signature, raw + " "),
		await dispatch(registry, signature, raw, 301),
		await dispatch(registry, signature, raw, -301),
		await dispatch(registry, signature + ",t=" + time),
	])
		expect(result.type).toBe("untrusted");
	vi.stubEnv("PAYSTACK_WEBHOOK_SECRET", "");
	const old = await store();
	expect((await dispatch(old, "")).type).toBe("event");
	expect((await dispatch(old, "", raw + " ")).type).toBe("untrusted");
	expect(calls).toHaveLength(0);
});

test("XOF uses Paystack wire units and keeps the receipt in whole francs", async () => {
	const registry = await store(paystack({ channel: "card" }));
	const pricing = { ...quote, money: { currency: "XOF", amount: 12 } } as const;
	const attempt = await prepare(registry, pricing);
	await registry.payments.collect(attempt, signal);
	expect(JSON.parse(String(calls[0]?.init.body)).amount).toBe("1200");
	for (const amount of [1200, 1201]) {
		reply = Response.json({
			status: true,
			data: { ...charge, currency: "XOF", amount },
		});
		const result = await registry.payments.query(
			{ ...attempt, providerReference: reference },
			signal,
		);
		expect(result).toMatchObject(
			amount === 1200
				? { status: "succeeded", money: pricing.money }
				: { status: "review" },
		);
	}
});

test("test checkout rejects a live key before sending a request", async () => {
	vi.stubEnv("PAYSTACK_SECRET_KEY", "sk_live_store");
	await expect(store()).rejects.toThrow(/mode/);
	expect(calls).toHaveLength(0);
});

const returned = {
	id: 456,
	integration: 123,
	domain: "test",
	reference: "return-123",
	transaction: "large-id",
	currency: "KES",
	amount: 350,
	status: "processed",
	refunded_at: null,
	createdAt: "2026-10-11T12:00:00.000Z",
};

function withLargeTransaction<
	T extends Pick<typeof returned, "amount" | "currency" | "status">,
>(data: T | T[]) {
	return new Response(
		JSON.stringify({ status: true, data }).replaceAll(
			'"large-id"',
			"18446744073709551615",
		),
	);
}

async function refundPlan(
	currency: "KES" | "XOF" = "KES",
	reference = returned.reference,
) {
	const registry = await store(paystack({ channel: "card" }));
	const amount = currency === "XOF" ? 12 : 15000;
	const choiceForCurrency = { ...quote, money: { currency, amount } };
	const { payments } = registry;
	const attempt = await prepare(registry, choiceForCurrency);
	reply = withLargeTransaction({
		...charge,
		id: "large-id",
		currency,
		amount: currency === "XOF" ? 1200 : 15000,
	});
	const receipt = await payments.query(
		{ ...attempt, providerReference: charge.reference },
		signal,
	);
	if (receipt.status !== "succeeded") throw new Error("Missing receipt.");
	const prepared = await payments.refund.prepare({
		payment: attempt,
		receipt,
		reference,
		idempotencyKey: reference,
		money: { currency, amount: currency === "XOF" ? 4 : 350 },
	});
	if (prepared.type !== "ready") throw new Error("Missing refund attempt.");
	return {
		send: () => payments.refund.send(prepared.attempt, signal),
		check: (evidence?: string) =>
			payments.refund.query(
				{
					...prepared.attempt,
					providerReference: evidence ? reference : null,
					evidence: evidence ? [evidence] : [],
				},
				signal,
			),
	};
}

test("Paystack refunds preserve a partial XOF amount and bind the queued refund ID to the final proof", async () => {
	const refund = await refundPlan("XOF");
	const row = { ...returned, currency: "XOF", amount: 400 };
	reply = withLargeTransaction({
		...row,
		transaction: { id: "large-id" },
		status: "pending",
	});
	const sent = await refund.send();
	if (sent.type !== "started" || !sent.evidence)
		throw new Error("Missing acknowledgement.");
	expect(sent.providerReference).toBe("return-123");
	expect(calls.at(-1)).toMatchObject({
		url: "https://api.paystack.co/refund",
		init: { method: "POST", redirect: "error" },
	});
	expect(JSON.parse(String(calls.at(-1)?.init.body))).toEqual({
		transaction: "18446744073709551615",
		currency: "XOF",
		amount: 400,
		reference: "return-123",
	});
	reply = withLargeTransaction([row]);
	expect(await refund.check(sent.evidence)).toMatchObject({
		status: "succeeded",
		transactionId: "456",
		originalTransactionId: "18446744073709551615",
		money: { currency: "XOF", amount: 4 },
	});
	expect(calls.at(-1)?.url).toBe(
		"https://api.paystack.co/refund?reference=return-123",
	);
	for (const change of [{ amount: 401 }, { id: 457 }]) {
		reply = withLargeTransaction([{ ...row, ...change }]);
		expect((await refund.check(sent.evidence)).status).toBe("review");
	}
});

test("Paystack refund checks reject ambiguous rows, account changes and mismatched success or failure", async () => {
	const refund = await refundPlan();
	for (const data of [
		[returned, returned],
		...[
			{ integration: 124 },
			{ domain: "live" },
			{ reference: "return-124" },
			{ amount: 351 },
			{ currency: "USD" },
			{ transaction: 43 },
			{ transaction: 43, status: "failed" },
			{ status: "needs-attention" },
			{ status: "unknown" },
			{ createdAt: undefined },
		].map((change) => [{ ...returned, ...change }]),
	]) {
		reply = withLargeTransaction(data);
		expect((await refund.check()).status).toBe("review");
	}
	reply = Response.json({ status: true, data: [] });
	expect(await refund.check()).toEqual({ status: "not_found" });
	reply = withLargeTransaction([{ ...returned, status: "failed" }]);
	expect(await refund.check()).toMatchObject({
		status: "failed",
		error: { code: "paystack_refund_failed", providerCode: "failed" },
	});
});

test("Paystack distinguishes a rejected refund from an uncertain or duplicate send", async () => {
	const refund = await refundPlan();
	for (const response of [
		new Response(null, { status: 409 }),
		new Response(null, { status: 503 }),
		Response.json(
			{ status: false, code: "duplicate_reference", type: "validation_error" },
			{ status: 400 },
		),
		Response.json({ status: true, data: { ...returned, transaction: 43 } }),
	]) {
		reply = response;
		expect(await refund.send()).toEqual({ type: "outcome_unknown" });
	}
	reply = new Response(null, { status: 401 });
	expect(await refund.send()).toMatchObject({
		type: "refused",
		error: { code: "paystack_invalid_credentials", providerCode: "401" },
	});
	const invalid = await refundPlan("KES", "too.short");
	const prior = calls.length;
	expect(await invalid.send()).toMatchObject({
		type: "refused",
		error: { code: "paystack_invalid_refund" },
	});
	expect(calls).toHaveLength(prior);
});

test("only a signed refund reference can wake the refund worker", async () => {
	vi.stubEnv("PAYSTACK_WEBHOOK_SECRET", "");
	const registry = await store();
	const notify = (
		data: {
			refund_reference: string | null;
			transaction_reference: string;
			domain?: string;
			integration?: number;
			reference?: string;
		},
		secret = key,
	) => {
		const body = JSON.stringify({ event: "refund.processed", data });
		return webhook(
			registry,
			body,
			{
				"x-paystack-signature": createHmac("sha512", secret)
					.update(body)
					.digest("hex"),
			},
			new Date(),
		);
	};
	const hint = {
		refund_reference: "return-123",
		transaction_reference: "order-123",
	};
	expect(await notify(hint)).toMatchObject({
		type: "event",
		event: {
			reference: "return-123",
			facts: [{ type: "refund_hint", providerReference: "return-123" }],
		},
	});
	expect((await notify(hint, "wrong")).type).toBe("untrusted");
	for (const change of [
		{ domain: "live" },
		{ integration: 456 },
		{ refund_reference: null },
		{ reference: "order-123" },
	])
		expect(await notify({ ...hint, ...change })).toMatchObject({
			type: "event",
			event: { facts: [], reference: null },
		});
});

test("a malformed checkout URL names the setting without exposing the value", async () => {
	vi.stubEnv("PAYSTACK_CALLBACK_URL", "invalid callback?token=confidential");
	await expect(store()).rejects.toThrow(
		"Use an HTTPS PAYSTACK_CALLBACK_URL without credentials.",
	);
	expect(calls).toHaveLength(0);
});

test("discarded Paystack responses release their streams and preserve the payment outcome", async () => {
	const registry = await store();
	const attempt = await prepare(registry);
	const check = { ...attempt, providerReference: null };
	const released: number[] = [];
	function response(status: number) {
		return new Response(
			new ReadableStream({
				cancel() {
					released.push(status);
				},
			}),
			{ status },
		);
	}
	reply = response(403);
	expect((await registry.payments.collect(attempt, signal)).type).toBe(
		"refused",
	);
	reply = response(404);
	expect(await registry.payments.query(check, signal)).toEqual({
		status: "not_found",
	});
	reply = response(503);
	await expect(registry.payments.query(check, signal)).rejects.toThrow();
	expect(released).toEqual([403, 404, 503]);
});
