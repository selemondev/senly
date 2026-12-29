import { expect, test } from "vitest";

import {
	createProviderRegistry,
	inspectProviderCallbacks,
	definePaymentProvider,
	defineProviderError,
} from "../src";
import type {
	RefundInput,
	PayoutInput,
	PaymentProvider,
	PaymentChoice,
	QueryResult,
	Payments,
	PaymentProof,
	CollectInput,
	QueryInput,
} from "../src";
import { createProviderSandbox } from "../src/testing";

const signal = new AbortController().signal;
const connection = {
	mode: "test",
	baseURL: "https://shop.example/api",
} as const;
const money = { amount: 150000, currency: "KES" } as const;
const choice = {
	money,
	sessionId: "checkout-1",
	reference: "attempt-1",
	idempotencyKey: "key-1",
	payer: { email: "buyer@example.org" },
} as const;
const card = {
	name: "Card",
	type: "card",
	currencies: ["KES"],
	flow: "HOSTED",
} as const;
const bank = { ...card, name: "Bank", type: "bank" };
const proof = {
	reference: choice.reference,
	providerReference: "txn-1",
	account: "shop",
	money,
	channel: "card",
} as const;
const receipt = {
	...proof,
	status: "succeeded",
	occurredAt: new Date(0),
	transactionId: "tx-1",
} as const;
const errors = defineProviderError("demo", {
	declined: {
		code: "payment_declined",
		message: "Payment declined.",
		action: "Choose another option.",
		match: { collect: ["01"] },
	},
});

function setup(account = "shop") {
	const sandbox = createProviderSandbox({
		account,
		nextAction: { type: "redirect", url: "https://checkout.example/pay" },
	});
	const sent: CollectInput[] = [];
	const queries: QueryInput[] = [];
	let closed = 0;
	let answer: QueryResult | Error | undefined;
	const demo = definePaymentProvider({
		id: "demo",
		name: "Demo",
		version: 1,
		methods: { card, bank },
		errors,
		callbacks: { charge: { type: "event", method: "POST", path: "/charge" } },
		create() {
			return {
				account,
				shutdown() {
					closed++;
				},
				preparePayer({ payer }) {
					return payer.email
						? { type: "ready", payer: { email: payer.email } }
						: { type: "needs_input", field: "email" };
				},
				collect: {
					async send(input, signal) {
						sent.push(input);
						return sandbox.collect.send(input, signal);
					},
					async query(input, signal) {
						queries.push(input);
						if (answer instanceof Error) throw answer;
						return answer ?? sandbox.collect.query(input, signal);
					},
				},
				callbacks: {
					charge: {
						verify: (request) => request.headers.get("verification") === "ok",
						handle: () => ({
							response: new Response("ok"),
							reference: choice.reference,
							eventId: "evt",
							evidence: "verified",
							facts: [
								{
									type: "attempt_hint" as const,
									providerReference: proof.providerReference,
								},
							],
						}),
					},
				},
			};
		},
	});
	return {
		sandbox,
		demo,
		sent,
		queries,
		closed: () => closed,
		reply(value: QueryResult | Error) {
			answer = value;
		},
	};
}

const register = (provider: PaymentProvider) =>
	createProviderRegistry({ ...connection, providers: { shop: provider } });
async function prepared(
	payments: Payments,
	patch: Partial<PaymentChoice> = {},
) {
	const optionId = payments.options(choice)[0]!.id;
	const plan = await payments.prepare({ ...choice, optionId, ...patch });
	if (plan.type !== "ready") throw new Error("Expected a prepared request.");
	return plan.attempt;
}

test("a stale or cross-session choice cannot start a charge, and only selected payer data reaches the provider", async () => {
	const { demo, sent } = setup();
	const { payments } = await register(demo());
	expect(payments.options(choice).map((option) => option.label)).toEqual([
		"Card",
		"Bank",
	]);
	const { id: optionId } = payments.options(choice)[0]!;
	for (const patch of [
		{ sessionId: "other" },
		{ money: { ...money, amount: 100 } },
		{ optionId: "card" },
	]) {
		expect(
			await payments.prepare({ ...choice, optionId, ...patch }),
		).toMatchObject({ type: "refused" });
	}
	expect(await payments.prepare({ ...choice, optionId, payer: {} })).toEqual({
		type: "needs_input",
		field: "email",
	});
	const attempt = await prepared(payments, {
		payer: { ...choice.payer, phone: "+254700000000" },
	});
	expect(sent).toHaveLength(0);
	expect(await payments.collect(attempt, signal)).toMatchObject({
		type: "started",
		nextAction: { type: "redirect" },
	});
	expect(sent).toEqual([
		{
			money,
			payer: choice.payer,
			reference: choice.reference,
			idempotencyKey: choice.idempotencyKey,
			method: "card",
			channel: ["card"],
		},
	]);
});

test("one hosted send survives a lost response and restart, with the original account and allowed channels", async () => {
	const { demo, sandbox, sent } = setup();
	const config = demo({ checkout: { experience: "provider" } });
	const registry = await register(config);
	expect(
		registry.payments.options(choice).map((option) => option.label),
	).toEqual(["Demo"]);
	const attempt = JSON.parse(JSON.stringify(await prepared(registry.payments)));
	sandbox.loseNextResponse();
	expect(await registry.payments.collect(attempt, signal)).toEqual({
		type: "outcome_unknown",
	});
	expect(sent[0]!.method).toBeUndefined();
	expect(sent[0]!.channel).toEqual(["card", "bank"]);
	await registry.shutdown();
	const retired = { ...connection, providers: {}, retired: { shop: config } };
	const { payments, callbacks, methods } =
		await createProviderRegistry(retired);
	expect(methods).toEqual({});
	expect(inspectProviderCallbacks(retired).callbacks).toEqual(
		callbacks.map(({ registration, name, method, url }) => ({
			registration,
			name,
			method,
			url,
		})),
	);
	expect(payments.options(choice)).toEqual([]);
	await expect(payments.collect(attempt, signal)).rejects.toThrow();
	const check = { ...attempt, providerReference: null };
	expect(await payments.query(check, signal)).toEqual({ status: "pending" });
	sandbox.confirm(attempt.reference, "movement", new Date(1));
	const found = await payments.query(check, signal);
	expect(found).toMatchObject({
		status: "succeeded",
		transactionId: "movement",
		money,
	});
	expect(await payments.query(check, signal)).toEqual(found);
	expect(sent).toHaveLength(1);
});

test("a reconfigured or altered request stops before dispatch", async () => {
	const { demo, sent } = setup();
	const checkout = { experience: "provider" } as const;
	const { payments } = await register(demo({ checkout }));
	const attempt = await prepared(payments);
	const alt = setup("other");
	for (const config of [
		demo({ channel: "card", checkout }),
		demo({ channel: ["bank", "card"], checkout }),
		demo(),
		alt.demo({ checkout }),
	]) {
		const other = await register(config);
		await expect(other.payments.collect(attempt, signal)).rejects.toThrow();
	}
	for (const patch of [
		{ payer: { email: "other@example.org" } },
		{ reference: "changed" },
		{ idempotencyKey: "different" },
		{ money: { ...money, amount: 1 } },
		{ binding: { ...attempt.binding, channel: ["bank"] } },
	]) {
		await expect(
			payments.collect({ ...attempt, ...patch }, signal),
		).rejects.toThrow();
	}
	for (const scope of [
		{ merchant: "other" },
		{ testClock: "clock" },
		{ mode: "live" as const },
	]) {
		const other = await createProviderRegistry({
			...connection,
			...scope,
			providers: { shop: demo({ checkout }) },
		});
		await expect(other.payments.collect(attempt, signal)).rejects.toThrow();
	}
	expect(alt.sent).toHaveLength(0);
	expect(sent).toHaveLength(0);
});

test("a mismatched result can neither settle nor fail the payment", async () => {
	const { demo, reply, queries } = setup();
	const { payments } = await register(demo());
	const check = {
		...(await prepared(payments)),
		providerReference: "txn-1",
		evidence: ["early"],
	};
	const failed = { ...proof, status: "failed", providerCode: "01" } as const;
	const partial = {
		...proof,
		status: "confirmed_without_receipt",
		observedAt: new Date(0),
	} as const;
	const patches: Partial<PaymentProof>[] = [
		{ account: "other" },
		{ reference: "other" },
		{ providerReference: "other" },
		{ money: { ...money, amount: 1 } },
		{ money: { ...money, currency: "USD" } },
		{ channel: "bank" },
		{ channel: undefined },
	];
	for (const answer of [receipt, failed, partial]) {
		for (const patch of patches) {
			reply({ ...answer, ...patch });
			expect(await payments.query(check, signal)).toMatchObject({
				status: "review",
			});
		}
	}
	reply(failed);
	expect(await payments.query(check, signal)).toMatchObject({
		status: "failed",
		providerReference: proof.providerReference,
		error: { code: "payment_declined" },
	});
	reply(receipt);
	expect(await payments.query(check, signal)).toEqual(receipt);
	expect(queries.at(-1)).toEqual({
		reference: choice.reference,
		providerReference: "txn-1",
		evidence: ["early"],
	});
	reply(JSON.parse('{"status":"succeeded"}'));
	expect(await payments.query(check, signal)).toMatchObject({
		status: "review",
	});
	reply(new TypeError("fetch failed"));
	await expect(payments.query(check, signal)).rejects.toThrow("fetch failed");
});

test("live, test and test clock callbacks have separate routes and trusted sources", async () => {
	const { demo } = setup();
	const registries = await Promise.all(
		[
			connection,
			{ ...connection, mode: "live" as const },
			{ ...connection, testClock: "clock" },
		].map((config) =>
			createProviderRegistry({ ...config, providers: { shop: demo() } }),
		),
	);
	const paths = registries.map(
		(registry) => new URL(registry.callbacks[0]!.url).pathname,
	);
	expect(new Set(paths).size).toBe(3);
	const request = {
		path: paths[0]!,
		method: "POST",
		headers: new Headers({ verification: "ok" }),
		query: new URLSearchParams(),
		receivedAt: new Date(),
		sourceIp: null,
		body: new Uint8Array(),
	};
	expect(await registries[0]!.dispatch(request, signal)).toMatchObject({
		type: "event",
		event: {
			reference: choice.reference,
			evidence: "verified",
			source: { mode: "test", account: "shop", registration: "shop" },
		},
	});
	for (const registry of registries.slice(1))
		expect((await registry.dispatch(request, signal)).type).toBe("unmatched");
});

test("registry closes every connection once after startup failure or shutdown", async () => {
	const { demo, closed } = setup();
	const invalid = setup("");
	await expect(
		createProviderRegistry({
			...connection,
			providers: {
				first: demo({ channel: "card" }),
				second: invalid.demo({ channel: "bank" }),
			},
		}),
	).rejects.toThrow("account");
	expect(closed()).toBe(1);
	expect(invalid.closed()).toBe(1);
	const registry = await register(demo());
	await Promise.all([registry.shutdown(), registry.shutdown()]);
	expect(closed()).toBe(2);
	expect(() => registry.payments.options(choice)).toThrow("closed");
	const empty = await createProviderRegistry({ ...connection, providers: {} });
	expect(empty.payments.options(choice)).toEqual([]);
});

test("a phone prompt requires a phone and verified confirmation cannot invent a receipt", async () => {
	const demo = definePaymentProvider({
		id: "phone",
		version: 1,
		name: "Phone",
		callbacks: { payment: { type: "event", method: "POST", path: "/payment" } },
		methods: {
			mobile: {
				name: "Mobile",
				flow: "PUSH_PROMPT",
				type: "mobile_money",
				currencies: ["KES"],
			},
		},
		create() {
			return {
				callbacks: {
					payment: {
						verify: (request) => request.headers.get("verification") === "ok",
						handle: () => ({
							response: new Response("ok"),
							eventId: "evt",
							facts: [],
						}),
					},
				},
				account: "shop",
				collect: {
					async send() {
						return {
							type: "started",
							providerReference: proof.providerReference,
							nextAction: {
								type: "approve_on_phone",
								expiresAt: new Date(100),
							},
							evidence: "request-id",
						};
					},
					async query() {
						return {
							...proof,
							channel: "mobile",
							status: "confirmed_without_receipt",
							observedAt: new Date(2),
						};
					},
				},
			};
		},
	});
	const { payments } = await register(demo());
	const optionId = payments.options(choice)[0]!.id;
	expect(await payments.prepare({ ...choice, optionId })).toEqual({
		type: "needs_input",
		field: "phone",
	});
	const attempt = await prepared(payments, {
		payer: { phone: "+254700000000" },
	});
	expect(await payments.collect(attempt, signal)).toMatchObject({
		type: "started",
		evidence: "request-id",
	});
	const answer = await payments.query(
		{ ...attempt, providerReference: proof.providerReference },
		signal,
	);
	expect(answer.status).toBe("confirmed_without_receipt");
	expect(answer).not.toHaveProperty("transactionId");
});

test("a transfer cannot settle through the collection port of a combined provider", async () => {
	let queries = 0;
	const factory = definePaymentProvider({
		id: "mixed",
		version: 1,
		name: "Mixed",
		methods: {
			card,
			wire: {
				name: "Transfer",
				type: "bank_transfer",
				flow: "PAYER_TRANSFER",
				currencies: ["KES"],
			},
		},
		create() {
			return {
				account: "shop",
				collect: {
					async send() {
						throw new Error("wrong port");
					},
					async query() {
						queries++;
						return receipt;
					},
				},
				observe: {
					async prepare(input) {
						return {
							type: "send_transfer",
							money: input.money,
							asset: "KES",
							network: "local",
							recipient: "shop",
							expiresAt: new Date(1),
						};
					},
					async scan() {
						return { transfers: [], cursor: "1" };
					},
				},
			};
		},
	});
	const { payments } = await register(factory());
	const optionId = payments.options(choice)[1]!.id;
	const plan = await payments.prepare({ ...choice, optionId });
	if (plan.type !== "waiting_for_transfer")
		throw new Error("Missing instructions");
	await expect(payments.collect(plan.attempt, signal)).rejects.toThrow();
	const changed = await register(factory({ channel: "card" }));
	expect(
		await changed.payments.query(
			{ ...plan.attempt, providerReference: null },
			signal,
		),
	).toEqual({ status: "review", reason: "requires_transfer_observation" });
	expect(queries).toBe(0);
});

test("a balance request needs an event callback to receive its answer", async () => {
	const bank = definePaymentProvider({
		id: "bank",
		name: "Bank",
		version: 1,
		methods: { card },
		// @ts-expect-error An asynchronous balance report needs an event callback.
		create() {
			return {
				account: "shop",
				maintenance: {
					async balance() {
						return { type: "started" as const, providerReference: "reply" };
					},
				},
				collect: {
					async send() {
						return { type: "outcome_unknown" as const };
					},
					async query() {
						return { status: "pending" as const };
					},
				},
			};
		},
	});
	await expect(register(bank())).rejects.toThrow("event callback");
});

test("a balance callback must name an enabled event route", async () => {
	const factory = definePaymentProvider({
		id: "bank",
		name: "Bank",
		version: 1,
		methods: { card },
		callbacks: { report: { type: "event", method: "POST", path: "/report" } },
		// @ts-expect-error Only the report route can receive a balance response.
		create() {
			return {
				account: "shop",
				collect: setup().sandbox.collect,
				callbacks: {
					report: {
						verify: () => true,
						handle: () => ({
							response: new Response("ok"),
							eventId: "evt",
							facts: [],
						}),
					},
				},
				maintenance: {
					balanceCallback: "typo" as const,
					async balance() {
						return {
							type: "started" as const,
							providerReference: "reply",
							evidence: "proof",
						};
					},
				},
			};
		},
	});
	await expect(register(factory())).rejects.toThrow("balance callback");
});

test("refunds use their own currency step, including a saved request after a provider change", async () => {
	const sends: RefundInput[] = [];
	function bankWithStep(step?: number) {
		const bank = definePaymentProvider({
			id: "bank",
			name: "Bank",
			version: 1,
			methods: { card: { ...card, amountStep: { KES: 100 } } },
			create() {
				return {
					account: "shop",
					collect: {
						async send() {
							return { type: "outcome_unknown" };
						},
						async query() {
							return receipt;
						},
					},
					refund: {
						...(step !== undefined && { amountStep: { KES: step } }),
						async send(input) {
							sends.push(input);
							return { type: "started", providerReference: "refund-1" };
						},
						async query() {
							return { status: "pending" };
						},
					},
				};
			},
		});
		return register(bank());
	}
	for (const step of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
		await expect(bankWithStep(step)).rejects.toThrow();
	const original = await bankWithStep();
	const current = await bankWithStep(5);
	expect(current.methods.shop?.card?.amountStep).toEqual({ KES: 100 });
	expect(original.refundSteps).toEqual({ shop: {} });
	expect(current.refundSteps).toEqual({ shop: { KES: 5 } });
	try {
		const payment = await prepared(original.payments);
		const request = {
			reference: "return-1",
			idempotencyKey: "return-1",
			payment,
			receipt,
			money: { currency: "KES" as const, amount: 334 },
		};
		const ready = await original.payments.refund.prepare(request);
		if (ready.type !== "ready")
			throw new Error("Expected exact minor-unit refunds by default.");
		const { refund } = current.payments;
		const offStep = {
			type: "refused",
			error: { code: "REFUND_AMOUNT_OFF_STEP" },
		};
		expect(await refund.prepare(request)).toMatchObject(offStep);
		expect(await refund.send(ready.attempt, signal)).toMatchObject(offStep);
		expect(sends).toEqual([]);
		const valid = await refund.prepare({
			...request,
			money: { currency: "KES", amount: 335 },
		});
		if (valid.type !== "ready")
			throw new Error("Expected the provider to accept a multiple of five.");
		await refund.send(valid.attempt, signal);
		expect(sends).toMatchObject([
			{
				money: { amount: 335, currency: "KES" },
				originalTransactionId: "tx-1",
			},
		]);
	} finally {
		await original.shutdown();
		await current.shutdown();
	}
});
test("refunds retain the original movement and account, payouts retain the recipient", async () => {
	let outcome: QueryResult = { status: "pending" };
	const sends: unknown[] = [];
	const outbound = {
		async send(input: RefundInput | PayoutInput) {
			sends.push(input);
			return { type: "started", providerReference: "out" } as const;
		},
		async query() {
			return outcome;
		},
	};
	const factory = definePaymentProvider({
		id: "bank",
		version: 1,
		name: "Bank",
		methods: { card },
		create() {
			return {
				account: "shop",
				payoutCurrencies: ["KES"],
				maintenance: {
					async checkDestination({ destination }) {
						return {
							type: "accepted",
							matchesPayer: destination === "Original",
							address: destination.toLowerCase(),
						};
					},
				},
				refund: outbound,
				payout: outbound,
				collect: {
					async send() {
						return { type: "outcome_unknown" };
					},
					async query() {
						return receipt;
					},
				},
			};
		},
	});
	const { payments } = await register(factory());
	const payment = await prepared(payments);
	const operation = {
		reference: "op",
		idempotencyKey: "key",
		money: { amount: 200, currency: "KES" as const },
	};
	const retired = await createProviderRegistry({
		...connection,
		providers: {},
		retired: { shop: factory() },
	});
	const { refund } = retired.payments;
	for (const invalid of [
		{ amount: 200, currency: "USD" as const },
		{ ...money, amount: money.amount + 1 },
	]) {
		expect(
			(await refund.prepare({ ...operation, money: invalid, payment, receipt }))
				.type,
		).toBe("refused");
	}
	const wrong = await refund.prepare({
		...operation,
		payment,
		receipt,
		destination: "other",
	});
	expect(wrong.type).toBe("review");
	const canonical = await refund.prepare({
		...operation,
		payment,
		receipt,
		destination: "Original",
	});
	expect(canonical).toMatchObject({
		type: "ready",
		attempt: { destination: "original" },
	});
	const original = await refund.prepare({ ...operation, payment, receipt });
	if (original.type !== "ready") throw new Error("Missing refund");
	await expect(
		refund.send({ ...original.attempt, originalTransactionId: "bad" }, signal),
	).rejects.toThrow();
	expect(await refund.send(original.attempt, signal)).toMatchObject({
		type: "started",
	});
	const check = { ...original.attempt, providerReference: "out" };
	const success = {
		...receipt,
		transactionId: "other",
		channel: undefined,
		providerReference: "out",
		reference: operation.reference,
		money: operation.money,
	};
	outcome = { ...success, originalTransactionId: "wrong" };
	expect((await refund.query(check, signal)).status).toBe("review");
	outcome = { ...success, originalTransactionId: receipt.transactionId };
	expect((await refund.query(check, signal)).status).toBe("succeeded");
	expect(retired.payments.payoutOptions(money)).toEqual([]);
	expect(payments.payoutOptions({ amount: 200, currency: "USD" })).toEqual([]);
	const optionId = payments.payoutOptions(operation.money)[0]!.id;
	const plan = payments.payout.prepare({
		...operation,
		optionId,
		destination: "wallet",
	});
	if (plan.type !== "ready") throw new Error("Missing payout");
	await expect(
		payments.payout.send({ ...plan.attempt, destination: "other" }, signal),
	).rejects.toThrow();
	expect(await payments.payout.send(plan.attempt, signal)).toMatchObject({
		type: "started",
	});
	outcome = { ...success, destination: "wrong" };
	const outgoing = { ...plan.attempt, providerReference: "out" };
	expect((await payments.payout.query(outgoing, signal)).status).toBe("review");
	outcome = { ...success, destination: "wallet" };
	expect((await payments.payout.query(outgoing, signal)).status).toBe(
		"succeeded",
	);
	expect(sends).toHaveLength(2);
});

test("a payment by reference uses the provider's bill reference as the match key", async () => {
	const provider = definePaymentProvider({
		id: "paybill",
		name: "Paybill",
		version: 1,
		methods: {
			deposit: {
				name: "Deposit",
				type: "bank_transfer",
				currencies: ["KES"],
				flow: "PAYER_TRANSFER",
			},
		},
		create() {
			return {
				account: "12345",
				observe: {
					async prepare({ money }) {
						return {
							type: "pay_with_reference",
							money,
							account: "12345",
							network: "bank",
							reference: "order-23",
							expiresAt: new Date(1000),
						};
					},
					async scan() {
						return { cursor: "page", transfers: [] };
					},
				},
			};
		},
	});
	const { payments } = await register(provider());
	const optionId = payments.options(choice)[0]!.id;
	expect(await payments.prepare({ ...choice, optionId })).toMatchObject({
		type: "waiting_for_transfer",
		matchKeys: ["order-23"],
		expected: { currency: "KES", baseUnits: 150000n, decimals: 2 },
	});
});

test("checkout requires a provider for the invoice currency and keeps its exact minor units", async () => {
	const requests: CollectInput[] = [];
	const shop = definePaymentProvider({
		id: "shop",
		name: "Shop",
		version: 1,
		methods: {
			card: { ...card, currencies: ["JPY", "KWD", "NGN"] },
			bank: { ...bank, currencies: ["NGN"] },
		},
		create: () => ({
			account: "shop",
			collect: {
				async send(input) {
					requests.push(input);
					return {
						type: "started",
						providerReference: "ref",
						nextAction: { type: "redirect", url: "https://shop.example/pay" },
					};
				},
				async query() {
					return { status: "pending" };
				},
			},
		}),
	});
	const registry = await createProviderRegistry({
		...connection,
		providers: { shop: shop({ checkout: { experience: "provider" } }) },
	});
	const { payments } = registry;
	expect(
		payments.options({ ...choice, money: { amount: 1234, currency: "EUR" } }),
	).toEqual([]);
	for (const currency of ["JPY", "KWD", "NGN"] as const) {
		const quote = {
			...choice,
			money: { amount: 1234, currency },
			reference: "charge-" + currency,
			idempotencyKey: "key-" + currency,
		};
		const [option] = payments.options(quote);
		const result = await payments.prepare({ ...quote, optionId: option!.id });
		if (result.type !== "ready")
			throw new Error("Expected an available checkout");
		await payments.collect(result.attempt, signal);
		expect(requests.at(-1)).toMatchObject({
			money: quote.money,
			channel: currency === "NGN" ? ["card", "bank"] : ["card"],
		});
	}
	expect(requests).toHaveLength(3);
	await registry.shutdown();
});

test("a hosted checkout sends only channels accepting the exact charge", async () => {
	const requests: CollectInput[] = [];
	const factory = definePaymentProvider({
		id: "wallet",
		name: "Wallet",
		version: 1,
		methods: {
			bank: { ...bank, amountStep: { KES: 100 }, maximumAmount: { KES: 200 } },
			card: { ...card, amountStep: { KES: 5 } },
		},
		create: () => ({
			account: "wallet-1",
			collect: {
				async send(input) {
					requests.push(input);
					return {
						type: "started",
						providerReference: "ref",
						nextAction: { type: "redirect", url: "https://pay.example/" },
					};
				},
				async query() {
					return { status: "pending" };
				},
			},
		}),
	});
	const registry = await createProviderRegistry({
		...connection,
		providers: { wallet: factory({ checkout: { experience: "provider" } }) },
	});
	const { payments } = registry;
	expect(payments.amountStep("KES")).toBe(5);
	expect(
		payments.options({ ...choice, money: { amount: 101, currency: "KES" } }),
	).toEqual([]);
	for (const amount of [105, 200, 300]) {
		const request = {
			...choice,
			money: { ...money, amount },
			reference: "ref-" + amount,
			idempotencyKey: "key-" + amount,
		};
		const [option] = payments.options(request);
		const plan = await payments.prepare({ ...request, optionId: option!.id });
		if (plan.type !== "ready") throw new Error("Expected a ready checkout");
		await payments.collect(plan.attempt, signal);
	}
	expect(requests.map((r) => r.channel)).toEqual([
		["card"],
		["bank", "card"],
		["card"],
	]);
	await registry.shutdown();
});
