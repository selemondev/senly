import { expect, test } from "vitest";

import { createProviderRegistry, definePaymentProvider } from "../src";
import type { LookupResult, ObservePort, TransferFact } from "../src";

const signal = new AbortController().signal;
const transfer: TransferFact = {
	kind: "transfer",
	account: "wallet",
	transactionId: "tx",
	receipt: "tx:0",
	network: "base",
	asset: "USDC",
	occurredAt: new Date(100),
	reference: null,
	trust: "final",
	value: { baseUnits: 1500000n, decimals: 6, currency: "USD" },
};

const config = {
	mode: "test",
	baseURL: "https://example.org/api",
	merchant: "shop",
	testClock: "january",
} as const;

function wallet(ports: Partial<ObservePort> = {}) {
	return definePaymentProvider({
		id: "wallet",
		name: "Wallet",
		version: 1,
		methods: {
			coin: {
				name: "USD Coin",
				decimals: 6,
				type: "stablecoin",
				flow: "PAYER_TRANSFER",
				currencies: ["USD"],
				network: "base",
				asset: "USDC",
			},
		},
		create: () => ({
			account: "wallet",
			observe: {
				async prepare() {
					throw new Error("No checkout requested.");
				},
				async scan() {
					return { cursor: "end", transfers: [] };
				},
				...ports,
			},
		}),
	})();
}

async function observe(ports: Partial<ObservePort> = {}) {
	const { observations, shutdown } = await createProviderRegistry({
		...config,
		providers: { current: wallet(ports) },
	});
	const [stream] = observations.streams();
	if (!stream) throw new Error("Missing wallet stream.");
	return { ...observations, shutdown, stream };
}

test("retiring a wallet preserves its checkpoint and resumes only that wallet", async () => {
	const first = await observe();
	const checkpoint = { ...first.stream };
	await first.shutdown();
	const { observations } = await createProviderRegistry({
		...config,
		providers: { replacement: wallet() },
		retired: {
			current: wallet({
				async head(method) {
					return { cursor: method + "-tip", latestTime: new Date(321) };
				},
				async scan({ method, cursor, upTo, pending }) {
					if (method !== "coin" || cursor !== "prior" || upTo !== "coin-tip")
						throw new Error("Wrong scan range.");
					return {
						cursor: upTo,
						transfers: [
							{ ...transfer, raw: "omit" },
							{ ...transfer, receipt: "tx:1" },
						],
						dropped: pending,
					};
				},
			}),
		},
	});
	expect(observations.streams().map((item) => item.registration)).toEqual([
		"replacement",
		"current",
	]);
	const head = await observations.head(checkpoint, signal);
	expect(head).toEqual({ cursor: "coin-tip", latestTime: new Date(321) });
	expect(
		await observations.scan(
			{
				stream: checkpoint,
				cursor: "prior",
				upTo: head.cursor,
				pending: ["gone:0"],
			},
			signal,
		),
	).toEqual({
		cursor: "coin-tip",
		transfers: [transfer, { ...transfer, receipt: "tx:1" }],
		dropped: ["gone:0"],
	});
});

test("a saved stream cannot be moved to a different source, scope or channel", async () => {
	const { stream, scan, shutdown } = await observe();
	for (const patch of [
		{ id: "unknown" },
		{ method: "card" },
		{ registration: "other" },
		{ providerId: "bank" },
		{ merchant: "other" },
		{ account: "new" },
		{ mode: "live" },
		{ testClock: null },
	] as const) {
		await expect(
			scan({ stream: { ...stream, ...patch }, cursor: null }, signal),
		).rejects.toThrow(/stream/);
	}
	await shutdown();
	await expect(scan({ stream, cursor: null }, signal)).rejects.toThrow(
		/closed/,
	);
});

test("a scan rejects a bad receipt before returning any part of the page", async () => {
	let next = transfer;
	const { scan, stream } = await observe({
		async scan() {
			return { cursor: "next", transfers: [transfer, next] };
		},
	});
	for (const patch of [
		{ account: "other" },
		{ network: "ethereum" },
		{ asset: "USDT" },
		{ value: { ...transfer.value, currency: "KES" } },
		{ value: { ...transfer.value, baseUnits: 0n } },
		{ receipt: "tx:0" },
	] as const) {
		next = { ...transfer, receipt: "tx:1", ...patch };
		await expect(scan({ stream, cursor: null }, signal)).rejects.toThrow();
	}
});

test("a scan only drops pending receipts absent from the page", async () => {
	let dropped: string[] = [];
	const { stream, scan } = await observe({
		async scan() {
			return { cursor: "next", transfers: [transfer], dropped };
		},
	});
	for (dropped of [["missing"], ["gone", "gone"], ["tx:0"]]) {
		await expect(
			scan({ stream, cursor: "start", pending: ["gone", "tx:0"] }, signal),
		).rejects.toThrow(/receipt/);
	}
});

test("scan and head reject broken checkpoints", async () => {
	const { stream, scan, head } = await observe({
		async head() {
			return { cursor: "tip", latestTime: new Date(NaN) };
		},
		async scan({ cursor }) {
			return { cursor: cursor === null ? " " : "next", transfers: [] };
		},
	});
	await expect(head(stream, signal)).rejects.toThrow(/head/);
	for (const range of [
		{ cursor: null },
		{ cursor: "" },
		{ cursor: "a", upTo: " " },
	])
		await expect(scan({ stream, ...range }, signal)).rejects.toThrow(TypeError);
});

test("a cancelled scan cannot advance the checkpoint", async () => {
	const controller = new AbortController();
	const { stream, scan } = await observe({
		async scan() {
			controller.abort(new Error("Cancelled scan"));
			return { cursor: "next", transfers: [transfer] };
		},
	});
	await expect(
		scan({ stream, cursor: null }, controller.signal),
	).rejects.toThrow(/Cancelled scan/);
});

test("lookup rejects a different transaction or conflicting finality", async () => {
	let result: LookupResult = { status: "pending", transfers: [transfer] };
	const { stream, lookup } = await observe({
		async lookup() {
			return result;
		},
	});
	const read = () => lookup({ stream, transactionId: "tx" }, signal);
	await expect(read()).rejects.toThrow(/finality/);
	result = { status: "final", transfers: [{ ...transfer, trust: "seen" }] };
	await expect(read()).rejects.toThrow(/finality/);
	result = {
		status: "final",
		transfers: [{ ...transfer, transactionId: "other" }],
	};
	await expect(read()).rejects.toThrow(/transaction/);
	result = { status: "pending", transfers: [{ ...transfer, trust: "seen" }] };
	expect(await read()).toEqual({
		status: "pending",
		transfers: [{ ...transfer, trust: "seen" }],
	});
	result = { status: "final", transfers: [transfer] };
	expect(await read()).toEqual({ status: "final", transfers: [transfer] });
});

test("lookup distinguishes a missing transaction from a refusal and hides raw codes", async () => {
	const { stream, lookup } = await observe({
		async lookup({ transactionId }) {
			if (transactionId === "missing") return { status: "not_found" };
			return { status: "failed", providerCode: "raw-provider-code" };
		},
	});
	expect(await lookup({ stream, transactionId: "missing" }, signal)).toEqual({
		status: "not_found",
	});
	const failed = await lookup({ stream, transactionId: "declined" }, signal);
	if (failed.status !== "failed") throw new Error("Expected a refusal.");
	expect(failed.error.code).toBe("PROVIDER_REFUSED");
	expect(JSON.stringify(failed)).not.toContain("raw-provider-code");
});

test("scan-only providers report unsupported checks without fabricating results", async () => {
	const { stream, head, lookup, scan } = await observe();
	await expect(head(stream, signal)).rejects.toThrow(/support/);
	await expect(lookup({ stream, transactionId: "tx" }, signal)).rejects.toThrow(
		/support/,
	);
	expect(await scan({ stream, cursor: null }, signal)).toEqual({
		cursor: "end",
		transfers: [],
		dropped: [],
	});
});

test("asset precision, receipt identity and finality survive preparation and lookup", async () => {
	const origin = { source: 0, sources: 1, blockId: "block-8", eventIndex: 0 };
	const finality = { reached: 12n, target: 12n };
	const payment = {
		money: { amount: 150, currency: "USD" as const },
		sessionId: "session",
		payer: {},
		reference: "ref-1",
		idempotencyKey: "key-1",
	};
	const evidence = {
		...transfer,
		origin,
		finality,
		matchKeys: ["ref:wallet:USDC:order", "amt:wallet:USDC:1500000"],
	};
	let next = evidence;
	const provider = wallet({
		async prepare({ money }) {
			return {
				type: "send_transfer",
				network: "base",
				asset: "USDC",
				recipient: "wallet",
				reference: "order",
				money,
				expiresAt: new Date(123),
			};
		},
		async lookup() {
			return { status: "final", transfers: [next] };
		},
	});
	const { payments, observations } = await createProviderRegistry({
		...config,
		providers: { wallet: provider },
	});
	const optionId = payments.options(payment)[0]!.id;
	const plan = await payments.prepare({ ...payment, optionId });
	expect(plan).toMatchObject({
		kind: "waiting_for_transfer",
		expected: transfer.value,
		matchKeys: evidence.matchKeys,
	});
	const lookup = () =>
		observations.lookup(
			{ stream: observations.streams()[0]!, transactionId: "tx" },
			signal,
		);
	expect(await lookup()).toEqual({ status: "final", transfers: [evidence] });
	for (const patch of [
		{ finality: { ...finality, reached: 11n } },
		{ origin: { ...origin, source: 1 } },
		{ value: { ...transfer.value, decimals: 5 } },
	]) {
		next = { ...evidence, ...patch };
		await expect(lookup()).rejects.toThrow();
	}
});

test("reconciliation binds the active source, time range and native payment channel before returning any proof", async () => {
	const proof = {
		...transfer,
		trust: "final",
		network: "bank",
		asset: "KES",
		reference: "INV-42",
		value: { baseUnits: 15000n, decimals: 2, currency: "KES" },
	} as const;
	let next = {};
	const bank = definePaymentProvider({
		id: "bank",
		name: "Bank",
		version: 1,
		methods: {
			wire: {
				name: "Wire",
				type: "wire",
				network: "bank",
				flow: "HOSTED",
				currencies: ["KES"],
				amountStep: { KES: 100 },
			},
		},
		create: () => ({
			account: "wallet",
			collect: {
				async send() {
					throw new Error("No checkout requested.");
				},
				async query() {
					throw new Error("No query requested.");
				},
			},
			reconciliation: {
				network: "bank",
				historyMs: 10000,
				windowMs: 200,
				overlapMs: 20,
				intervalMs: 100,
				async scan(range) {
					range.from.setTime(0);
					return [
						proof,
						{ ...proof, receipt: "other", transactionId: "other", ...next },
					];
				},
			},
		}),
	})();
	const { observations, shutdown } = await createProviderRegistry({
		...config,
		providers: { current: bank },
		retired: { former: bank },
	});
	const { reconciliationSources, reconcile } = observations;
	expect(reconciliationSources.map((source) => source.registration)).toEqual([
		"current",
	]);
	const source = reconciliationSources[0]!;
	const window = { from: new Date(90), to: new Date(150) };
	for (const patch of [
		{ registration: "former" },
		{ merchant: "other" },
		{ network: "other" },
		{ account: "other" },
		{ providerId: "other" },
		{ testClock: null },
		{ windowMs: 400 },
	]) {
		await expect(
			reconcile({ ...source, ...patch }, window, signal),
		).rejects.toThrow("source");
	}
	for (const patch of [
		{ trust: "seen" },
		{ account: "foreign" },
		{ network: "foreign" },
		{ asset: "USD" },
		{ reference: null },
		{ reference: " " },
		{ receipt: "tx:0" },
		{ transactionId: "tx" },
		{ occurredAt: new Date(89) },
		{ occurredAt: new Date(151) },
		{ value: { ...proof.value, currency: "USD" } },
		{ value: { ...proof.value, decimals: 3 } },
		{ value: { ...proof.value, baseUnits: 9007199254740992n } },
		{ origin: { source: 0, sources: 1, blockId: "block" } },
	]) {
		next = patch;
		await expect(reconcile(source, window, signal)).rejects.toThrow(
			/transfer|identifier/i,
		);
	}
	next = { value: { ...proof.value, baseUnits: 101n } };
	const proofs = await reconcile(source, window, signal);
	expect(observations.canApply(source, proofs[0]!)).toBe(true);
	expect(observations.canApply(source, proofs[1]!)).toBe(false);
	expect(
		observations.canApply({ ...source, account: "other" }, proofs[0]!),
	).toBe(false);
	expect(window.from).toEqual(new Date(90));
	await shutdown();
	await expect(reconcile(source, window, signal)).rejects.toThrow("closed");
});
