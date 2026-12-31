import { ProviderUnavailableError } from "@senly/errors";
import { flushRuntimeLogs, initRuntimeLogger } from "@senly/logger";
import { subscribeToLogs } from "@senly/logger/stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
	createProviderCalls,
	type ProviderCallOptions,
	type ProviderCalls,
} from "@/core/circuit-breaker/provider-call-policy";
import type {
	BalanceRequestInput,
	BalanceRequestResult,
	InboundRequest,
	InboundResult,
	LookupInput,
	LookupResult,
	NetworkCheck,
	PaymentProviderAdapter,
	PayoutQueryInput,
	PayoutStartInput,
	PayoutStartResult,
	ProviderDescription,
	ProviderNetwork,
	ProviderResult,
	QueryInput,
	RefundQueryInput,
	RefundStartInput,
	RefundStartResult,
	ScanInput,
	ScanResult,
	SendInput,
	SendResult,
	StreamHead,
} from "@/core/payments/contract";

const pushNetwork = (id: string, slug: string): ProviderNetwork => ({
	id,
	slug,
	name: slug,
	family: "mpesa",
	methodType: "mobile_money",
	testnet: true,
	payer: { type: "phone", prefixes: ["254"] },
	accounts: ["174379"],
	acceptsUnsolicited: true,
	expectedWaitSeconds: { min: 5, max: 60 },
	explorerName: null,
	explorerTxTemplate: null,
	flow: "PUSH_PROMPT",
	assets: [],
});

const description: ProviderDescription = {
	networks: [pushNetwork("mpesa", "mpesa"), pushNetwork("airtel:ke", "airtel")],
	refunds: "provider",
	partialRefunds: true,
	timing: {
		checksAfterMs: [],
		checkEveryMs: 60_000,
		hintChecksAfterMs: [],
		unknownOutcomeFailAfterMs: null,
		silentQueryAfterMs: null,
		promptExpiresAfterMs: null,
		promptWatchAfterMs: null,
		receiptChecksAfterMs: {},
	},
};

const sendInput: SendInput = {
	paymentIntentId: "pi_1",
	reference: "pat_1",
	idempotencyKey: "pat_1",
	network: "mpesa",
	assetId: "KES",
	payer: "254708000001",
	amount: 150_000n,
	now: new Date("2026-11-19T10:00:00Z"),
};

const queryInput: QueryInput = {
	reference: "pat_1",
	network: "mpesa",
	providerReference: "ws_1",
	events: [],
	now: new Date(0),
};

const lookupInput: LookupInput = {
	network: "airtel:ke",
	transaction: "SKJ1",
	purpose: "settle",
	prior: null,
	events: [],
	now: new Date(0),
};

const scanInput: ScanInput = {
	stream: "mpesa-pull",
	after: { order: 10n, token: "10" },
	upTo: { order: 20n, token: "20" },
	now: new Date(0),
	pending: [],
};

const inboundRequest: InboundRequest = {
	route: "stk",
	method: "POST",
	sourceIp: null,
	headers: {},
	query: {},
	body: new Uint8Array(),
};

const hang = <T>(): Promise<T> => Promise.withResolvers<T>().promise;

const fakeAdapter = () => {
	const ports = {
		describe: vi.fn(() => description),
		normalizePayer: vi.fn((_network: string, value: string) => value.trim()),
		prepare: vi.fn(() => ({ type: "refused" as const, code: "unsupported" })),
		send: vi.fn(
			async (_input: SendInput, _signal: AbortSignal): Promise<SendResult> => ({
				type: "started",
				providerReference: "ws_1",
			}),
		),
		query: vi.fn(
			async (
				_input: QueryInput,
				_signal: AbortSignal,
			): Promise<ProviderResult> => ({ status: "pending", raw: null }),
		),
		lookup: vi.fn(
			async (
				_input: LookupInput,
				_signal: AbortSignal,
			): Promise<LookupResult> => ({ status: "not_found" }),
		),
		verify: vi.fn(
			async (
				_request: InboundRequest,
				_signal: AbortSignal,
			): Promise<"trusted" | "untrusted"> => "trusted",
		),
		handle: vi.fn(
			async (
				_request: InboundRequest,
				_signal: AbortSignal,
			): Promise<InboundResult> => ({
				type: "accepted",
				eventId: null,
				providerCode: null,
				facts: [],
				redactedBody: null,
			}),
		),
		head: vi.fn(
			async (
				_stream: string,
				_now: Date,
				_signal: AbortSignal,
			): Promise<StreamHead> => ({
				position: { order: 10n, token: "10" },
				headTime: new Date(0),
				latestTime: null,
			}),
		),
		scan: vi.fn(
			async (_input: ScanInput, _signal: AbortSignal): Promise<ScanResult> => ({
				facts: [],
				dropped: [],
				next: { order: 20n, token: "20" },
				nextTime: null,
			}),
		),
		refundStart: vi.fn(
			async (
				_input: RefundStartInput,
				_signal: AbortSignal,
			): Promise<RefundStartResult> => ({
				type: "started",
				providerRefundReference: null,
			}),
		),
		refundQuery: vi.fn(
			async (
				_input: RefundQueryInput,
				_signal: AbortSignal,
			): Promise<ProviderResult> => ({ status: "pending", raw: null }),
		),
		payoutStart: vi.fn(
			async (
				_input: PayoutStartInput,
				_signal: AbortSignal,
			): Promise<PayoutStartResult> => ({
				type: "started",
				providerPayoutReference: null,
			}),
		),
		payoutQuery: vi.fn(
			async (
				_input: PayoutQueryInput,
				_signal: AbortSignal,
			): Promise<ProviderResult> => ({ status: "pending", raw: null }),
		),
		balanceRequest: vi.fn(
			async (
				_input: BalanceRequestInput,
				_signal: AbortSignal,
			): Promise<BalanceRequestResult> => ({
				type: "started",
				reference: "request",
				providerReference: "answer",
			}),
		),
		check: vi.fn(
			async (
				_input: { network: string },
				_signal: AbortSignal,
			): Promise<NetworkCheck> => ({
				outcome: "passed",
				code: null,
				results: [],
				latestTime: null,
			}),
		),
	};
	const adapter: PaymentProviderAdapter = {
		id: "FAKE",
		describe: ports.describe,
		collect: {
			normalizePayer: ports.normalizePayer,
			prepare: ports.prepare,
			send: ports.send,
			query: ports.query,
			lookup: ports.lookup,
		},
		inbound: {
			routes: {
				stk: {
					method: "POST",
					path: "/stk",
					network: "mpesa",
					handle: ports.handle,
				},
			},
			verify: ports.verify,
		},
		observe: {
			streams: () => [
				{
					id: "mpesa-pull",
					network: "mpesa",
					activeEveryMs: 60_000,
					idleEveryMs: 300_000,
					historyMs: 86_400_000,
				},
			],
			head: ports.head,
			scan: ports.scan,
		},
		refund: { start: ports.refundStart, query: ports.refundQuery },
		payout: { start: ports.payoutStart, query: ports.payoutQuery },
		balance: { accounts: () => [], request: ports.balanceRequest },
		errors: {
			codes: {
				collect: new Map(),
				refund: new Map(),
				payout: new Map(),
				balance: new Map(),
			},
			fallback: "provider_error",
		},
		check: ports.check,
	};
	return { adapter, ports };
};

const opened: ProviderCalls[] = [];

const callsFor = (
	adapter: PaymentProviderAdapter,
	options: ProviderCallOptions = {},
) => {
	const calls = createProviderCalls(adapter, {
		...options,
		settings: {
			retries: 2,
			retryBaseDelayMs: 10,
			retryMaxDelayMs: 40,
			...options.settings,
		},
	});
	opened.push(calls);
	return calls;
};

const settled = async <T>(pending: Promise<T>): Promise<T> => {
	await vi.advanceTimersByTimeAsync(31_000);
	return pending;
};

const track = <T>(pending: Promise<T>) => {
	const state = { done: false };
	void pending.then(() => {
		state.done = true;
	});
	return state;
};

beforeEach(() => {
	vi.useFakeTimers();
});

afterEach(() => {
	for (const calls of opened.splice(0)) calls.shutdown();
	vi.useRealTimers();
});

describe("describe, normalizePayer and prepare", () => {
	test("run directly with no breaker", () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);

		expect(calls.describe()).toBe(description);
		expect(calls.normalizePayer("mpesa", " 254708000001 ")).toBe(
			"254708000001",
		);
		expect(
			calls.prepare({
				reference: "pat_1",
				network: "mpesa",
				assetId: "KES",
				payer: null,
				expectedAmount: 100n,
				offset: 0n,
				entropy: new Uint8Array(32),
			}),
		).toEqual({ type: "refused", code: "unsupported" });
		expect(ports.describe).toHaveBeenCalledTimes(1);
		expect(ports.normalizePayer).toHaveBeenCalledTimes(1);
		expect(ports.prepare).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.fires).toBe(0);
	});
});

describe("verify, handle and check", () => {
	test("a hung verify times out once and never touches the breaker", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.verify.mockImplementation(hang);
		const calls = callsFor(adapter);

		await expect(settled(calls.verify(inboundRequest))).resolves.toEqual({
			ok: false,
			failure: { kind: "timeout" },
		});
		await expect(calls.handle(inboundRequest)).resolves.toMatchObject({
			ok: true,
		});
		expect(ports.verify).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.fires).toBe(0);
	});

	test("an unavailable or timed-out check is inconclusive", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);
		const inconclusive = {
			ok: true,
			value: {
				outcome: "inconclusive",
				code: null,
				results: [],
				latestTime: null,
			},
		};

		ports.check.mockRejectedValueOnce(new ProviderUnavailableError());
		await expect(calls.check({ network: "mpesa" })).resolves.toEqual(
			inconclusive,
		);
		ports.check.mockImplementationOnce(hang);
		await expect(settled(calls.check({ network: "mpesa" }))).resolves.toEqual(
			inconclusive,
		);
		expect(ports.check).toHaveBeenCalledTimes(2);
		expect(calls.breaker("mpesa").stats.fires).toBe(0);
	});
});

describe("timeouts", () => {
	test("a timeout aborts the adapter's signal and no timer outlives a call", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);

		await expect(calls.verify(inboundRequest)).resolves.toMatchObject({
			ok: true,
		});
		expect(vi.getTimerCount()).toBe(0);

		let seen: AbortSignal | undefined;
		ports.send.mockImplementationOnce((_input, signal) => {
			seen = signal;
			return hang();
		});
		const pending = calls.send(sendInput);
		await vi.advanceTimersByTimeAsync(30_000);
		await expect(pending).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "timeout" },
		});
		expect(seen?.aborted).toBe(true);
		await expect(calls.send(sendInput)).resolves.toMatchObject({
			type: "started",
		});
		calls.shutdown();
		expect(vi.getTimerCount()).toBe(0);
	});

	type TimedProviderCall = (
		calls: ProviderCalls,
	) => Promise<
		Awaited<ReturnType<ProviderCalls["head" | "lookup" | "verify" | "handle"]>>
	>;

	test.each<[string, TimedProviderCall]>([
		["head", (calls) => calls.head("mpesa-pull", new Date(0))],
		["lookup", (calls) => calls.lookup(lookupInput)],
		["verify", (calls) => calls.verify(inboundRequest)],
		["handle", (calls) => calls.handle(inboundRequest)],
	])("%s times out at 10 s", async (method, call) => {
		const { adapter, ports } = fakeAdapter();
		ports.head.mockImplementation(hang);
		ports.lookup.mockImplementation(hang);
		ports.verify.mockImplementation(hang);
		ports.handle.mockImplementation(hang);
		const calls = callsFor(adapter, { settings: { retries: 0 } });

		const pending = call(calls);
		const state = track(pending);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(state.done, method).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toMatchObject({
			ok: false,
			failure: { kind: "timeout" },
		});
	});

	test("check times out at 10 s as inconclusive", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.check.mockImplementation(hang);
		const calls = callsFor(adapter, { settings: { retries: 0 } });

		const pending = calls.check({ network: "mpesa" });
		const state = track(pending);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(state.done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toEqual({
			ok: true,
			value: {
				outcome: "inconclusive",
				code: null,
				results: [],
				latestTime: null,
			},
		});
	});

	test("an adapter's checkTimeoutMs raises a shorter caller check timeout", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.describe.mockReturnValue({
			...description,
			timing: { ...description.timing, checkTimeoutMs: 16_000 },
		});
		ports.check.mockImplementation(hang);
		const calls = callsFor(adapter, {
			settings: { retries: 0, timeoutMs: { check: 5_000 } },
		});

		const pending = calls.check({ network: "mpesa" });
		const state = track(pending);
		await vi.advanceTimersByTimeAsync(15_999);
		expect(state.done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toMatchObject({
			ok: true,
			value: { outcome: "inconclusive" },
		});
	});

	test.each<[string, (calls: ProviderCalls) => Promise<{ ok: boolean }>]>([
		["query", (calls) => calls.query(queryInput)],
		["scan", (calls) => calls.scan(scanInput)],
	])("%s keeps the 30 s timeout", async (method, call) => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockImplementation(hang);
		ports.scan.mockImplementation(hang);
		const calls = callsFor(adapter, { settings: { retries: 0 } });

		const pending = call(calls);
		const state = track(pending);
		await vi.advanceTimersByTimeAsync(29_999);
		expect(state.done, method).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await expect(pending).resolves.toEqual({
			ok: false,
			failure: { kind: "timeout" },
			attempts: 1,
		});
	});
});

describe("send, refund.start, payout.start and balance.request", () => {
	test("a throw from send is outcome_unknown after exactly one call", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.send.mockRejectedValue(new TypeError("socket hang up"));
		const calls = callsFor(adapter);

		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "defect", errorClass: "TypeError" },
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.failures).toBe(1);
	});

	test("an abort during send is outcome_unknown and send is not called again", async () => {
		const { adapter, ports } = fakeAdapter();
		const caller = new AbortController();
		let seen: AbortSignal | undefined;
		ports.send.mockImplementation((_input, signal) => {
			seen = signal;
			return hang();
		});
		const calls = callsFor(adapter);

		const pending = calls.send(sendInput, caller.signal);
		await vi.advanceTimersByTimeAsync(10);
		caller.abort();
		await expect(settled(pending)).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "aborted" },
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
		expect(seen?.aborted).toBe(true);
		expect(calls.breaker("mpesa").stats.failures).toBe(0);
	});

	test("a caller abort of the half-open probe keeps the breaker open", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);
		const breaker = calls.breaker("mpesa");
		breaker.open();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(breaker.halfOpen).toBe(true);

		const caller = new AbortController();
		ports.send.mockImplementationOnce(hang);
		const probe = calls.send(sendInput, caller.signal);
		await vi.advanceTimersByTimeAsync(10);
		caller.abort();
		await expect(probe).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "aborted" },
		});
		expect(breaker.opened).toBe(true);
		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "not_sent",
			reason: "breaker_open",
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
	});

	test("a rejection after the send started is outcome_unknown, not not_sent", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);
		calls.breaker("mpesa").on("success", () => {
			throw new Error("listener failed");
		});

		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "defect", errorClass: "Error" },
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
	});

	test("a send answer that is not an object is outcome_unknown with a defect", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.send.mockImplementationOnce(async () => JSON.parse("null"));
		const calls = callsFor(adapter);

		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "defect", errorClass: "null" },
		});
	});

	test("a send that outlives the timeout is outcome_unknown", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.send.mockImplementation(hang);
		const calls = callsFor(adapter);

		await expect(settled(calls.send(sendInput))).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "timeout" },
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.failures).toBe(1);
	});

	test("process shutdown during send is outcome_unknown", async () => {
		const { adapter, ports } = fakeAdapter();
		const shutdown = new AbortController();
		ports.send.mockImplementation(hang);
		const calls = callsFor(adapter, { shutdown: shutdown.signal });

		const pending = calls.send(sendInput);
		await vi.advanceTimersByTimeAsync(10);
		shutdown.abort();
		await expect(pending).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "aborted" },
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
	});

	test("an adapter's own outcome_unknown is passed through", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.send.mockResolvedValue({ type: "outcome_unknown" });
		const calls = callsFor(adapter);

		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "outcome_unknown",
			failure: null,
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
	});

	test("a send that never started is not_sent", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);
		const aborted = new AbortController();
		aborted.abort();

		await expect(calls.send(sendInput, aborted.signal)).resolves.toEqual({
			type: "not_sent",
			reason: "aborted",
		});
		calls.breaker("mpesa").open();
		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "not_sent",
			reason: "breaker_open",
		});
		expect(ports.send).not.toHaveBeenCalled();
	});

	test("an open breaker on one network leaves another network of the adapter sending", async () => {
		const { adapter, ports } = fakeAdapter();
		const calls = callsFor(adapter);

		calls.breaker("mpesa").open();
		await expect(calls.send(sendInput)).resolves.toEqual({
			type: "not_sent",
			reason: "breaker_open",
		});
		const airtel = { ...sendInput, network: "airtel:ke" };
		await expect(calls.send(airtel)).resolves.toEqual({
			type: "started",
			providerReference: "ws_1",
		});
		expect(ports.send).toHaveBeenCalledTimes(1);
		expect(ports.send).toHaveBeenCalledWith(airtel, expect.any(AbortSignal));
		expect(calls.breaker("airtel:ke").opened).toBe(false);
	});

	test("breakers are named provider:<id>:<slug>", () => {
		const { adapter } = fakeAdapter();
		const calls = callsFor(adapter);

		expect(calls.breaker("mpesa").name).toBe("provider:fake:mpesa");
		expect(calls.breaker("airtel:ke").name).toBe("provider:fake:airtel");
		expect(calls.breaker("airtel:ke")).not.toBe(calls.breaker("mpesa"));
	});

	test("refund.start, payout.start and balance.request run once and return outcome_unknown on a throw", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.refundStart.mockRejectedValue(
			new ProviderUnavailableError({ retryAfterMs: 5 }),
		);
		ports.payoutStart.mockRejectedValue(new RangeError("bad amount"));
		ports.balanceRequest.mockRejectedValue(new ProviderUnavailableError());
		const calls = callsFor(adapter);

		await expect(
			calls.refundStart({
				reference: "re_1",
				idempotencyKey: "re_1",
				network: "mpesa",
				receipt: "SKJ1",
				assetId: "KES",
				amount: 100n,
				payer: null,
			}),
		).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "unavailable", source: null, retryAfterMs: 5 },
		});
		await expect(
			calls.payoutStart({
				reference: "po_1",
				idempotencyKey: "po_1",
				network: "mpesa",
				assetId: "KES",
				amount: 100n,
				recipient: "254708000001",
			}),
		).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "defect", errorClass: "RangeError" },
		});
		await expect(
			calls.balanceRequest({
				reference: "bal_1",
				network: "mpesa",
				purpose: "collect",
			}),
		).resolves.toEqual({
			type: "outcome_unknown",
			failure: { kind: "unavailable", source: null, retryAfterMs: null },
		});
		expect(ports.refundStart).toHaveBeenCalledTimes(1);
		expect(ports.payoutStart).toHaveBeenCalledTimes(1);
		expect(ports.balanceRequest).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.failures).toBe(3);
	});
});

describe("query, lookup, refund.query, payout.query, head and scan", () => {
	test("a throw other than ProviderUnavailableError is a breaker failure and is not retried", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(new SyntaxError("Unexpected token <"));
		const calls = callsFor(adapter);

		await expect(calls.query(queryInput)).resolves.toEqual({
			ok: false,
			failure: { kind: "defect", errorClass: "SyntaxError" },
			attempts: 1,
		});
		expect(ports.query).toHaveBeenCalledTimes(1);
		expect(calls.breaker("mpesa").stats.failures).toBe(1);
	});

	test("the defect log names the error class and never its message", async () => {
		vi.useRealTimers();
		await initRuntimeLogger("provider-call-policy-test", { silent: true });
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(
			new SyntaxError("https://rpc.example/v1/key-abc123 returned <html>"),
		);
		const calls = callsFor(adapter);
		const logged: unknown[] = [];
		const unsubscribe = subscribeToLogs((event) => void logged.push(event), {
			filter: (event) => event.action === "provider.call_defect",
		});
		try {
			await calls.query(queryInput);
			await flushRuntimeLogs();
		} finally {
			unsubscribe();
		}

		expect(logged).toHaveLength(1);
		expect(logged[0]).toMatchObject({
			details: { method: "collect.query", errorClass: "SyntaxError" },
		});
		expect(JSON.stringify(logged)).not.toContain("key-abc123");
	});

	test("ProviderUnavailableError is classified as unavailable and retried up to the limit", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.lookup.mockRejectedValue(new ProviderUnavailableError({ source: 1 }));
		const calls = callsFor(adapter);

		await expect(settled(calls.lookup(lookupInput))).resolves.toEqual({
			ok: false,
			failure: { kind: "unavailable", source: 1, retryAfterMs: null },
			attempts: 3,
		});
		expect(ports.lookup).toHaveBeenCalledTimes(3);
		expect(calls.breaker("airtel:ke").stats.failures).toBe(3);
	});

	test("a read of an adapter that retries its own reads runs once", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.lookup.mockRejectedValue(new ProviderUnavailableError({ source: 1 }));
		const calls = callsFor({ ...adapter, readsRetried: true });

		await expect(settled(calls.lookup(lookupInput))).resolves.toEqual({
			ok: false,
			failure: { kind: "unavailable", source: 1, retryAfterMs: null },
			attempts: 1,
		});
		expect(ports.lookup).toHaveBeenCalledTimes(1);
	});

	test("a timed-out read is retried and the retry's answer is returned", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.head.mockImplementationOnce(hang);
		const calls = callsFor(adapter);

		await expect(
			settled(calls.head("mpesa-pull", new Date(0))),
		).resolves.toMatchObject({ ok: true, attempts: 2 });
		expect(ports.head).toHaveBeenCalledTimes(2);
	});

	test("scan, refund.query and payout.query retry an unavailable read", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.scan.mockRejectedValueOnce(new ProviderUnavailableError());
		ports.refundQuery.mockRejectedValueOnce(new ProviderUnavailableError());
		ports.payoutQuery.mockRejectedValueOnce(new ProviderUnavailableError());
		const calls = callsFor(adapter);

		await expect(settled(calls.scan(scanInput))).resolves.toMatchObject({
			ok: true,
			value: { next: { order: 20n, token: "20" } },
			attempts: 2,
		});
		await expect(
			settled(
				calls.refundQuery({
					reference: "re_1",
					network: "mpesa",
					providerRefundReference: null,
					events: [],
				}),
			),
		).resolves.toEqual({
			ok: true,
			value: { status: "pending", raw: null },
			attempts: 2,
		});
		await expect(
			settled(
				calls.payoutQuery({
					reference: "po_1",
					network: "airtel:ke",
					providerPayoutReference: null,
					events: [],
				}),
			),
		).resolves.toEqual({
			ok: true,
			value: { status: "pending", raw: null },
			attempts: 2,
		});
		expect(ports.scan).toHaveBeenCalledTimes(2);
		expect(ports.refundQuery).toHaveBeenCalledTimes(2);
		expect(ports.payoutQuery).toHaveBeenCalledTimes(2);
	});

	test("a retry-after longer than the back-off cap stops the retries", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(
			new ProviderUnavailableError({ retryAfterMs: 60_000 }),
		);
		const calls = callsFor(adapter);

		await expect(settled(calls.query(queryInput))).resolves.toMatchObject({
			ok: false,
			attempts: 1,
		});
		expect(ports.query).toHaveBeenCalledTimes(1);
	});

	test("the caller's signal cancels a retrying query during its back-off", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(new ProviderUnavailableError());
		const calls = callsFor(adapter, {
			settings: { retryBaseDelayMs: 5_000, retryMaxDelayMs: 10_000 },
		});
		const caller = new AbortController();

		const pending = calls.query(queryInput, caller.signal);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(ports.query).toHaveBeenCalledTimes(1);
		caller.abort();
		await expect(pending).resolves.toEqual({
			ok: false,
			failure: { kind: "aborted" },
			attempts: 1,
		});
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ports.query).toHaveBeenCalledTimes(1);
	});

	test("process shutdown during a back-off stops the retries", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(new ProviderUnavailableError());
		const shutdown = new AbortController();
		const calls = callsFor(adapter, {
			shutdown: shutdown.signal,
			settings: { retryBaseDelayMs: 5_000, retryMaxDelayMs: 10_000 },
		});

		const pending = calls.query(queryInput);
		await vi.advanceTimersByTimeAsync(1_000);
		shutdown.abort();
		await expect(pending).resolves.toEqual({
			ok: false,
			failure: { kind: "aborted" },
			attempts: 1,
		});
		await vi.advanceTimersByTimeAsync(20_000);
		expect(ports.query).toHaveBeenCalledTimes(1);
	});

	test("a caller abort during an in-flight read ends it without a retry", async () => {
		const { adapter, ports } = fakeAdapter();
		let seen: AbortSignal | undefined;
		ports.lookup.mockImplementation((_input, signal) => {
			seen = signal;
			return hang();
		});
		const calls = callsFor(adapter);
		const caller = new AbortController();

		const pending = calls.lookup(lookupInput, caller.signal);
		await vi.advanceTimersByTimeAsync(10);
		caller.abort();
		await expect(pending).resolves.toEqual({
			ok: false,
			failure: { kind: "aborted" },
			attempts: 1,
		});
		await vi.advanceTimersByTimeAsync(20_000);
		expect(seen?.aborted).toBe(true);
		expect(ports.lookup).toHaveBeenCalledTimes(1);
		expect(calls.breaker("airtel:ke").stats.failures).toBe(0);
	});

	test("an open breaker refuses reads without calling the adapter", async () => {
		const { adapter, ports } = fakeAdapter();
		ports.query.mockRejectedValue(new Error("bug"));
		const calls = callsFor(adapter, {
			settings: { breaker: { volumeThreshold: 2 } },
		});

		await calls.query(queryInput);
		await calls.query(queryInput);
		expect(calls.breaker("mpesa").opened).toBe(true);
		await expect(calls.query(queryInput)).resolves.toEqual({
			ok: false,
			failure: { kind: "breaker_open" },
			attempts: 1,
		});
		expect(ports.query).toHaveBeenCalledTimes(2);
	});
});
