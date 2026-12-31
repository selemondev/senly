import { expect, test } from "vitest";

import type { CollectPort, QueryResult, SendInput, TransferFact } from "../src";
import { definePaymentProvider, env } from "../src";
import { defineCheckoutClient } from "../src/client";

const connection = {
	baseURL: "https://shop.example/billing",
	mode: "test",
} as const;
const signal = new AbortController().signal;
const charge: SendInput = {
	method: "card",
	money: { amount: 350, currency: "USD" },
	reference: "r1",
	idempotencyKey: "key1",
	payer: { email: "j@example.com" },
};
const card = {
	name: "Card",
	flow: "HOSTED",
	currencies: ["USD"],
	type: "card",
} as const;

function example(collect: CollectPort) {
	return definePaymentProvider({
		id: "demo",
		version: 1,
		name: "Demo",
		methods: { card, popup: { ...card, flow: "POPUP" } },
		create: () => ({ collect }),
	});
}

test("misconfigured channels cannot silently enable payments", async () => {
	const demo = example({
		async send() {
			throw new Error("No payment expected");
		},
		async query() {
			return { status: "not_found" };
		},
	});
	for (const raw of [
		"null",
		"false",
		'""',
		'"unknown"',
		"[]",
		'["card","card"]',
		'[["card"]]',
		'["unknown"]',
	]) {
		expect(() => demo({ channel: JSON.parse(raw) })).toThrow(TypeError);
	}
	expect(() => demo(JSON.parse('{"methods":["card"]}'))).toThrow(
		'Use "channel"',
	);
	const { collect } = await demo().connect(connection);
	await expect(
		collect!.send({ ...charge, method: JSON.parse('["card"]') }, signal),
	).rejects.toThrow(TypeError);
});

test("provider checkout validates the flow before connecting and checks the returned action", async () => {
	const checkout = { experience: "provider" } as const;
	const demo = example({
		async send({ channel }) {
			return {
				type: "started",
				providerReference: "tx",
				nextAction: { type: "popup", accessCode: channel.join(",") },
			};
		},
		async query() {
			return { status: "pending" };
		},
	});
	expect(() => demo({ checkout })).toThrow("USD");
	const popup = await demo({ checkout, channel: "popup" }).connect(connection);
	const hosted = await demo({ checkout, channel: "card" }).connect(connection);
	const payment = {
		reference: charge.reference,
		idempotencyKey: charge.idempotencyKey,
		money: charge.money,
		payer: charge.payer,
	};
	expect(await popup.collect!.send(payment, signal)).toMatchObject({
		type: "started",
		nextAction: { type: "popup", accessCode: "popup" },
	});
	expect(await hosted.collect!.send(payment, signal)).toEqual({
		type: "outcome_unknown",
	});
});

test("malformed provider replies never authorize redirects or a retry", async () => {
	const replies = [
		"{}",
		'{"type":"sent"}',
		'{"type":"refused","providerCode":""}',
		'{"type":"not_sent","reason":"timeout"}',
		'{"type":"started","providerReference":"r1"}',
		'{"type":"started","providerReference":"r1","nextAction":{"type":"popup","accessCode":"abc"}}',
		...[
			"http://bank.example",
			"https:bank.example",
			"https:///pay.example",
			"https://abc:password@pay.example",
			"https://pay.example/\nfoo",
			"/checkout",
			"https://",
		].map((url) =>
			JSON.stringify({
				type: "started",
				providerReference: "r1",
				nextAction: { type: "redirect", url },
			}),
		),
	];
	for (const reply of replies) {
		const { collect } = await example({
			async send() {
				return JSON.parse(reply);
			},
			async query() {
				return { status: "pending" };
			},
		})().connect(connection);
		expect(await collect!.send(charge, signal)).toEqual({
			type: "outcome_unknown",
		});
	}
});

test("only checkout fields reach the popup and only receipt fields reach the caller", async () => {
	const extra = {
		privateToken: "private",
		providerPayload: { contact: "internal" },
	};
	const occurredAt = new Date(0);
	const { collect } = await example({
		async send() {
			return {
				...extra,
				type: "started",
				providerReference: "a1",
				nextAction: { type: "popup", accessCode: "abc", ...extra },
			};
		},
		async query() {
			return {
				status: "succeeded",
				reference: "r1",
				providerReference: "a1",
				money: { ...charge.money, ...extra },
				transactionId: "tx",
				account: "shop",
				occurredAt,
				...extra,
			};
		},
	})().connect(connection);
	const result = await collect!.send({ ...charge, method: "popup" }, signal);
	if (result.type !== "started" || result.nextAction.type !== "popup")
		throw new Error("No popup");
	expect(result).toEqual({
		type: "started",
		providerReference: "a1",
		nextAction: { type: "popup", accessCode: "abc" },
	});
	const opened: string[] = [];
	const client = defineCheckoutClient({
		id: "demo",
		async open(action) {
			opened.push(action.accessCode);
		},
	});
	await client.open(result.nextAction, signal);
	expect(opened).toEqual(["abc"]);
	expect(
		await collect!.query({ reference: "r1", providerReference: "a1" }, signal),
	).toEqual({
		status: "succeeded",
		reference: "r1",
		providerReference: "a1",
		account: "shop",
		transactionId: "tx",
		occurredAt,
		money: { currency: "USD", amount: 350 },
	});
});

test("query rejects invalid success receipts and preserves pending, failed and missing states", async () => {
	const query = { reference: "r1", providerReference: null };
	const valid = {
		status: "succeeded",
		reference: "r1",
		providerReference: "a1",
		transactionId: "tx",
		account: "shop",
		occurredAt: new Date(0),
		money: charge.money,
	} as const;
	let result: QueryResult = valid;
	const { collect } = await example({
		async send() {
			return { type: "outcome_unknown" };
		},
		async query() {
			return result;
		},
	})().connect(connection);
	for (const patch of [
		{ transactionId: " " },
		{ account: "" },
		{ occurredAt: new Date(NaN) },
		{ money: { amount: 0, currency: "USD" as const } },
		{ money: { amount: 100, currency: JSON.parse('["USD"]') } },
	]) {
		result = { ...valid, ...patch };
		await expect(collect!.query(query, signal)).rejects.toThrow();
	}
	for (const status of ["pending", "not_found", "failed"] as const) {
		result =
			status === "failed"
				? {
						status,
						providerCode: "declined",
						account: "shop",
						money: charge.money,
						reference: "r1",
						providerReference: "a1",
					}
				: { status };
		expect(await collect!.query(query, signal)).toEqual(result);
	}
});

test("a transfer scan preserves sub-cent amounts, finality and distinct receipts in a shared transaction", async () => {
	const base: TransferFact = {
		type: "transfer",
		transactionId: "tx",
		receipt: "tx:0",
		occurredAt: new Date(0),
		account: "shop",
		network: "base",
		asset: "USDC",
		value: { currency: "USD", baseUnits: 1n, decimals: 6 },
		trust: "seen",
		reference: null,
	};
	const other: TransferFact = {
		...base,
		receipt: "tx:1",
		trust: "final",
		value: { ...base.value, baseUnits: 9007199254740993n },
	};
	const page = { cursor: "block-8", transfers: [base, other] };
	const bank = definePaymentProvider({
		id: "bank",
		version: 1,
		name: "Bank",
		methods: {
			transfer: {
				type: "stablecoin",
				name: "Transfer",
				currencies: ["USD"],
				flow: "PAYER_TRANSFER",
			},
		},
		create: ({ key }) => ({
			observe: {
				async prepare({ money }) {
					return {
						type: "send_transfer",
						network: "base",
						asset: "USDC",
						recipient: key,
						money,
						expiresAt: new Date(10000),
					};
				},
				async scan() {
					return page;
				},
			},
		}),
	});
	const { observe } = await bank().connect(connection);
	const instructions = await observe!.prepare(
		{ ...charge, method: "transfer" },
		signal,
	);
	expect(instructions).toMatchObject({
		recipient: "bank",
		asset: "USDC",
		money: { currency: "USD", amount: 350 },
	});
	expect(instructions).not.toHaveProperty("reference");
	const scan = () =>
		observe!.scan({ cursor: null, method: "transfer" }, signal);
	expect(await scan()).toEqual(page);
	for (const baseUnits of [0n, -1n, 10n ** 38n, JSON.parse("1")]) {
		page.transfers = [base, { ...other, value: { ...other.value, baseUnits } }];
		await expect(scan()).rejects.toThrow(RangeError);
	}
	for (const invalid of [
		JSON.parse("null"),
		[base, JSON.parse('{"type":"attempt_hint","providerReference":"tx"}')],
		[
			base,
			{ ...other, asset: "KES", value: { ...other.value, currency: "KES" } },
		],
	]) {
		page.transfers = invalid;
		await expect(scan()).rejects.toThrow(TypeError);
	}
});

test("a mixed provider keeps card charges and transfer instructions separate", async () => {
	const calls: string[] = [];
	const bank = definePaymentProvider({
		id: "bank",
		name: "Bank",
		version: 1,
		methods: {
			card,
			transfer: { ...card, type: "bank_transfer", flow: "PAYER_TRANSFER" },
		},
		create: () => ({
			collect: {
				async send() {
					calls.push("send");
					return { type: "outcome_unknown" };
				},
				async query() {
					return { status: "pending" };
				},
			},
			observe: {
				async prepare() {
					calls.push("prepare");
					return JSON.parse('{"type":"redirect","url":"https://bank.example"}');
				},
				async scan() {
					calls.push("scan");
					return { cursor: "1", transfers: [] };
				},
			},
		}),
	});
	const { observe, collect } = await bank().connect(connection);
	const transfer = { ...charge, method: "transfer" };
	await expect(collect!.send(transfer, signal)).rejects.toThrow(TypeError);
	await expect(observe!.prepare(charge, signal)).rejects.toThrow(TypeError);
	await expect(
		observe!.scan({ method: "card", cursor: null }, signal),
	).rejects.toThrow(TypeError);
	expect(calls).toEqual([]);
	await expect(observe!.prepare(transfer, signal)).rejects.toThrow(TypeError);
	expect(calls).toEqual(["prepare"]);
});

test("a lost refund or payout response leaves the operation uncertain until queried", async () => {
	const attempts: string[] = [];
	const port = {
		async send({ idempotencyKey }: { idempotencyKey: string }) {
			attempts.push(idempotencyKey);
			throw new Error("Connection closed");
		},
		async query() {
			return { status: "pending" } as const;
		},
	};
	const bank = definePaymentProvider({
		id: "bank",
		name: "Bank",
		version: 1,
		methods: { card },
		create: () => ({ collect: port, refund: port, payout: port }),
	})();
	const { refund, payout } = await bank.connect(connection);
	await expect(
		refund!.send({ ...charge, originalTransactionId: "" }, signal),
	).rejects.toThrow(TypeError);
	await expect(
		payout!.send({ ...charge, destination: " " }, signal),
	).rejects.toThrow(TypeError);
	expect(
		await refund!.send({ ...charge, originalTransactionId: "tx" }, signal),
	).toEqual({ type: "outcome_unknown" });
	expect(
		await payout!.send(
			{
				...charge,
				reference: "r2",
				idempotencyKey: "key2",
				destination: "account",
			},
			signal,
		),
	).toEqual({ type: "outcome_unknown" });
	expect(attempts).toEqual(["key1", "key2"]);
});

test("incomplete collection, refund and observation implementations cannot connect", async () => {
	const transfer = { ...card, flow: "PAYER_TRANSFER" } as const;
	const collect = {
		async send() {
			return { type: "not_sent", reason: "request_not_sent" } as const;
		},
		async query() {
			return { status: "pending" } as const;
		},
	};
	const base = { id: "broken", name: "Broken", version: 1 } as const;
	const factories = [
		definePaymentProvider({
			...base,
			methods: { card },
			create: () => ({ collect: JSON.parse("{}") }),
		}),
		definePaymentProvider({
			...base,
			methods: { card },
			create: () => ({ collect, refund: JSON.parse("{}") }),
		}),
		definePaymentProvider({
			...base,
			methods: { transfer },
			create: () => ({ observe: JSON.parse("{}") }),
		}),
	];
	for (const factory of factories)
		await expect(factory().connect(connection)).rejects.toThrow(TypeError);
});

test("a provider can legitimately report processing, an unsent charge, or a pending payout without claiming success", async () => {
	const provider = definePaymentProvider({
		id: "billing",
		name: "Billing",
		version: 1,
		methods: { card },
		create: ({ key }) => ({
			collect: {
				async send({ reference }) {
					if (reference === "unsent")
						return { type: "not_sent", reason: "request_not_sent" };
					return {
						type: "started",
						providerReference: key,
						nextAction: { type: "processing" },
					};
				},
				async query() {
					return JSON.parse('{"status":"approved"}');
				},
			},
			payout: {
				async send() {
					return { type: "started", providerReference: "out-1" };
				},
				async query() {
					return { status: "pending" };
				},
			},
		}),
	})();
	const { collect, payout } = await provider.connect(connection);
	expect(await collect!.send(charge, signal)).toEqual({
		type: "started",
		providerReference: "billing",
		nextAction: { type: "processing" },
	});
	expect(
		await collect!.send(
			{ ...charge, reference: "unsent", idempotencyKey: "k2" },
			signal,
		),
	).toEqual({ type: "not_sent", reason: "request_not_sent" });
	await expect(
		collect!.query(
			{ reference: charge.reference, providerReference: null },
			signal,
		),
	).rejects.toThrow(TypeError);
	expect(
		await payout!.send({ ...charge, destination: "merchant" }, signal),
	).toEqual({ type: "started", providerReference: "out-1" });
});

test("invalid provider and environment declarations are rejected before credentials are read", async () => {
	const base = {
		id: "demo",
		name: "Demo",
		version: 1,
		methods: { card },
		create: () => ({
			collect: {
				async send() {
					return { type: "outcome_unknown" } as const;
				},
				async query() {
					return { status: "pending" } as const;
				},
			},
		}),
	} as const;
	for (const raw of [
		'{"version":2}',
		'{"id":["demo"]}',
		'{"config":{"account":"literal"}}',
		'{"methods":{"card":{"name":"Card","type":"card","currencies":["USD"],"flow":"UNSUPPORTED"}}}',
		'{"methods":{"card":{"name":"Card","type":"card","currencies":[["USD"]],"flow":"HOSTED"}}}',
		'{"errors":{"collect":{"code":{"code":"failed","message":"Charge failed","action":"retry"}}}}',
	]) {
		expect(() =>
			definePaymentProvider({ ...base, ...JSON.parse(raw) }),
		).toThrow(TypeError);
	}
	expect(() => env.secret("a literal secret")).toThrow(TypeError);
	const provider = definePaymentProvider({
		...base,
		config: { account: env.required("SENLY_DEMO_ACCOUNT") },
	})();
	await expect(
		provider.connect({ ...connection, mode: JSON.parse('"prod"') }),
	).rejects.toThrow(TypeError);
});
