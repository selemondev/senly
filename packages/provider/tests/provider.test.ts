import { expect, test, vi } from "vitest";

import type { ConnectedProvider, PaymentMoney, SendInput } from "../src";
import {
	definePaymentLifecycle,
	definePaymentMethod,
	definePaymentProvider,
	defineProviderError,
	env,
} from "../src";
import { defineCheckoutClient } from "../src/client";
import { createProviderSandbox, testPaymentProvider } from "../src/testing";

const connection = {
	baseURL: "https://acme.example/api/billing",
	mode: "test",
} as const;
const input: SendInput = {
	method: "mobile",
	money: { amount: 150000, currency: "KES" },
	payer: { phone: "+254712345678" },
	reference: "attempt-1",
	idempotencyKey: "request-1",
};
const signal = new AbortController().signal;
const occurredAt = new Date("2026-01-01T01:23:45Z");
const mobile = definePaymentMethod({
	name: "Mobile",
	type: "mobile_money",
	currencies: ["KES"],
	flow: "PUSH_PROMPT",
});
const card = definePaymentMethod({
	name: "Card",
	type: "card",
	currencies: ["USD"],
	flow: "HOSTED",
});

test("a method's amount limits must allow at least one exact charge in its currency", () => {
	for (const maximumAmount of [
		{ KES: 0 },
		{ KES: 1.5 },
		{ KES: 2 ** 53 },
		{ USD: 100 },
		{ KES: 99 },
		{ KES: 199 },
	]) {
		expect(() =>
			definePaymentMethod({
				...mobile,
				amountStep: { KES: 100 },
				minimumAmount: { KES: 101 },
				maximumAmount,
			}),
		).toThrow(TypeError);
	}
});

const sandboxProvider = () => {
	const sandbox = createProviderSandbox({
		account: "merchant",
		nextAction: { type: "approve_on_phone", expiresAt: occurredAt },
	});
	const example = definePaymentProvider({
		id: "example",
		version: 1,
		name: "Example",
		methods: { mobile, card },
		callbacks: { payment: { type: "event", method: "POST", path: "/payment" } },
		create: ({ key }) => ({
			collect: sandbox.collect,
			callbacks: {
				payment: {
					verify: ({ sourceIp }) => sourceIp === "192.0.2.1",
					handle: () => ({
						eventId: key + "-event-1",
						response: new Response("OK"),
						facts: [
							{ type: "attempt_hint", providerReference: "sandbox-attempt-1" },
						],
					}),
				},
			},
		}),
	});
	return { sandbox, example };
};

test("a lost prompt response can be reconciled by original reference without resending", async () => {
	const { sandbox, example } = sandboxProvider();
	const provider = await example().connect(connection);
	sandbox.loseNextResponse();
	await testPaymentProvider({
		provider,
		input,
		expected: "outcome_unknown",
		account: "merchant",
		transactionId: "txn-1",
		confirm: () => sandbox.confirm(input.reference, "txn-1", occurredAt),
	});
	expect(
		await provider.collect!.send(
			{ ...input, money: { currency: "KES", amount: 20000 } },
			signal,
		),
	).toEqual({
		type: "refused",
		providerCode: "idempotency_conflict",
	});
});

test("the conformance check refuses a live connection", async () => {
	const { example } = sandboxProvider();
	await expect(
		testPaymentProvider({
			provider: await example().connect({ ...connection, mode: "live" }),
			input,
			expected: "started",
			account: "merchant",
			transactionId: "txn-2",
			confirm: () => {},
		}),
	).rejects.toThrow("test provider");
});

test("channel selection is local to each provider instance and prevents disallowed sends", async () => {
	const { example } = sandboxProvider();
	const first = await example({ channel: "mobile" }).connect({
		...connection,
		key: "shop",
	});
	const second = await example().connect({ ...connection, key: "office" });
	expect(Object.keys(first.methods)).toEqual(["mobile"]);
	expect(Object.keys(example({ channel: ["card", "mobile"] }).methods)).toEqual(
		["card", "mobile"],
	);
	expect(Object.keys(example({ channel: ["card"] }).methods)).toEqual(["card"]);
	expect(Object.keys(second.methods)).toEqual(["mobile", "card"]);
	expect(second.callbacks[0]?.url).toBe(
		"https://acme.example/api/billing/providers/office/payment",
	);
	await expect(
		first.collect!.send({ ...input, method: "card" }, signal),
	).rejects.toThrow("disabled");
	await expect(
		first.collect!.send({ ...input, payer: {} }, signal),
	).rejects.toThrow("phone number");
	const wrong: PaymentMoney[] = [
		{ amount: 10, currency: "USD" },
		{ amount: 0, currency: "KES" },
		{ amount: 0.1, currency: "KES" },
		{ amount: 2 ** 53, currency: "KES" },
	];
	for (const money of wrong) {
		await expect(
			first.collect!.send({ ...input, money }, signal),
		).rejects.toThrow(RangeError);
	}
	expect(
		await first.collect!.query(
			{ reference: input.reference, providerReference: null },
			signal,
		),
	).toEqual({ status: "not_found" });
});

test("create receives the merchant selection and send receives only the channels for this payment", async () => {
	const configured: { channel: readonly string[]; experience: string }[] = [];
	const sent: (readonly string[])[] = [];
	const demo = definePaymentProvider({
		id: "demo",
		version: 1,
		name: "Demo",
		methods: {
			card: { ...card, currencies: ["USD", "KES"] },
			wallet: { ...card, currencies: ["KES"] },
			bank: card,
		},
		create({ channel, checkout }) {
			configured.push({ channel, experience: checkout.experience });
			return {
				collect: {
					async send(payment) {
						sent.push(payment.channel);
						return {
							type: "started",
							providerReference: payment.reference,
							nextAction: {
								type: "redirect",
								url: "https://checkout.example/pay",
							},
						};
					},
					async query() {
						return { status: "pending" };
					},
				},
			};
		},
	});
	const enabled: ("wallet" | "card" | "bank")[] = ["wallet", "card"];
	const merchant = demo({
		channel: enabled,
		checkout: { experience: "provider" },
	});
	enabled.push("bank");
	const hosted = await merchant.connect(connection);
	const standard = await demo().connect(connection);
	await demo({ channel: "bank" }).connect(connection);
	expect(configured).toEqual([
		{ channel: ["wallet", "card"], experience: "provider" },
		{ channel: ["card", "wallet", "bank"], experience: "default" },
		{ channel: ["bank"], experience: "default" },
	]);
	for (const { channel } of configured)
		expect(Object.isFrozen(channel)).toBe(true);
	const payment = {
		reference: "r1",
		idempotencyKey: "k1",
		money: input.money,
		payer: { email: "customer@example.com" },
	};
	expect((await hosted.collect!.send(payment, signal)).type).toBe("started");
	await hosted.collect!.send(
		{
			...payment,
			reference: "r2",
			idempotencyKey: "k2",
			money: { amount: 250, currency: "USD" },
		},
		signal,
	);
	await standard.collect!.send({ ...payment, method: "wallet" }, signal);
	expect(sent).toEqual([["wallet", "card"], ["card"], ["wallet"]]);
	for (const channel of sent) expect(Object.isFrozen(channel)).toBe(true);
	const wallet = await demo({
		channel: "wallet",
		checkout: { experience: "provider" },
	}).connect(connection);
	await expect(
		wallet.collect!.send(
			{ ...payment, money: { amount: 900, currency: "USD" } },
			signal,
		),
	).rejects.toThrow(RangeError);
	const dynamicHosted: ConnectedProvider = hosted;
	const dynamicStandard: ConnectedProvider = standard;
	await expect(dynamicHosted.collect!.send(input, signal)).rejects.toThrow(
		"selects the payment method",
	);
	await expect(dynamicStandard.collect!.send(payment, signal)).rejects.toThrow(
		"Choose a payment method",
	);
	const injected = { ...payment, channel: ["bank"] };
	await expect(hosted.collect!.send(injected, signal)).rejects.toThrow(
		"Set channels",
	);
	expect(sent).toHaveLength(3);
});

test("provider checkout skips phone prompts and rejects explicit incompatible channels", () => {
	const { example } = sandboxProvider();
	const checkout = { experience: "provider" } as const;
	expect(Object.keys(example({ checkout }).methods)).toEqual(["card"]);
	expect(() =>
		example({ checkout, channel: JSON.parse('["mobile","card"]') }),
	).toThrow("mobile");
	expect(() =>
		example({ checkout: JSON.parse('{"experience":"other"}') }),
	).toThrow("experience");
});

test("hosted checkout resolves only declared fields and keeps secrets out of metadata", async () => {
	const hosted = definePaymentProvider({
		id: "hosted",
		name: "Hosted",
		version: 1,
		methods: { card },
		config: {
			token: env.secret("SENLY_EXAMPLE_TEST_TOKEN"),
			account: env.optional("SENLY_EXAMPLE_TEST_ACCOUNT"),
		},
		callbacks: { back: { type: "return", method: "GET", path: "/return" } },
		create({ config, callbacks }) {
			const redirect = new URL("https://pay.example/checkout");
			redirect.searchParams.set("return", callbacks.url("back"));
			if (!config.token.startsWith("private-") || config.account !== undefined)
				throw new Error("Invalid credentials.");
			return {
				collect: {
					async send({ reference }) {
						return {
							type: "started",
							providerReference: reference,
							nextAction: { type: "redirect", url: redirect.href },
						};
					},
					async query() {
						return { status: "pending" };
					},
				},
				callbacks: { back: { handle: () => new Response("Checking payment") } },
			};
		},
	})();
	try {
		vi.stubEnv("SENLY_EXAMPLE_TEST_TOKEN", "");
		expect(hosted.inspect().missing).toEqual(["SENLY_EXAMPLE_TEST_TOKEN"]);
		await expect(hosted.connect(connection)).rejects.toThrow(
			"SENLY_EXAMPLE_TEST_TOKEN",
		);
		vi.stubEnv("SENLY_EXAMPLE_TEST_TOKEN", "private-example");
		const adapter = await hosted.connect(connection);
		const result = await adapter.collect!.send(
			{ ...input, method: "card", money: { amount: 300, currency: "USD" } },
			signal,
		);
		expect(result).toMatchObject({
			type: "started",
			nextAction: {
				type: "redirect",
				url: "https://pay.example/checkout?return=https%3A%2F%2Facme.example%2Fapi%2Fbilling%2Fproviders%2Fhosted%2Freturn",
			},
		});
		expect(JSON.stringify([hosted, hosted.inspect(), adapter])).not.toContain(
			"private-example",
		);
	} finally {
		vi.unstubAllEnvs();
	}
});

test("channel selection preserves the provider's confirmation currency", () => {
	const prompt = definePaymentProvider({
		id: "prompt",
		name: "Prompt",
		version: 1,
		methods: {
			mobile: {
				...mobile,
				currencies: ["KES", "USD"],
				confirmationCurrency: "USD",
			},
			card,
		},
		callbacks: { payment: { type: "event", method: "POST", path: "/payment" } },
		create() {
			throw new Error("Registration must not connect to the provider.");
		},
	});
	expect(
		prompt({ channel: "mobile" }).methods.mobile?.confirmationCurrency,
	).toBe("USD");
});

test("registration rejects an unsupported confirmation currency or flow from external configuration", () => {
	for (const method of [
		{ ...mobile, confirmationCurrency: "USD" },
		{ ...mobile, confirmationCurrency: "" },
		{ ...card, confirmationCurrency: "USD" },
		{ ...card, flow: "POPUP", confirmationCurrency: "USD" },
		{ ...card, flow: "PAYER_TRANSFER", confirmationCurrency: "USD" },
	]) {
		expect(() =>
			definePaymentMethod(JSON.parse(JSON.stringify(method))),
		).toThrow("confirmation currency");
	}
});

test("phone prompts require an event even if a browser return is available", () => {
	const { sandbox } = sandboxProvider();
	expect(() =>
		definePaymentProvider({
			id: "mobile",
			name: "Mobile",
			version: 1,
			methods: { mobile },
			callbacks: { back: { type: "return", method: "GET", path: "/back" } },
			create: () => ({
				collect: sandbox.collect,
				callbacks: { back: { handle: () => new Response() } },
			}),
		}),
	).toThrow("verified event");
});

test("a transfer requires matching instructions and reports only observed currencies", async () => {
	const transfer = definePaymentProvider({
		id: "transfer",
		name: "Transfer",
		version: 1,
		methods: {
			base: {
				name: "Base",
				type: "stablecoin",
				flow: "PAYER_TRANSFER",
				currencies: ["USD"],
			},
		},
		create: ({ key }) => ({
			observe: {
				async prepare() {
					return {
						type: "send_transfer",
						network: "base",
						asset: "USDC",
						recipient: key,
						expiresAt: occurredAt,
						money: { currency: "USD", amount: 1500 },
					};
				},
				async scan() {
					return {
						cursor: "block-1",
						transfers: [
							{
								type: "transfer",
								network: "base",
								asset: "USDC",
								trust: "seen",
								reference: null,
								transactionId: "txn-1",
								receipt: "txn-1:0",
								account: "merchant",
								value: { currency: "KES", baseUnits: 15000000n, decimals: 6 },
								occurredAt,
							},
						],
					};
				},
			},
		}),
	});
	const provider = await transfer().connect(connection);
	await expect(
		provider.observe!.prepare(
			{ ...input, method: "base", money: { currency: "USD", amount: 1000 } },
			signal,
		),
	).rejects.toThrow("must match");
	await expect(
		provider.observe!.scan({ method: "base", cursor: null }, signal),
	).rejects.toThrow("require USD");
});

test("browser integrations cannot open an aborted or empty popup", async () => {
	const client = defineCheckoutClient({
		id: "example",
		async open() {
			throw new Error("Opened");
		},
	});
	await expect(
		client.open({ type: "popup", accessCode: "" }, signal),
	).rejects.toThrow("access code");
	await expect(
		client.open({ type: "popup", accessCode: "code" }, AbortSignal.abort()),
	).rejects.toThrow("abort");
});

test("an aborted charge is either unsent or uncertain and is never retried", async () => {
	const attempts: string[] = [];
	const cancel = new AbortController();
	const merchant = definePaymentProvider({
		id: "example",
		name: "Example",
		version: 1,
		methods: { card },
		create: () => ({
			collect: {
				async send({ reference }) {
					attempts.push(reference);
					if (reference === "attempt-2") throw new Error("Response lost");
					cancel.abort();
					return new Promise<never>(() => {});
				},
				async query() {
					return { status: "pending" as const };
				},
			},
		}),
	});
	const { collect } = await merchant().connect(connection);
	const charge = {
		...input,
		method: "card",
		money: { currency: "USD", amount: 1200 } as const,
	};
	expect(await collect!.send(charge, AbortSignal.abort())).toEqual({
		type: "not_sent",
		reason: "request_not_sent",
	});
	expect(await collect!.send(charge, cancel.signal)).toEqual({
		type: "outcome_unknown",
	});
	expect(
		await collect!.send(
			{ ...charge, reference: "attempt-2", idempotencyKey: "request-2" },
			signal,
		),
	).toEqual({ type: "outcome_unknown" });
	expect(attempts).toEqual(["attempt-1", "attempt-2"]);
});

test("errors keep their type, documentation and an immutable copy of the retry instructions", () => {
	const agent = {
		retry: "after_wait" as const,
		wait_seconds: 30,
		instruction: "Retry with the same key.",
		needs_customer: false,
	};
	const input = {
		code: "busy",
		type: "PROVIDER_ERROR" as const,
		message: "Busy.",
		action: "Wait.",
		customerMessage: "Try again shortly.",
		statusCode: 503,
		url: "https://example.com/errors/busy",
		agent,
	};
	const single = defineProviderError(input);
	const catalog = defineProviderError("demo", {
		busy: { ...input, match: { collect: [17] } },
	});
	agent.wait_seconds = 1;
	expect(single.agent.wait_seconds).toBe(30);
	expect(catalog.busy()).toEqual({ ...single, providerId: "demo" });
	expect(catalog.busy({ message: "Later." })).toEqual({
		...single,
		providerId: "demo",
		message: "Later.",
	});
	expect(catalog.resolve("collect", 17)).toEqual(catalog.busy());
	expect(catalog.apiGuidance.busy).toEqual({
		action: "Wait.",
		agent: single.agent,
	});
	expect(Object.isFrozen(catalog.busy().agent)).toBe(true);
	expect(Object.isFrozen(catalog.apiGuidance.busy)).toBe(true);
	expect(Object.isFrozen(catalog.apiGuidance)).toBe(true);
});

test("a timed retry needs a delay, and only a timed retry takes one", () => {
	const input = { code: "busy", message: "Busy.", action: "Wait." };
	const agent = {
		retry: "after_wait",
		needs_customer: false,
		instruction: "Wait.",
	};
	for (const bad of [
		agent,
		{ ...agent, wait_seconds: 0 },
		{ ...agent, retry: "none", wait_seconds: 3 },
	])
		expect(() =>
			defineProviderError({ ...input, agent: JSON.parse(JSON.stringify(bad)) }),
		).toThrow(TypeError);
});

test("invalid guidance cannot change a retry decision", () => {
	const agent = {
		retry: "none" as const,
		needs_customer: false,
		instruction: "Stop.",
	};
	const input = { code: "stop", message: "Stopped.", action: "Stop." };
	for (const bad of [
		{ ...agent, retry: "after_wait", wait_seconds: -1 },
		{ ...agent, retry: "after_wait", wait_seconds: 0.5 },
		{ ...agent, instruction: "" },
		{ ...agent, retry: "always" },
		{ ...agent, needs_customer: "false" },
	])
		expect(() =>
			defineProviderError({ ...input, agent: JSON.parse(JSON.stringify(bad)) }),
		).toThrow(TypeError);
	expect(() => defineProviderError({ ...input, url: " " })).toThrow(TypeError);
});

test("named errors match aliases and keep their defaults after an override", () => {
	const errors = defineProviderError("demo", {
		cancelled: {
			code: "cancelled",
			message: "Payment cancelled.",
			statusCode: 402,
			action: "customer",
			match: { collect: ["CANCELLED", 99] },
		},
	});
	const override = errors.cancelled(
		JSON.parse(
			'{"message":"Prompt cancelled.","statusCode":409,"code":"other","action":"none","secret":"raw"}',
		),
	);
	expect(override).toEqual({
		providerId: "demo",
		code: "cancelled",
		message: "Prompt cancelled.",
		statusCode: 409,
		action: "customer",
	});
	expect(errors.resolve("collect", "CANCELLED")).toEqual({
		providerId: "demo",
		code: "cancelled",
		message: "Payment cancelled.",
		statusCode: 402,
		action: "customer",
	});
	expect(errors.resolve("collect", " 99 ")).toEqual(errors.cancelled());
});

test("a catalog exposes read-only operation maps and uses its fallback only for unknown codes", () => {
	const errors = defineProviderError(
		"shop",
		{
			declined: {
				code: "declined",
				message: "Declined.",
				action: "customer",
				match: { collect: ["D", "01"] },
			},
			unrecognized: {
				code: "unknown",
				message: "Check the payment.",
				action: "operator",
			},
		},
		{ fallback: "unrecognized" },
	);
	const { collect } = errors.codes;
	expect(collect.size).toBe(2);
	expect(collect.has("D")).toBe(true);
	expect(collect.get("01")).toBe("declined");
	expect([...collect.keys()]).toEqual(["D", "01"]);
	expect([...collect.values()]).toEqual(["declined", "declined"]);
	expect([...collect.entries()]).toEqual([
		["D", "declined"],
		["01", "declined"],
	]);
	expect([...collect]).toEqual([
		["D", "declined"],
		["01", "declined"],
	]);
	collect.forEach((_value, _key, map) => expect(map).not.toHaveProperty("set"));
	expect(collect).not.toHaveProperty("clear");
	expect(errors.resolve("collect", "D")).toEqual(errors.declined());
	expect(errors.resolve("refund", "D")).toEqual(errors.unrecognized());
});

test("a standalone error cannot silently discard a result code mapping", () => {
	const definition = JSON.parse(
		'{"code":"timeout","message":"Timed out.","action":"Check status.","match":{"collect":[17]}}',
	);
	expect(() => defineProviderError(definition)).toThrow("catalog");
});

test("provider errors reject invalid declarations and mappings to a different provider", () => {
	const declined = defineProviderError({
		code: "declined",
		message: "Payment declined.",
		action: "customer",
	});
	const paystack = defineProviderError("paystack", { declined });
	expect(() => defineProviderError("bad/id", { declined })).toThrow(TypeError);
	expect(() => defineProviderError({ ...declined, code: " " })).toThrow(
		TypeError,
	);
	expect(() =>
		defineProviderError({ ...declined, customerMessage: "" }),
	).toThrow(TypeError);
	expect(() => paystack.declined({ message: "" })).toThrow(TypeError);
	for (const statusCode of [200, 399, 402.5, 600, NaN])
		expect(() => paystack.declined({ statusCode })).toThrow(TypeError);
	expect(() =>
		defineProviderError(
			"demo",
			JSON.parse(JSON.stringify({ declined, duplicate: declined })),
		),
	).toThrow("Duplicate provider error code");
	expect(() =>
		defineProviderError(
			"demo",
			{ declined },
			JSON.parse('{"fallback":"missing"}'),
		),
	).toThrow("Unknown provider error fallback");
	const foreign = JSON.parse(JSON.stringify(paystack.declined()));
	expect(() => defineProviderError("another", { foreign })).toThrow(
		"belongs to provider",
	);
	const id: string = "paystack";
	expect(() =>
		definePaymentProvider({
			id,
			name: "Paystack",
			version: 1,
			methods: { card },
			errors: defineProviderError("another", { declined }),
			create() {
				throw new Error("Unexpected connection");
			},
		}),
	).toThrow("Expected an error catalog");
	expect(() =>
		defineProviderError("demo", JSON.parse('{"resolve":{}}')),
	).toThrow("Reserved");
	for (const match of [
		{ collect: [] },
		{ collect: [" "] },
		{ collect: [99, " 99 "] },
		JSON.parse('{"other":["x"]}'),
	]) {
		expect(() =>
			defineProviderError("demo", { declined: { ...declined, match } }),
		).toThrow(TypeError);
	}
});

test("refund and payout refusals use their own error messages for the same provider code", async () => {
	const sandbox = createProviderSandbox({
		account: "shop",
		nextAction: { type: "processing" },
	});
	const outbound = {
		async send() {
			return { type: "refused", providerCode: "101" } as const;
		},
		async query() {
			return { status: "pending" } as const;
		},
	};
	const example = definePaymentProvider({
		id: "demo",
		name: "Demo",
		version: 1,
		methods: { card },
		errors: defineProviderError("demo", {
			alreadyRefunded: {
				code: "already_refunded",
				type: "PAYMENT_ERROR",
				url: "https://example.com/errors/refunded",
				agent: { retry: "none", instruction: "Stop.", needs_customer: false },
				message: "Refund already issued.",
				action: "none",
				match: { refund: ["101"] },
			},
			invalidAccount: {
				code: "invalid_account",
				message: "Check the account.",
				action: "operator",
				match: { payout: ["101"] },
			},
		}),
		create: () => ({
			collect: sandbox.collect,
			refund: outbound,
			payout: outbound,
		}),
	})();
	const provider = await example.connect(connection);
	const refund = await provider.refund!.send(
		{ ...input, originalTransactionId: "txn" },
		signal,
	);
	const payout = await provider.payout!.send(
		{ ...input, destination: "merchant" },
		signal,
	);
	if (refund.type !== "refused" || payout.type !== "refused")
		throw new Error("Expected refusals.");
	expect(example.errorFor("refund", refund.providerCode)).toMatchObject({
		code: "already_refunded",
		type: "PAYMENT_ERROR",
		url: "https://example.com/errors/refunded",
		agent: { retry: "none" },
	});
	expect(example.errorFor("payout", payout.providerCode)?.code).toBe(
		"invalid_account",
	);
	expect(example.errorFor("collect", "101")).toBeUndefined();
});

test("a non-HTTPS redirect after dispatch never reaches checkout", async () => {
	const sandbox = createProviderSandbox({
		account: "shop",
		nextAction: { type: "redirect", url: "http://checkout.example/payment" },
	});
	const demo = definePaymentProvider({
		id: "demo",
		name: "Demo",
		version: 1,
		methods: { card },
		create: () => ({ collect: sandbox.collect }),
	})();
	const provider = await demo.connect(connection);
	expect(
		await provider.collect!.send(
			{ ...input, method: "card", money: { currency: "USD", amount: 100 } },
			signal,
		),
	).toEqual({ type: "outcome_unknown" });
});

test("a phone approval prompt stays pending until a verified receipt is available", async () => {
	const { sandbox, example } = sandboxProvider();
	const { collect } = await example().connect(connection);
	const result = await collect!.send(input, signal);
	if (
		result.type !== "started" ||
		result.nextAction.type !== "approve_on_phone"
	)
		throw new Error("Missing phone approval.");
	expect(result.nextAction.expiresAt).toEqual(occurredAt);
	const query = {
		reference: input.reference,
		providerReference: result.providerReference,
	};
	expect(await collect!.query(query, signal)).toEqual({ status: "pending" });
	sandbox.confirm(input.reference, "tx-prompt", occurredAt);
	expect(await collect!.query(query, signal)).toEqual({
		status: "succeeded",
		...query,
		channel: "mobile",
		transactionId: "tx-prompt",
		account: "merchant",
		money: { amount: 150000, currency: "KES" },
		occurredAt,
	});
});

test("the conformance check catches the wrong send outcome and a mismatched receipt", async () => {
	const run = async (expected: "started" | "outcome_unknown") => {
		const { example, sandbox } = sandboxProvider();
		return testPaymentProvider({
			provider: await example().connect(connection),
			input,
			expected,
			account: "merchant",
			transactionId: "expected",
			confirm: () => sandbox.confirm(input.reference, "other", occurredAt),
		});
	};
	await expect(run("outcome_unknown")).rejects.toThrow(
		"Expected outcome_unknown",
	);
	await expect(run("started")).rejects.toThrow("expected receipt");
});

test("a provider cannot mark the same status as both failed and successful", () => {
	expect(() =>
		definePaymentLifecycle({
			failed: ["0"],
			succeeded: ["0"],
			unknown: "pending",
		}),
	).toThrow("Duplicate payment status code: 0");
});

test("a review decision belongs to a single payment query", () => {
	const classify = definePaymentLifecycle({
		failed: "12",
		succeeded: "success",
		unknown: "incomplete_evidence",
	});
	expect(classify("12")).toEqual({ status: "verify", outcome: "failed" });
	expect(classify("1").status).toBe("review");
	const first = classify("unrecognized");
	if (first.status !== "review")
		throw new Error("Expected an unresolved payment.");
	first.reason = "conflicting_evidence";
	expect(classify("unrecognized")).toEqual({
		status: "review",
		reason: "incomplete_evidence",
	});
});

test("JavaScript lifecycle definitions reject missing or unsafe outcomes before any query", () => {
	const definition = {
		failed: "failed",
		succeeded: "paid",
		unknown: "pending",
	};
	for (const settings of [
		{ unknown: undefined },
		{ unknown: "succeeded" },
		{ succeeded: " " },
		{ failed: ["failed", 12] },
		{ suceeded: "success" },
	]) {
		expect(() =>
			definePaymentLifecycle(
				JSON.parse(JSON.stringify({ ...definition, ...settings })),
			),
		).toThrow(TypeError);
	}
});
