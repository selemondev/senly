import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createProviderRegistry, type TransferFact } from "../../src";
import { daraja } from "../../src/daraja";

const config = {
	DARAJA_BUSINESS_SHORT_CODE: "600000",
	DARAJA_CONSUMER_KEY: "shop",
	DARAJA_CONSUMER_SECRET: "secret",
	DARAJA_PASS_KEY: "pass",
	DARAJA_CALLBACK_TOKEN_SECRET: "test-secret-for-shop-daraja-callbacks",
	DARAJA_C2B_ENABLED: "true",
	DARAJA_C2B_VERIFICATION: "pull",
};
const signal = new AbortController().signal;
const receipt = "RKL51ZDR4F";
const reference = "INV-42";
const timestamp = "2026-11-05T09:00:00Z";
const row = {
	transactionId: receipt,
	billreference: reference,
	amount: "150.00",
	trxDate: timestamp,
	transactiontype: "c2b-pay-bill-debit",
};
const empty = {
	ResponseCode: "1001",
	ResponseMessage: "No transactions",
	Response: "[[]]",
};
const page = (...rows: object[]) => ({
	ResponseCode: "1000",
	ResponseMessage: "Success",
	Response: [rows],
});
const calls: object[] = [];
let responses: object[] = [];
function connect(overrides: Record<string, string> = {}) {
	const values = new Map(Object.entries({ ...config, ...overrides }));
	return daraja().connect({
		mode: "test",
		key: "shop",
		baseURL: "https://shop.example/api",
		readEnv: (name) => values.get(name),
	});
}
function confirmation(): TransferFact {
	return {
		type: "transfer",
		trust: "seen",
		receipt,
		transactionId: receipt,
		account: "600000",
		reference,
		occurredAt: new Date(timestamp),
		network: "mpesa",
		asset: "KES",
		value: { currency: "KES", decimals: 2, baseUnits: 15000n },
	};
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-11-05T10:00:00Z"));
	calls.length = 0;
	responses = [];
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		if (init.method === "GET")
			return Response.json({ access_token: "shop-token", expires_in: "3599" });
		calls.push({
			url,
			authorization: new Headers(init.headers).get("Authorization"),
			body: JSON.parse(String(init.body)),
		});
		const response = responses.shift();
		if (!response) throw new Error("Unexpected pull");
		return Response.json(response);
	});
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});
test("Pull verification needs an explicit paybill opt-in and never runs on a collection-only connection", async () => {
	for (const enabled of ["true", ""]) {
		const provider = await connect({
			DARAJA_C2B_VERIFICATION: "",
			DARAJA_C2B_ENABLED: enabled,
		});
		expect(provider.verifyTransfer).toBeUndefined();
		expect(provider.reconciliation).toBeUndefined();
	}
	await expect(connect({ DARAJA_C2B_ENABLED: "false" })).rejects.toThrow(
		"DARAJA_C2B_VERIFICATION",
	);
	await expect(
		connect({ DARAJA_C2B_VERIFICATION: "anything" }),
	).rejects.toThrow("DARAJA_C2B_VERIFICATION");
	await expect(
		connect({ DARAJA_TRANSACTION_TYPE: "till", DARAJA_TILL_NUMBER: "123456" }),
	).rejects.toThrow("paybill");
	expect(calls).toHaveLength(0);
});
test("independent Pull verifies the exact seen receipt and checks every page before finality", async () => {
	const provider = await connect();
	const route = provider.callbacks.find(
		(item) => item.name === "c2bConfirmation",
	)!;
	const event = await route.dispatch(
		{
			headers: new Headers(),
			query: new URLSearchParams(),
			receivedAt: new Date(),
			sourceIp: "196.201.214.200",
			body: new TextEncoder().encode(
				JSON.stringify({
					TransactionType: "Pay Bill",
					TransID: receipt,
					TransTime: "20261105120000",
					TransAmount: "150.00",
					BusinessShortCode: "600000",
					BillRefNumber: reference,
					InvoiceNumber: "",
					OrgAccountBalance: "150.00",
					ThirdPartyTransID: "",
					MSISDN: "2547 ***** 126",
					FirstName: "Customer",
				}),
			),
		},
		signal,
	);
	if (event.type !== "event" || event.facts?.[0]?.type !== "transfer")
		throw new Error("Expected seen receipt");
	const observed = event.facts[0];
	expect(observed).toEqual(confirmation());
	expect(calls).toHaveLength(0);
	const unrelated = Array.from({ length: 251 }, (_, i) => ({
		...row,
		transactionId: "Z" + String(i).padStart(9, "0"),
	}));
	responses = [
		page(...unrelated),
		page({ ...row, ShortCode: "600000", TransactionStatus: "Completed" }),
		empty,
	];
	const proof = await provider.verifyTransfer!(
		{ ...observed, payer: "not proof", matchKeys: ["other"] },
		signal,
	);
	expect(proof).toEqual({ ...confirmation(), trust: "final" });
	expect(observed.trust).toBe("seen");
	expect(calls).toEqual(
		["0", "251", "252"].map((OffSetValue) => ({
			url: "https://sandbox.safaricom.co.ke/pulltransactions/v1/query",
			authorization: "Bearer shop-token",
			body: {
				ShortCode: "600000",
				StartDate: "2026-11-05 11:50:00",
				EndDate: "2026-11-05 12:10:00",
				OffSetValue,
			},
		})),
	);
});
test("receipt identity, account, denomination and history are checked before any lookup", async () => {
	const provider = await connect();
	const input = confirmation();
	for (const changes of [
		{ trust: "final" },
		{ account: "600001" },
		{ network: "other" },
		{ asset: "USD" },
		{ receipt: "RKL51ZDR4X" },
		{ reference: null },
		{ receipt: "bad", transactionId: "bad" },
		{ origin: { source: 1, sources: 1, blockId: "foreign" } },
		{ occurredAt: new Date("2026-11-03T09:59:59Z") },
		{ occurredAt: new Date("2026-11-05T11:00:00Z") },
		{ value: { ...input.value, baseUnits: 15001n } },
		{ value: { ...input.value, currency: "USD" } },
		{ value: { ...input.value, decimals: 0 } },
	] satisfies Partial<TransferFact>[])
		expect(
			await provider.verifyTransfer!({ ...input, ...changes }, signal),
		).toBeNull();
	expect(calls).toHaveLength(0);
});
test("a conflicting or incomplete Pull record cannot settle the receipt", async () => {
	const provider = await connect();
	for (const patch of [
		{ shortCode: "600001" },
		{ BusinessShortCode: 600001 },
		{ amount: "150.01" },
		{ amount: "0" },
		{ amount: "1.5e2" },
		{ amount: undefined },
		{ trxDate: "2026-11-05T09:00:01Z" },
		{ trxDate: "2026-11-05T09:00:00.001Z" },
		{ trxDate: "2026-11-05T09:00:00.0001Z" },
		{ trxDate: "2026-11-05T09:00Z" },
		{ trxDate: "invalid" },
		{ trxDate: undefined },
		{ billreference: "inv-42" },
		{ billreference: " INV-42" },
		{ billreference: "" },
		{ transactiontype: "c2b-buy-goods-debit" },
		{ transactiontype: undefined },
		{ TransactionStatus: "Reversed" },
		{ ResultCode: "1" },
		{ ResponseCode: "500" },
		{ currency: "USD" },
	]) {
		responses = [page({ ...row, ...patch })];
		expect(await provider.verifyTransfer!(confirmation(), signal)).toBeNull();
	}
});
test("a second receipt claim or a malformed continuation invalidates a match on an earlier page", async () => {
	const provider = await connect();
	for (const next of [
		page(row),
		page({ ...row, amount: "1.00" }),
		page({ transactionId: receipt }),
		page({ noTransaction: true }),
		{ ...page(row), ResponseCode: "1001" },
		{ ...empty, ShortCode: "600001" },
		{ ...page(), Response: "invalid" },
	]) {
		responses = [page(row), next];
		expect(await provider.verifyTransfer!(confirmation(), signal)).toBeNull();
	}
});
test("no record yet, provider failure or interruption after an initial match leaves verification retryable", async () => {
	const provider = await connect();
	const error = {
		ResponseCode: "500",
		ResponseMessage: "Internal Error",
		Response: [[row]],
	};
	for (const batch of [
		[empty],
		[page({ ...row, transactionId: "RKL51ZDR4X" }), empty],
		[error],
		[page(row), error],
		[page(row)],
	]) {
		responses = batch;
		await expect(
			provider.verifyTransfer!(confirmation(), signal),
		).rejects.toThrow();
	}
	const previous = calls.length;
	await expect(
		provider.verifyTransfer!(confirmation(), AbortSignal.abort()),
	).rejects.toThrow();
	expect(calls).toHaveLength(previous);
});

test("a confirmed payment above the Paybill limit stays unverified even when the pull row matches", async () => {
	const provider = await connect();
	const input = confirmation();
	responses = [page({ ...row, amount: "250001" }), empty];
	expect(
		await provider.verifyTransfer!(
			{ ...input, value: { ...input.value, baseUnits: 25000100n } },
			signal,
		),
	).toBeNull();
	expect(calls).toHaveLength(0);
});

const window = {
	from: new Date("2026-11-05T09:00:00Z"),
	to: new Date("2026-11-05T10:00:00Z"),
};

test("a scheduled Pull recovers every Paybill debit across pages and ignores other transactions", async () => {
	const provider = daraja();
	const values = new Map(Object.entries(config));
	const registry = await createProviderRegistry({
		mode: "test",
		baseURL: "https://shop.example/api",
		providers: {
			shop: {
				...provider,
				inspect: () => provider.inspect((name) => values.get(name)),
				connect: (input) =>
					provider.connect({ ...input, readEnv: (name) => values.get(name) }),
			},
		},
	});
	const { reconciliationSources, reconcile } = registry.observations;
	expect(reconciliationSources).toEqual([
		{
			registration: "shop",
			merchant: "default",
			account: "600000",
			providerId: "daraja",
			testClock: null,
			mode: "test",
			network: "mpesa",
			historyMs: 172740000,
			windowMs: 21600000,
			overlapMs: 900000,
			intervalMs: 600000,
		},
	]);
	const source = reconciliationSources[0]!;
	const first = Array.from({ length: 251 }, (_, i) => ({
		...row,
		transactionId: "Z" + String(i).padStart(9, "0"),
	}));
	responses = [
		page(...first, {
			...row,
			transactionId: "RKL51ZDR4X",
			transactiontype: "c2b-buy-goods-debit",
		}),
		page({
			...row,
			BusinessShortCode: 600000,
			trxDate: "2026-11-05T13:00:00+03:00",
			status: "Completed",
			amount: "1.00",
			sender: "private",
		}),
		empty,
	];
	const transfers = await reconcile(source, window, signal);
	expect(transfers).toHaveLength(252);
	expect(transfers[0]).toEqual({
		...confirmation(),
		trust: "final",
		transactionId: "Z000000000",
		receipt: "Z000000000",
	});
	expect(transfers[251]).toEqual({
		...confirmation(),
		trust: "final",
		occurredAt: window.to,
		value: { currency: "KES", decimals: 2, baseUnits: 100n },
	});
	expect(calls).toEqual(
		["0", "252", "253"].map((OffSetValue) => ({
			url: "https://sandbox.safaricom.co.ke/pulltransactions/v1/query",
			authorization: "Bearer shop-token",
			body: {
				ShortCode: "600000",
				StartDate: "2026-11-05 12:00:00",
				EndDate: "2026-11-05 13:00:00",
				OffSetValue,
			},
		})),
	);
	responses = [
		page(
			{ ...row, amount: "12.50" },
			{ ...row, transactionId: "RKL51ZDR4X", amount: "250001" },
			{ ...row, transactionId: "RKL51ZDR4Y" },
		),
		empty,
	];
	const mixed = await reconcile(source, window, signal);
	expect(
		mixed.map((proof) => [
			proof.value.baseUnits,
			registry.observations.canApply(source, proof),
		]),
	).toEqual([
		[1250n, false],
		[25000100n, false],
		[15000n, true],
	]);
	responses = [empty];
	expect(await reconcile(source, window, signal)).toEqual([]);
	await registry.shutdown();
});

test("an invalid Paybill continuation fails the whole recovery window", async () => {
	const { reconciliation } = await connect();
	const next = { ...row, transactionId: "RKL51ZDR4X" };
	for (const continuation of [
		page(row),
		page({ ...row, amount: "152.00" }),
		page({ ...next, transactionId: "bad" }),
		page({ ...next, transactiontype: undefined }),
		page({ ...next, amount: "0.00" }),
		page({ ...next, amount: "250001.001" }),
		page({ ...next, amount: "1e4" }),
		page({ ...next, currency: "USD" }),
		page({ ...next, trxDate: "2026-11-05T08:59:59Z" }),
		page({ ...next, trxDate: "2026-11-05T10:00:01Z" }),
		page({ ...next, trxDate: "2026-11-05T09:00:01.0001Z" }),
		page({ ...next, billreference: " " }),
		page({ ...next, billreference: " INV-42" }),
		page({ ...next, transactionStatus: "Reversed" }),
		page({ ...next, short_code: "600001" }),
		{ ...empty, Response: [[next]] },
		{ ...empty, ShortCode: "600001" },
		{ ...page(), Response: "invalid" },
		{ ...page(next), ResponseCode: "500" },
	]) {
		responses = [page(row), continuation, empty];
		await expect(
			reconciliation!.scan(window, signal),
			JSON.stringify(continuation),
		).rejects.toThrow(/Paybill/);
	}
});

test("an interrupted, expired, imprecise or oversized Pull never requests a partial window", async () => {
	const { reconciliation } = await connect();
	for (const range of [
		{ ...window, to: new Date("2026-11-05T10:00:01Z") },
		{ ...window, from: new Date("2026-11-05T03:59:59Z") },
		{ ...window, from: new Date("2026-11-05T09:00:00.001Z") },
		{
			from: new Date("2026-11-03T09:59:59Z"),
			to: new Date("2026-11-03T10:30:00Z"),
		},
	]) {
		await expect(reconciliation!.scan(range, signal)).rejects.toThrow("window");
	}
	await expect(
		reconciliation!.scan(window, AbortSignal.abort(new Error("Cancelled"))),
	).rejects.toThrow("Cancelled");
	expect(calls).toHaveLength(0);
});
