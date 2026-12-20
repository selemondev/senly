import { inspect } from "node:util";

import { ProviderUnavailableError } from "@senly/errors";
import { ProviderWatchCursorStatus } from "@senly/machines";
import { isCurrency } from "@senly/shared";
import { describe, expect, test } from "vitest";

import {
	createProviderCalls,
	type ProviderCallMethod,
	type ProviderCalls,
	type ProviderCallSettings,
} from "@/core/circuit-breaker/provider-call-policy";
import { integerDecimal } from "@/core/db/adapters/internal/adapter-shared";
import {
	type ProviderWatchCursorKey,
	providerWatchCursorRecord,
	type ProviderWatchCursorRecord,
} from "@/core/db/adapters/internal/provider-watch-cursors";
import { assertInvariants, type Snapshot } from "@/core/invariants";
import type {
	CollectPort,
	InboundRequest,
	NetworkCheck,
	PaymentProviderAdapter,
	ProviderAsset,
	ProviderNetwork,
	ScanInput,
	StoredFacts,
	StreamPosition,
} from "@/core/payments/contract";
import { readWindowStream } from "@/core/payments/observe/window-stream";

export type ProviderFault =
	| "none"
	| "unreachable"
	| "lost_response"
	| "hang"
	| "server_error"
	| "unknown_code"
	| "unreadable";

export const PROVIDER_FAULTS: readonly ProviderFault[] = [
	"none",
	"unreachable",
	"lost_response",
	"hang",
	"server_error",
	"unknown_code",
	"unreadable",
];

export type EffectKind = "collect" | "refund" | "payout";

export interface ConformanceProvider {
	fault(fault: ProviderFault): void;
	requests(): number;
	effects(kind: EffectKind): number;
	cacheLoads?(): number;
	clearCache?(): void | Promise<void>;
	snapshot?(): Snapshot | Promise<Snapshot>;
}

export interface ConformanceSamples {
	payer: string;
	receipt: string;
	recipient: string;
	providerReference: string;
	transaction: string;
	inbound: readonly InboundRequest[];
	unknownInbound?: InboundRequest;
	failedEvents?: readonly StoredFacts[];
	untrustedSourceIp: string;
	scan?: Omit<ScanInput, "now">;
}

export interface AdapterConformanceHarness {
	name: string;
	optionValues: readonly string[];
	samples: ConformanceSamples;
	create(): { adapter: PaymentProviderAdapter; provider: ConformanceProvider };
}

export interface ConformanceCase {
	name: string;
	run(): Promise<void>;
}

interface CallRecord {
	method: string;
	async: boolean;
	signal: AbortSignal | null;
	output: unknown;
	thrown: unknown;
	unexpectedThrow: string | null;
	abortedWhenSettled: boolean;
	settled: boolean;
}

interface Session {
	records: CallRecord[];
	calls: ProviderCalls;
}

interface CaseContext {
	harness: AdapterConformanceHarness;
	adapter: PaymentProviderAdapter;
	provider: ConformanceProvider;
	network: ProviderNetwork;
	asset: ProviderAsset;
	sessions: Session[];
	outcomes: unknown[];
	references: Record<EffectKind, Set<string>>;
	providerRequests: ProviderRequestCount[];
}

export interface ProviderRequestCount {
	method: ProviderCallMethod;
	fault: ProviderFault;
	requests: number;
}

const RETRIES = 2;
const NOW = new Date("2026-11-20T09:00:00.000Z");
const SETTLE_WAIT_MS = 2_000;

const CALL_METHODS: readonly ProviderCallMethod[] = [
	"inbound.verify",
	"inbound.handle",
	"check",
	"collect.send",
	"refund.start",
	"payout.start",
	"balance.request",
	"collect.query",
	"collect.lookup",
	"refund.query",
	"payout.query",
	"observe.head",
	"observe.scan",
];

const CONFORMANCE_SETTINGS: Partial<
	Omit<ProviderCallSettings, "breaker" | "timeoutMs">
> & {
	timeoutMs: Partial<Record<ProviderCallMethod, number>>;
	breaker: Partial<ProviderCallSettings["breaker"]>;
} = {
	retries: RETRIES,
	retryBaseDelayMs: 1,
	retryMaxDelayMs: 5,
	timeoutMs: Object.fromEntries(CALL_METHODS.map((method) => [method, 100])),
	breaker: { volumeThreshold: 1_000 },
};

const sleep = (ms: number): Promise<void> => {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
};

const waitFor = async (ready: () => boolean, ms: number): Promise<boolean> => {
	const deadline = Date.now() + ms;
	while (!ready()) {
		if (Date.now() > deadline) return false;
		await sleep(1);
	}
	return true;
};

const recordThrow = (record: CallRecord, error: Error | string): void => {
	record.thrown = error;
	record.unexpectedThrow =
		error instanceof ProviderUnavailableError
			? null
			: error instanceof Error
				? error.constructor.name
				: "a value that is not an Error";
};

const recordAdapter = (
	adapter: PaymentProviderAdapter,
	records: CallRecord[],
): PaymentProviderAdapter => {
	const sync = <T>(method: string, run: () => T): T => {
		const record: CallRecord = {
			method,
			async: false,
			signal: null,
			output: undefined,
			thrown: undefined,
			unexpectedThrow: null,
			abortedWhenSettled: false,
			settled: true,
		};
		records.push(record);
		try {
			const value = run();
			record.output = value;
			return value;
		} catch (error) {
			recordThrow(record, error instanceof Error ? error : String(error));
			throw error;
		}
	};
	const track = <T>(
		method: string,
		signal: AbortSignal | undefined,
		run: () => Promise<T>,
	): Promise<T> => {
		const record: CallRecord = {
			method,
			async: true,
			signal: signal instanceof AbortSignal ? signal : null,
			output: undefined,
			thrown: undefined,
			unexpectedThrow: null,
			abortedWhenSettled: false,
			settled: false,
		};
		records.push(record);
		let promise: Promise<T>;
		try {
			promise = run();
		} catch (error) {
			recordThrow(record, error instanceof Error ? error : String(error));
			record.settled = true;
			throw error;
		}
		const settle = () => {
			record.settled = true;
			record.abortedWhenSettled = record.signal?.aborted ?? false;
		};
		promise.then(
			(value) => {
				record.output = value;
				settle();
			},
			(error) => {
				recordThrow(record, error instanceof Error ? error : String(error));
				settle();
			},
		);
		return promise;
	};

	const recorded: PaymentProviderAdapter = {
		id: adapter.id,
		errors: adapter.errors,
		describe: () => sync("describe", () => adapter.describe()),
		check: (input, signal) =>
			track("check", signal, () => adapter.check(input, signal)),
	};
	if (adapter.readsRetried !== undefined) {
		recorded.readsRetried = adapter.readsRetried;
	}
	const { collect, inbound, observe, refund, payout, balance } = adapter;
	if (collect !== undefined) {
		const { send, query } = collect;
		const port: CollectPort = {
			normalizePayer: (network, value) =>
				sync("collect.normalizePayer", () =>
					collect.normalizePayer(network, value),
				),
			prepare: (input) => sync("collect.prepare", () => collect.prepare(input)),
			lookup: (input, signal) =>
				track("collect.lookup", signal, () => collect.lookup(input, signal)),
		};
		if (send !== undefined) {
			port.send = (input, signal) =>
				track("collect.send", signal, () => send(input, signal));
		}
		if (query !== undefined) {
			port.query = (input, signal) =>
				track("collect.query", signal, () => query(input, signal));
		}
		recorded.collect = port;
	}
	if (inbound !== undefined) {
		recorded.inbound = {
			verify: (request, signal) =>
				track("inbound.verify", signal, () => inbound.verify(request, signal)),
			routes: Object.fromEntries(
				Object.entries(inbound.routes).map(([name, route]) => [
					name,
					{
						...route,
						handle: (request: InboundRequest, signal: AbortSignal) =>
							track("inbound.handle", signal, () =>
								route.handle(request, signal),
							),
					},
				]),
			),
		};
	}
	if (observe !== undefined) {
		recorded.observe = {
			streams: () => sync("observe.streams", () => observe.streams()),
			head: (stream, now, signal) =>
				track("observe.head", signal, () => observe.head(stream, now, signal)),
			scan: (input, signal) =>
				track("observe.scan", signal, () => observe.scan(input, signal)),
		};
	}
	if (refund !== undefined) {
		recorded.refund = {
			start: (input, signal) =>
				track("refund.start", signal, () => refund.start(input, signal)),
			query: (input, signal) =>
				track("refund.query", signal, () => refund.query(input, signal)),
		};
	}
	if (payout !== undefined) {
		recorded.payout = {
			start: (input, signal) =>
				track("payout.start", signal, () => payout.start(input, signal)),
			query: (input, signal) =>
				track("payout.query", signal, () => payout.query(input, signal)),
		};
	}
	if (balance !== undefined) {
		recorded.balance = {
			accounts: (network) =>
				sync("balance.accounts", () => balance.accounts(network)),
			request: (input, signal) =>
				track("balance.request", signal, () => balance.request(input, signal)),
		};
	}
	return recorded;
};

const openSession = (context: CaseContext): Session => {
	const records: CallRecord[] = [];
	const calls = createProviderCalls(recordAdapter(context.adapter, records), {
		settings: CONFORMANCE_SETTINGS,
	});
	const session = { records, calls };
	context.sessions.push(session);
	return session;
};

const countOf = (session: Session, method: string) =>
	session.records.filter((record) => record.method === method).length;

const breakerStats = (session: Session, network: string) =>
	session.calls.breaker(network).stats;

const startContext = (harness: AdapterConformanceHarness): CaseContext => {
	const { adapter, provider } = harness.create();
	const network = adapter.describe().networks[0];
	const asset = network?.assets[0];
	if (network === undefined || asset === undefined) {
		throw new Error(`${harness.name} declares no network with an asset.`);
	}
	return {
		harness,
		adapter,
		provider,
		network,
		asset,
		sessions: [],
		outcomes: [],
		references: { collect: new Set(), refund: new Set(), payout: new Set() },
		providerRequests: [],
	};
};

const payerFor = (context: CaseContext): string =>
	context.adapter.collect?.normalizePayer(
		context.network.id,
		context.harness.samples.payer,
	) ?? context.harness.samples.payer;

interface CallOutcome {
	ok?: boolean;
	kind?: string;
	failure?: { kind: string } | null;
}

interface OnceOperation {
	method: "collect.send" | "refund.start" | "payout.start" | "balance.request";
	effect: EffectKind | null;
	run(
		calls: ProviderCalls,
		reference: string,
		signal?: AbortSignal,
	): Promise<CallOutcome & { kind: string }>;
}

interface ReadOperation {
	method:
		| "collect.query"
		| "collect.lookup"
		| "refund.query"
		| "payout.query"
		| "observe.head"
		| "observe.scan";
	network: string;
	run(
		calls: ProviderCalls,
	): Promise<CallOutcome & { ok: boolean; attempts: number }>;
}

const onceOperations = (context: CaseContext): OnceOperation[] => {
	const { adapter, network, asset, harness } = context;
	const base = { network: network.id, assetId: asset.id, amount: asset.min };
	const operations: OnceOperation[] = [];
	if (adapter.collect?.send !== undefined) {
		const payer = payerFor(context);
		operations.push({
			method: "collect.send",
			effect: "collect",
			run: (calls, reference, signal) =>
				calls.send(
					{
						...base,
						paymentIntentId: `pi_${reference}`,
						reference,
						idempotencyKey: reference,
						payer,
						now: NOW,
					},
					signal,
				),
		});
	}
	if (adapter.refund !== undefined) {
		operations.push({
			method: "refund.start",
			effect: "refund",
			run: (calls, reference, signal) =>
				calls.refundStart(
					{
						...base,
						reference,
						idempotencyKey: reference,
						receipt: harness.samples.receipt,
						payer: null,
					},
					signal,
				),
		});
	}
	if (adapter.payout !== undefined) {
		operations.push({
			method: "payout.start",
			effect: "payout",
			run: (calls, reference, signal) =>
				calls.payoutStart(
					{
						...base,
						reference,
						idempotencyKey: reference,
						recipient: harness.samples.recipient,
					},
					signal,
				),
		});
	}
	const balance = adapter.balance;
	if (balance !== undefined) {
		const purpose = balance.accounts(network.id)[0]?.purpose ?? "collect";
		operations.push({
			method: "balance.request",
			effect: null,
			run: (calls, reference, signal) =>
				calls.balanceRequest(
					{ reference, network: network.id, purpose },
					signal,
				),
		});
	}
	return operations.map((operation) => ({
		...operation,
		run: (calls, reference, signal) => {
			if (operation.effect !== null) {
				context.references[operation.effect].add(reference);
			}
			return operation.run(calls, reference, signal);
		},
	}));
};

const readOperations = (context: CaseContext): ReadOperation[] => {
	const { adapter, network, harness } = context;
	const { providerReference, transaction } = harness.samples;
	const operations: ReadOperation[] = [];
	const reference = "conformance-read";
	if (adapter.collect?.query !== undefined) {
		operations.push({
			method: "collect.query",
			network: network.id,
			run: (calls) =>
				calls.query({
					reference,
					network: network.id,
					providerReference,
					events: [],
					now: NOW,
				}),
		});
	}
	if (adapter.collect !== undefined) {
		operations.push({
			method: "collect.lookup",
			network: network.id,
			run: (calls) =>
				calls.lookup({
					network: network.id,
					transaction,
					purpose: "settle",
					prior: null,
					events: [],
					now: NOW,
				}),
		});
	}
	if (adapter.refund !== undefined) {
		operations.push({
			method: "refund.query",
			network: network.id,
			run: (calls) =>
				calls.refundQuery({
					reference,
					network: network.id,
					providerRefundReference: providerReference,
					events: [],
				}),
		});
	}
	if (adapter.payout !== undefined) {
		operations.push({
			method: "payout.query",
			network: network.id,
			run: (calls) =>
				calls.payoutQuery({
					reference,
					network: network.id,
					providerPayoutReference: providerReference,
					events: [],
				}),
		});
	}
	const stream = adapter.observe?.streams()[0];
	if (stream !== undefined) {
		const scan = harness.samples.scan;
		if (scan === undefined) {
			throw new Error(
				`${harness.name} has an observe port and no scan sample.`,
			);
		}
		operations.push(
			{
				method: "observe.head",
				network: stream.network,
				run: (calls) => calls.head(stream.id, NOW),
			},
			{
				method: "observe.scan",
				network: stream.network,
				run: (calls) => calls.scan({ ...scan, now: NOW }),
			},
		);
	}
	return operations;
};

const leakedOptionValues = (
	optionValues: readonly string[],
	outputs: readonly unknown[],
): string[] => {
	const text = inspect(outputs, {
		depth: null,
		maxArrayLength: null,
		maxStringLength: null,
		breakLength: Number.POSITIVE_INFINITY,
	});
	return optionValues.filter((value) => text.includes(value));
};

const recordsOf = (context: CaseContext) =>
	context.sessions.flatMap((session) => session.records);

const outputsOf = (context: CaseContext): unknown[] => [
	...recordsOf(context).flatMap((record) => [record.output, record.thrown]),
	...context.outcomes,
];

const unexpectedThrows = (records: readonly CallRecord[]): string[] =>
	records.flatMap((record) =>
		record.unexpectedThrow === null || record.abortedWhenSettled
			? []
			: [`${record.method}: ${record.unexpectedThrow}`],
	);

const finish = async (context: CaseContext): Promise<void> => {
	context.provider.fault("none");
	const records = recordsOf(context);
	const settledInTime = await waitFor(
		() => records.every((record) => record.settled),
		SETTLE_WAIT_MS,
	);
	for (const session of context.sessions) session.calls.shutdown();
	expect(
		settledInTime
			? []
			: records.filter((record) => !record.settled).map((r) => r.method),
	).toEqual([]);
	expect(
		records
			.filter((record) => record.async && record.signal === null)
			.map((record) => record.method),
	).toEqual([]);
	expect(unexpectedThrows(records)).toEqual([]);
	expect(
		leakedOptionValues(context.harness.optionValues, outputsOf(context)),
	).toEqual([]);
	let totalEffects = 0;
	for (const kind of ["collect", "refund", "payout"] as const) {
		const count = context.provider.effects(kind);
		totalEffects += count;
		expect(
			count,
			`${kind} effects for ${context.references[kind].size} references`,
		).toBeLessThanOrEqual(context.references[kind].size);
	}
	const snapshot: Snapshot = (await context.provider.snapshot?.()) ?? {};
	if (totalEffects > 0 && context.provider.snapshot !== undefined) {
		const recordedRows =
			(snapshot.ledgerLegs?.length ?? 0) +
			(snapshot.paymentIntents?.length ?? 0) +
			(snapshot.refunds?.length ?? 0) +
			(snapshot.payouts?.length ?? 0);
		expect(recordedRows).toBeGreaterThan(0);
	}
	assertInvariants(snapshot);
};

const withContext =
	(
		harness: AdapterConformanceHarness,
		body: (context: CaseContext) => Promise<void>,
	) =>
	async (): Promise<void> => {
		const context = startContext(harness);
		await context.provider.clearCache?.();
		try {
			await body(context);
			await finish(context);
		} finally {
			context.provider.fault("none");
			for (const session of context.sessions) session.calls.shutdown();
		}
	};

const directCallsCase = (context: CaseContext) => async () => {
	const { network, asset, provider } = context;
	const session = openSession(context);
	const requestsBefore = provider.requests();
	session.calls.describe();
	session.calls.normalizePayer(network.id, context.harness.samples.payer);
	const prepareInput = {
		reference: "conformance-prepare",
		network: network.id,
		assetId: asset.id,
		payer: payerFor(context),
		expectedAmount: asset.min,
		offset: 0n,
		entropy: new Uint8Array(32),
	};
	const first = session.calls.prepare(prepareInput);
	const second = session.calls.prepare(prepareInput);
	context.outcomes.push(first, second);

	expect(first instanceof Promise).toBe(false);
	expect(second).toEqual(first);
	expect(
		["describe", "collect.normalizePayer", "collect.prepare"].map((method) =>
			countOf(session, method),
		),
	).toEqual([1, 1, 2]);
	expect(provider.requests()).toBe(requestsBefore);
	expect(breakerStats(session, network.id).fires).toBe(0);
};

const timeoutOnlyCase = (context: CaseContext) => async () => {
	const { adapter, network, provider, harness } = context;
	const session = openSession(context);
	if (adapter.inbound !== undefined) {
		const untrusted = harness.samples.inbound.map((request) => ({
			...request,
			sourceIp: harness.samples.untrustedSourceIp,
		}));
		for (const request of [...untrusted, ...untrusted]) {
			const verdict = await session.calls.verify(request);
			context.outcomes.push(verdict);
			expect(verdict).toEqual({ ok: true, value: "untrusted" });
		}
		for (const request of harness.samples.inbound) {
			context.outcomes.push(
				await session.calls.handle({
					...request,
					body: new TextEncoder().encode("{"),
				}),
				await session.calls.handle(request),
			);
		}
		expect(countOf(session, "inbound.verify")).toBe(untrusted.length * 2);
		expect(countOf(session, "inbound.handle")).toBe(
			harness.samples.inbound.length * 2,
		);
	}
	for (const fault of ["unreachable", "hang"] as const) {
		provider.fault(fault);
		const before = countOf(session, "check");
		const check = await session.calls.check({ network: network.id });
		context.outcomes.push(check);
		expect(check.ok && check.value.outcome).toBe("inconclusive");
		expect(countOf(session, "check") - before).toBe(1);
	}
	const breaker = session.calls.breaker(network.id);
	expect(breaker.stats.fires).toBe(0);
	expect(breaker.closed).toBe(true);
};

const exactlyOnceCase = (context: CaseContext) => async () => {
	const { network, provider } = context;
	for (const operation of onceOperations(context)) {
		for (const fault of PROVIDER_FAULTS) {
			const session = openSession(context);
			const effects = () =>
				operation.effect === null ? 0 : provider.effects(operation.effect);
			const effectsBefore = effects();
			const requestsBefore = provider.requests();
			provider.fault(fault);
			const outcome = await operation.run(
				session.calls,
				`conformance-${operation.method}-${fault}`,
			);
			provider.fault("none");
			context.outcomes.push(outcome);
			await sleep(5);

			const label = `${operation.method} under ${fault}`;
			expect(
				[
					countOf(session, operation.method),
					breakerStats(session, network.id).fires,
				],
				label,
			).toEqual([1, 1]);
			expect(effects() - effectsBefore, label).toBeLessThanOrEqual(1);
			expect(provider.requests() - requestsBefore, label).toBeLessThanOrEqual(
				1,
			);
			expect(outcome.kind, label).toBe(
				fault === "none" ? "started" : "outcome_unknown",
			);
		}
	}
};

const retryCase = (context: CaseContext) => async () => {
	const { adapter, provider } = context;
	const retries = adapter.readsRetried === true ? 0 : RETRIES;
	for (const operation of readOperations(context)) {
		const healthy = openSession(context);
		const healthyRequestsBefore = provider.requests();
		const answered = await operation.run(healthy.calls);
		context.outcomes.push(answered);
		expect(answered.ok, `${operation.method} with the provider up`).toBe(true);
		expect(countOf(healthy, operation.method)).toBe(1);
		expect(breakerStats(healthy, operation.network).fires).toBe(1);
		context.providerRequests.push({
			method: operation.method,
			fault: "none",
			requests: provider.requests() - healthyRequestsBefore,
		});

		const down = openSession(context);
		const downRequestsBefore = provider.requests();
		provider.fault("unreachable");
		const failed = await operation.run(down.calls);
		provider.fault("none");
		context.outcomes.push(failed);
		context.providerRequests.push({
			method: operation.method,
			fault: "unreachable",
			requests: provider.requests() - downRequestsBefore,
		});
		const expected = failed.ok ? 1 : retries + 1;
		const stats = breakerStats(down, operation.network);
		expect(
			[
				failed.attempts,
				countOf(down, operation.method),
				stats.fires,
				failed.ok ? 0 : stats.failures,
			],
			`${operation.method} with the provider down`,
		).toEqual([expected, expected, expected, failed.ok ? 0 : expected]);
		const [downCount] = context.providerRequests.slice(-1);
		expect(
			downCount?.requests,
			`${operation.method} provider requests for one core call with the provider down`,
		).toBeGreaterThanOrEqual(failed.ok ? 0 : expected);
	}
};

const abortDuringSendCase = (context: CaseContext) => async () => {
	const { provider } = context;
	const send = onceOperations(context).find(
		(operation) => operation.method === "collect.send",
	);
	if (send === undefined) throw new Error("The adapter has no send.");
	const session = openSession(context);
	provider.fault("hang");
	const requestsBefore = provider.requests();
	const controller = new AbortController();
	const pending = send.run(
		session.calls,
		"conformance-abort-send",
		controller.signal,
	);
	expect(await waitFor(() => provider.requests() > requestsBefore, 1_000)).toBe(
		true,
	);
	controller.abort();
	const outcome = await pending;
	context.outcomes.push(outcome);
	await sleep(20);

	expect(outcome).toEqual({
		kind: "outcome_unknown",
		failure: { kind: "aborted" },
	});
	expect(countOf(session, "collect.send")).toBe(1);
	expect(provider.requests() - requestsBefore).toBe(1);
};

const oneEffectPerReferenceCase =
	(method: "refund.start" | "payout.start", kind: EffectKind) =>
	(context: CaseContext) =>
	async () => {
		const { provider } = context;
		const operation = onceOperations(context).find(
			(candidate) => candidate.method === method,
		);
		if (operation === undefined)
			throw new Error(`The adapter has no ${method}.`);
		const reference = `conformance-${kind}-once`;
		const first = openSession(context);
		provider.fault("lost_response");
		const lost = await operation.run(first.calls, reference);
		provider.fault("none");
		context.outcomes.push(lost);
		expect(lost.kind).toBe("outcome_unknown");

		for (let redrive = 0; redrive < 2; redrive += 1) {
			const session = openSession(context);
			context.outcomes.push(await operation.run(session.calls, reference));
			expect(countOf(session, method)).toBe(1);
		}
		expect(provider.effects(kind)).toBe(1);
	};

const unrecognisedRefundCodeCase = (context: CaseContext) => async () => {
	const { provider } = context;
	const operation = onceOperations(context).find(
		(candidate) => candidate.method === "refund.start",
	);
	if (operation === undefined) {
		throw new Error("The adapter has no refund.start.");
	}
	const session = openSession(context);
	provider.fault("unknown_code");
	const outcome = await operation.run(
		session.calls,
		"conformance-refund-unrecognised-code",
	);
	provider.fault("none");
	context.outcomes.push(outcome);

	expect(countOf(session, "refund.start")).toBe(1);
	expect(outcome.kind).toBe("outcome_unknown");
};

const sweep = async (context: CaseContext): Promise<string[]> => {
	const { provider, network, adapter, harness } = context;
	const defects: string[] = [];
	for (const fault of PROVIDER_FAULTS) {
		const operations: {
			method: string;
			run: () => Promise<CallOutcome>;
		}[] = [];
		const session = openSession(context);
		for (const operation of onceOperations(context)) {
			operations.push({
				method: operation.method,
				run: () =>
					operation.run(
						openSession(context).calls,
						`conformance-sweep-${operation.method}-${fault}`,
					),
			});
		}
		for (const operation of readOperations(context)) {
			operations.push({
				method: operation.method,
				run: () => operation.run(openSession(context).calls),
			});
		}
		operations.push({
			method: "check",
			run: () => session.calls.check({ network: network.id }),
		});
		if (adapter.inbound !== undefined) {
			for (const request of harness.samples.inbound) {
				operations.push(
					{
						method: "inbound.verify",
						run: () => session.calls.verify(request),
					},
					{
						method: "inbound.handle",
						run: () => session.calls.handle(request),
					},
				);
			}
		}
		for (const operation of operations) {
			provider.fault(fault);
			const outcome = await operation.run();
			provider.fault("none");
			context.outcomes.push(outcome);
			if (outcome.failure?.kind === "defect") {
				defects.push(`${operation.method} under ${fault}`);
			}
		}
	}
	const session = openSession(context);
	context.outcomes.push(
		session.calls.describe(),
		session.calls.prepare({
			reference: "conformance-sweep-prepare",
			network: network.id,
			assetId: context.asset.id,
			payer: payerFor(context),
			expectedAmount: context.asset.min,
			offset: 0n,
			entropy: new Uint8Array(32),
		}),
	);
	return defects;
};

const errorModelCase = (context: CaseContext) => async () => {
	const defects = await sweep(context);
	expect(unexpectedThrows(recordsOf(context))).toEqual([]);
	expect(defects).toEqual([]);
};

const noLeakedOptionsCase = (context: CaseContext) => async () => {
	await sweep(context);
	expect(context.harness.optionValues.length).toBeGreaterThan(0);
	expect(
		leakedOptionValues(context.harness.optionValues, outputsOf(context)),
	).toEqual([]);
};

const descriptionAndTimingCase = (context: CaseContext) => async () => {
	const session = openSession(context);
	const description = session.calls.describe();
	context.outcomes.push(description);
	expect(description.networks.length).toBeGreaterThan(0);
	for (const network of description.networks) {
		expect(network.assets.length).toBeGreaterThan(0);
		for (const asset of network.assets) {
			expect(isCurrency(asset.unit), `${asset.id} unit ${asset.unit}`).toBe(
				true,
			);
			expect(Number.isInteger(asset.decimals)).toBe(true);
			expect(asset.decimals).toBeGreaterThanOrEqual(0);
			expect(asset.decimals).toBeLessThanOrEqual(8);
			expect(asset.step).toBeGreaterThanOrEqual(1n);
			expect(asset.min).toBeGreaterThanOrEqual(1n);
			if (asset.max !== null) {
				expect(asset.max).toBeGreaterThanOrEqual(asset.min);
			}
		}
	}
	const { timing } = description;
	expect(timing.checkEveryMs).toBeGreaterThan(0);
	expect(timing.checksAfterMs.length).toBeGreaterThan(0);
	expect(timing.checksAfterMs.every((ms) => ms > 0)).toBe(true);
	if (description.networks.some((network) => network.flow === "PUSH_PROMPT")) {
		expect(timing.promptExpiresAfterMs).not.toBeNull();
		expect(timing.promptWatchAfterMs).not.toBeNull();
		expect(timing.promptExpiresAfterMs ?? 0).toBeGreaterThan(0);
		expect(timing.promptWatchAfterMs ?? 0).toBeGreaterThanOrEqual(
			timing.promptExpiresAfterMs ?? 0,
		);
	}
};

const normalizePayerCase = (context: CaseContext) => async () => {
	const { network, harness } = context;
	const session = openSession(context);
	const canonical = session.calls.normalizePayer(
		network.id,
		harness.samples.payer,
	);
	expect(canonical).not.toBeNull();
	if (canonical === null) return;
	expect(session.calls.normalizePayer(network.id, canonical)).toBe(canonical);
	for (const invalid of ["", "   ", "not-a-valid-payer"]) {
		expect(session.calls.normalizePayer(network.id, invalid)).toBeNull();
	}
};

const prepareBoundsCase = (context: CaseContext) => async () => {
	const { network, asset, provider } = context;
	const session = openSession(context);
	const requestsBefore = provider.requests();
	const base = {
		reference: "conformance-prepare-bounds",
		network: network.id,
		assetId: asset.id,
		payer: payerFor(context),
		offset: 0n,
		entropy: new Uint8Array(32),
	};

	const belowMinAmount = asset.min > asset.step ? asset.min - asset.step : 0n;
	const belowMin = session.calls.prepare({
		...base,
		expectedAmount: belowMinAmount,
	});
	context.outcomes.push(belowMin);
	expect(belowMin.kind).toBe("refused");

	if (asset.step > 1n) {
		const offStep = session.calls.prepare({
			...base,
			expectedAmount: asset.min + 1n,
		});
		context.outcomes.push(offStep);
		expect(offStep.kind).toBe("refused");
	}

	if (asset.max !== null) {
		const aboveMax = session.calls.prepare({
			...base,
			expectedAmount: asset.max + asset.step,
		});
		context.outcomes.push(aboveMax);
		expect(aboveMax.kind).toBe("refused");
	}

	const wrongAsset = session.calls.prepare({
		...base,
		assetId: "__UNSUPPORTED_ASSET__",
		expectedAmount: asset.min,
	});
	const wrongNetwork = session.calls.prepare({
		...base,
		network: "__unsupported_network__",
		expectedAmount: asset.min,
	});
	const valid = session.calls.prepare({
		...base,
		expectedAmount: asset.min,
	});
	context.outcomes.push(wrongAsset, wrongNetwork, valid);

	expect(wrongAsset.kind).toBe("refused");
	expect(wrongNetwork.kind).toBe("refused");
	expect(valid.kind).toBe("prepared");
	if (valid.kind === "prepared") {
		expect(valid.amount).toBe(asset.min);
	}
	expect(provider.requests()).toBe(requestsBefore);
};

const inboundIdempotencyCase = (context: CaseContext) => async () => {
	const { harness } = context;
	const session = openSession(context);
	for (const request of harness.samples.inbound) {
		const verdict = await session.calls.verify(request);
		context.outcomes.push(verdict);
		expect(verdict).toEqual({ ok: true, value: "trusted" });

		const first = await session.calls.handle(request);
		const second = await session.calls.handle(request);
		context.outcomes.push(first, second);
		expect(first.ok).toBe(true);
		expect(second).toEqual(first);
		if (first.ok && first.value.kind === "accepted") {
			for (const fact of first.value.facts) {
				if (fact.kind !== "transfer") continue;
				expect(fact.transaction.length).toBeGreaterThan(0);
				expect(fact.receipt.length).toBeGreaterThan(0);
				expect(fact.network.length).toBeGreaterThan(0);
				expect(fact.assetId.length).toBeGreaterThan(0);
				expect(fact.to.length).toBeGreaterThan(0);
				expect(fact.amount).toBeGreaterThan(0n);
				expect(fact.occurredAt instanceof Date).toBe(true);
				expect(["seen", "final"]).toContain(fact.trust);
			}
		}

		const broken = await session.calls.handle({
			...request,
			body: new TextEncoder().encode("{"),
		});
		context.outcomes.push(broken);
		expect(broken.ok).toBe(true);
		if (broken.ok) {
			expect(broken.value.kind).toBe("unreadable");
			if (broken.value.kind === "unreadable") {
				expect(broken.value.bodyBytes).toBe(1);
				expect(broken.value.bodySha256).toMatch(/^[0-9a-f]{64}$/);
			}
		}
	}
};

const collectStoredEvents = async (
	context: CaseContext,
	session: Session,
): Promise<StoredFacts[]> => {
	if (context.adapter.inbound === undefined) return [];
	const events: StoredFacts[] = [];
	for (const request of context.harness.samples.inbound) {
		const handled = await session.calls.handle(request);
		context.outcomes.push(handled);
		if (!handled.ok || handled.value.kind !== "accepted") continue;
		for (const fact of handled.value.facts) {
			if (fact.kind === "attempt_hint") {
				events.push({
					route: request.route,
					receivedAt: NOW,
					facts: fact.facts,
				});
			}
		}
	}
	return events;
};

const queryAndLookupProgressionCase = (context: CaseContext) => async () => {
	const { adapter, network, harness, provider } = context;
	const session = openSession(context);
	const reference = "conformance-query-lifecycle";

	if (adapter.collect?.query !== undefined) {
		const notFound = await session.calls.query({
			reference,
			network: network.id,
			providerReference: null,
			events: [],
			now: NOW,
		});
		context.outcomes.push(notFound);
		expect(notFound.ok).toBe(true);
		if (notFound.ok) expect(notFound.value.status).toBe("not_found");

		const pending = await session.calls.query({
			reference,
			network: network.id,
			providerReference: harness.samples.providerReference,
			events: [],
			now: NOW,
		});
		context.outcomes.push(pending);
		expect(pending.ok).toBe(true);
		if (pending.ok) expect(pending.value.status).toBe("pending");
	}

	const lookupInitial = await session.calls.lookup({
		network: network.id,
		transaction: harness.samples.transaction,
		purpose: "settle",
		prior: null,
		events: [],
		now: NOW,
	});
	context.outcomes.push(lookupInitial);
	expect(lookupInitial.ok).toBe(true);
	if (lookupInitial.ok) {
		expect(["pending", "not_found"]).toContain(lookupInitial.value.status);
		if (lookupInitial.value.status === "pending") {
			for (const transfer of lookupInitial.value.transfers) {
				expect(transfer.trust).toBe("seen");
				expect(transfer.transaction.length).toBeGreaterThan(0);
			}
		}
	}

	const storedEvents = await collectStoredEvents(context, session);
	if (storedEvents.length > 0) {
		const requestsBeforeStored = provider.requests();
		if (adapter.collect?.query !== undefined) {
			const confirmed = await session.calls.query({
				reference,
				network: network.id,
				providerReference: harness.samples.providerReference,
				events: storedEvents,
				now: NOW,
			});
			context.outcomes.push(confirmed);
			expect(confirmed.ok).toBe(true);
			if (confirmed.ok) {
				expect(confirmed.value.status).toBe("succeeded");
				if (confirmed.value.status === "succeeded") {
					expect(confirmed.value.receipt.length).toBeGreaterThan(0);
					expect(confirmed.value.amount).toBeGreaterThan(0n);
				}
			}
		}

		const lookupConfirmed = await session.calls.lookup({
			network: network.id,
			transaction: harness.samples.transaction,
			purpose: "settle",
			prior: null,
			events: storedEvents,
			now: NOW,
		});
		context.outcomes.push(lookupConfirmed);
		expect(lookupConfirmed.ok).toBe(true);
		if (lookupConfirmed.ok) {
			expect(lookupConfirmed.value.status).toBe("final");
			if (lookupConfirmed.value.status === "final") {
				expect(lookupConfirmed.value.transfers.length).toBeGreaterThan(0);
				for (const transfer of lookupConfirmed.value.transfers) {
					expect(transfer.transaction).toBe(harness.samples.transaction);
					expect(transfer.trust).toBe("final");
				}
			}
		}
		expect(provider.requests()).toBe(requestsBeforeStored);
	}

	const failedEvents = harness.samples.failedEvents ?? [];
	if (failedEvents.length > 0) {
		const requestsBeforeFailed = provider.requests();
		if (adapter.collect?.query !== undefined) {
			const failedQuery = await session.calls.query({
				reference,
				network: network.id,
				providerReference: harness.samples.providerReference,
				events: failedEvents,
				now: NOW,
			});
			context.outcomes.push(failedQuery);
			expect(failedQuery.ok).toBe(true);
			if (failedQuery.ok) expect(failedQuery.value.status).toBe("failed");
		}
		const failedLookup = await session.calls.lookup({
			network: network.id,
			transaction: harness.samples.transaction,
			purpose: "settle",
			prior: null,
			events: failedEvents,
			now: NOW,
		});
		context.outcomes.push(failedLookup);
		expect(failedLookup.ok).toBe(true);
		if (failedLookup.ok) expect(failedLookup.value.status).toBe("failed");
		expect(provider.requests()).toBe(requestsBeforeFailed);
	}
};

const createMemoryCursorStore = (initial: ProviderWatchCursorRecord | null) => {
	let stored = initial;
	const advances: StreamPosition[] = [];
	const failures: StreamPosition[] = [];
	const makeRecord = (
		key: ProviderWatchCursorKey,
		position: StreamPosition,
		status: ProviderWatchCursorStatus,
	): ProviderWatchCursorRecord =>
		providerWatchCursorRecord({
			id: "cur_conformance",
			provider: key.provider,
			network: key.network,
			account: key.account,
			stream: key.stream,
			status,
			position_order: position.order.toString(),
			position_token: position.token,
			created_at: NOW,
			updated_at: NOW,
		});
	return {
		advances,
		failures,
		current: () => stored,
		cursors: {
			findProviderWatchCursor: async () => stored,
			advanceProviderWatchCursor: async (
				key: ProviderWatchCursorKey,
				position: StreamPosition,
			) => {
				advances.push(position);
				stored = makeRecord(key, position, ProviderWatchCursorStatus.ACTIVE);
				return stored;
			},
			failProviderWatchCursor: async (
				key: ProviderWatchCursorKey,
				position: StreamPosition,
			) => {
				failures.push(position);
				stored = makeRecord(key, position, ProviderWatchCursorStatus.FAILING);
				return stored;
			},
		},
	};
};

const observeScanCase = (context: CaseContext) => async () => {
	const { adapter, harness, provider } = context;
	const stream = adapter.observe?.streams()[0];
	const sample = harness.samples.scan;
	if (stream === undefined || sample === undefined) {
		throw new Error(`${harness.name} has an observe port and no scan sample.`);
	}
	const session = openSession(context);
	const head = await session.calls.head(stream.id, NOW);
	context.outcomes.push(head);
	expect(head.ok).toBe(true);
	if (!head.ok) return;
	expect(head.value.headTime instanceof Date).toBe(true);

	const scanned = await session.calls.scan({ ...sample, now: NOW });
	context.outcomes.push(scanned);
	expect(scanned.ok).toBe(true);
	if (scanned.ok) {
		expect(scanned.value.next.order).toBeGreaterThanOrEqual(sample.after.order);
		expect(scanned.value.next.order).toBeLessThanOrEqual(sample.upTo.order);
	}

	const requestsBeforeEqual = provider.requests();
	const equalWindow = await session.calls.scan({
		...sample,
		after: sample.upTo,
		upTo: sample.upTo,
		now: NOW,
	});
	context.outcomes.push(equalWindow);
	expect(equalWindow.ok).toBe(true);
	if (equalWindow.ok) {
		expect(equalWindow.value.next.order).toBe(sample.upTo.order);
		if (context.network.flow === "PAYER_TRANSFER") {
			for (const fact of equalWindow.value.facts) {
				expect(fact.kind).toBe("transfer");
				if (fact.kind === "transfer") {
					expect(fact.trust).toBe("seen");
				}
			}
		} else {
			expect(equalWindow.value.facts).toEqual([]);
			expect(provider.requests()).toBe(requestsBeforeEqual);
		}
	}

	const requestsBeforeInverted = provider.requests();
	const invertedWindow = await session.calls.scan({
		...sample,
		after: sample.upTo,
		upTo: sample.after,
		now: NOW,
	});
	context.outcomes.push(invertedWindow);
	expect(invertedWindow.ok).toBe(true);
	if (invertedWindow.ok) {
		expect(invertedWindow.value.facts).toEqual([]);
		expect(invertedWindow.value.next.order).toBe(sample.upTo.order);
	}
	expect(provider.requests()).toBe(requestsBeforeInverted);

	const account = context.network.accounts[0] ?? "conformance-account";
	const aheadCursor: ProviderWatchCursorRecord = {
		id: "cur_ahead",
		provider: adapter.id,
		network: stream.network,
		account,
		stream: stream.id,
		status: ProviderWatchCursorStatus.ACTIVE,
		position: { order: head.value.position.order + 1n, token: "ahead" },
		created_at: NOW,
		updated_at: NOW,
	};
	const aheadStore = createMemoryCursorStore(aheadCursor);
	const scansBefore = countOf(session, "observe.scan");
	const skipped = await readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: NOW,
		head: (id, now) => session.calls.head(id, now),
		scan: (input) => session.calls.scan(input),
		storeFacts: async () => ({
			transactions: 0,
			recovered: 0,
			duplicates: 0,
			unmatched: 0,
			errors: 0,
		}),
		cursors: aheadStore.cursors,
	});
	expect(skipped.status).toBe("skipped");
	expect(countOf(session, "observe.scan")).toBe(scansBefore);

	const startCursor: ProviderWatchCursorRecord = {
		...aheadCursor,
		id: "cur_start",
		position: sample.after,
	};
	const advanceStore = createMemoryCursorStore(startCursor);
	const advanced = await readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: NOW,
		head: (id, now) => session.calls.head(id, now),
		scan: (input) => session.calls.scan(input),
		storeFacts: async (facts) => ({
			transactions: facts.length,
			recovered: facts.length,
			duplicates: 0,
			unmatched: 0,
			errors: 0,
		}),
		cursors: advanceStore.cursors,
	});
	expect(advanced).toMatchObject({ status: "advanced" });
	if (advanced.status === "advanced") {
		expect(advanced.next.order).toBeGreaterThanOrEqual(sample.after.order);
		expect(advanceStore.advances.length).toBeGreaterThan(0);
	}

	const backwardsStore = createMemoryCursorStore(startCursor);
	const backwards = await readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: NOW,
		head: (id, now) => session.calls.head(id, now),
		scan: async (input) => ({
			ok: true,
			attempts: 1,
			value: {
				facts: [],
				dropped: [],
				next: { order: input.after.order - 1n, token: "backwards" },
				nextTime: NOW,
			},
		}),
		storeFacts: async () => ({
			transactions: 0,
			recovered: 0,
			duplicates: 0,
			unmatched: 0,
			errors: 0,
		}),
		cursors: backwardsStore.cursors,
	});
	expect(backwards.status).toBe("failed");
	if (backwards.status === "failed") {
		expect(backwards.failure).toEqual({
			kind: "defect",
			errorClass: "BackwardsStreamPosition",
		});
	}
	expect(backwardsStore.advances).toEqual([]);
	expect(backwardsStore.current()?.position).toEqual(sample.after);

	const hugeOrder = 1n << 70n;
	const hugeTarget = hugeOrder + 5n;
	expect(
		integerDecimal(
			"provider_watch_cursors",
			"position_order",
			hugeOrder.toString(),
		),
	).toBe(hugeOrder);
	const hugeStart = providerWatchCursorRecord({
		id: "cur_huge",
		provider: adapter.id,
		network: stream.network,
		account,
		stream: stream.id,
		status: ProviderWatchCursorStatus.ACTIVE,
		position_order: hugeOrder.toString(),
		position_token: "huge-start",
		created_at: NOW,
		updated_at: NOW,
	});
	const hugeStore = createMemoryCursorStore(hugeStart);
	const hugeAdvanced = await readWindowStream({
		provider: adapter.id,
		stream,
		account,
		now: NOW,
		head: async () => ({
			ok: true,
			attempts: 1,
			value: {
				position: { order: hugeTarget, token: "huge-target" },
				headTime: NOW,
				latestTime: NOW,
			},
		}),
		scan: async (input) => ({
			ok: true,
			attempts: 1,
			value: {
				facts: [],
				dropped: [],
				next: input.upTo,
				nextTime: NOW,
			},
		}),
		storeFacts: async () => ({
			transactions: 0,
			recovered: 0,
			duplicates: 0,
			unmatched: 0,
			errors: 0,
		}),
		cursors: hugeStore.cursors,
	});
	expect(hugeAdvanced.status).toBe("advanced");
	if (hugeAdvanced.status === "advanced") {
		expect(hugeAdvanced.next.order).toBe(hugeTarget);
		expect(hugeAdvanced.cursor.position.order).toBe(hugeTarget);
		expect(hugeAdvanced.cursor.position.order - hugeOrder).toBe(5n);
	}
};

const unknownCodesCase = (context: CaseContext) => async () => {
	const { adapter, network, provider, harness } = context;
	if (adapter.collect?.query !== undefined) {
		const session = openSession(context);
		provider.fault("unknown_code");
		const outcome = await session.calls.query({
			reference: "conformance-unknown-query",
			network: network.id,
			providerReference: harness.samples.providerReference,
			events: [],
			now: NOW,
		});
		provider.fault("none");
		context.outcomes.push(outcome);
		expect(outcome.ok).toBe(true);
		if (outcome.ok) {
			expect(outcome.value.status).toBe("pending");
		}
	}
	for (const fault of ["unknown_code", "unreadable"] as const) {
		for (const operation of readOperations(context)) {
			const session = openSession(context);
			provider.fault(fault);
			const outcome = await operation.run(session.calls);
			provider.fault("none");
			context.outcomes.push(outcome);
			if (!outcome.ok) {
				expect(outcome.failure?.kind).not.toBe("defect");
			}
		}
	}
	if (adapter.inbound !== undefined && harness.samples.unknownInbound) {
		const session = openSession(context);
		const handled = await session.calls.handle(harness.samples.unknownInbound);
		context.outcomes.push(handled);
		expect(handled.ok).toBe(true);
		if (handled.ok) {
			expect(["accepted", "ignored"]).toContain(handled.value.kind);
		}
	}
};

const withoutLiveHeadTimes = (check: NetworkCheck) => ({
	...check,
	latestTime: null,
	results: check.results.map((result) => ({
		...result,
		latestBlockTime: null,
	})),
});

const cacheClearRecoveryCase = (context: CaseContext) => async () => {
	const { network, provider } = context;
	const session = openSession(context);

	const firstCheck = await session.calls.check({ network: network.id });
	context.outcomes.push(firstCheck);
	expect(firstCheck.ok).toBe(true);

	const send = onceOperations(context).find(
		(operation) => operation.method === "collect.send",
	);
	if (send !== undefined) {
		const started = await send.run(session.calls, "conformance-cache-midflow");
		context.outcomes.push(started);
		expect(started.kind).toBe("started");
	}

	const loadsBeforeClear = provider.cacheLoads?.() ?? 0;
	await provider.clearCache?.();

	const secondCheck = await session.calls.check({ network: network.id });
	context.outcomes.push(secondCheck);
	expect(secondCheck.ok).toBe(firstCheck.ok);
	if (firstCheck.ok && secondCheck.ok) {
		expect(withoutLiveHeadTimes(secondCheck.value)).toEqual(
			withoutLiveHeadTimes(firstCheck.value),
		);
	} else {
		expect(secondCheck).toEqual(firstCheck);
	}

	const query = readOperations(context).find(
		(operation) => operation.method === "collect.query",
	);
	if (query !== undefined) {
		const afterClear = await query.run(session.calls);
		context.outcomes.push(afterClear);
		expect(afterClear.ok).toBe(true);
	}
	if (provider.cacheLoads !== undefined) {
		expect(provider.cacheLoads()).toBeGreaterThan(loadsBeforeClear);
	}
};

export const adapterConformanceCases = (
	harness: AdapterConformanceHarness,
): ConformanceCase[] => {
	const { adapter } = harness.create();
	const cases: {
		name: string;
		enabled: boolean;
		body: (context: CaseContext) => () => Promise<void>;
	}[] = [
		{
			name: "describe: assets declare valid Currency units, bounds, and positive prompt windows",
			enabled: true,
			body: descriptionAndTimingCase,
		},
		{
			name: "call policy: describe, normalizePayer and prepare run directly with no breaker pass",
			enabled: adapter.collect !== undefined,
			body: directCallsCase,
		},
		{
			name: "normalizePayer returns an idempotent canonical form and rejects invalid payers",
			enabled: adapter.collect !== undefined,
			body: normalizePayerCase,
		},
		{
			name: "prepare refuses amounts outside step, min, max and unsupported assets or networks",
			enabled: adapter.collect !== undefined,
			body: prepareBoundsCase,
		},
		{
			name: "call policy: verify, handle and check get a timeout only and leave the breaker closed",
			enabled: true,
			body: timeoutOnlyCase,
		},
		{
			name: "inbound verify and handle are idempotent on duplicate delivery and classify unreadable bodies",
			enabled: adapter.inbound !== undefined,
			body: inboundIdempotencyCase,
		},
		{
			name: "call policy: send, refund.start, payout.start and balance.request run exactly once",
			enabled:
				adapter.collect?.send !== undefined ||
				adapter.refund !== undefined ||
				adapter.payout !== undefined ||
				adapter.balance !== undefined,
			body: exactlyOnceCase,
		},
		{
			name: "call policy: query, lookup, head and scan retry up to the limit and pass the breaker",
			enabled: adapter.collect !== undefined || adapter.observe !== undefined,
			body: retryCase,
		},
		{
			name: "query and lookup progress from not_found to pending to confirmed from stored events",
			enabled:
				adapter.collect?.query !== undefined ||
				adapter.collect?.lookup !== undefined,
			body: queryAndLookupProgressionCase,
		},
		{
			name: "observe scan advances cursors monotonically, skips empty windows, rejects backwards positions and preserves 2^70 bigint orders",
			enabled: adapter.observe !== undefined,
			body: observeScanCase,
		},
		{
			name: "an abort during send gives outcome_unknown and no second call",
			enabled: adapter.collect?.send !== undefined,
			body: abortDuringSendCase,
		},
		{
			name: "refund.start causes at most one provider effect per core reference",
			enabled: adapter.refund !== undefined,
			body: oneEffectPerReferenceCase("refund.start", "refund"),
		},
		{
			name: "refund.start reports outcome_unknown for an unrecognised provider acknowledgement code",
			enabled: adapter.refund !== undefined,
			body: unrecognisedRefundCodeCase,
		},
		{
			name: "payout.start causes at most one provider effect per core reference",
			enabled: adapter.payout !== undefined,
			body: oneEffectPerReferenceCase("payout.start", "payout"),
		},
		{
			name: "unknown and unparseable provider codes resolve safely without resending or crashing",
			enabled:
				adapter.collect?.send !== undefined ||
				adapter.collect?.query !== undefined,
			body: unknownCodesCase,
		},
		{
			name: "clearing the adapter cache mid-flow recovers seamlessly",
			enabled: true,
			body: cacheClearRecoveryCase,
		},
		{
			name: "error model: ProviderUnavailableError is the only throw under every provider fault",
			enabled: true,
			body: errorModelCase,
		},
		{
			name: "no option value appears in any result, fact, raw field or error",
			enabled: true,
			body: noLeakedOptionsCase,
		},
	];
	return cases.flatMap((entry) =>
		entry.enabled
			? [
					{
						name: entry.name,
						run: withContext(harness, (context) => entry.body(context)()),
					},
				]
			: [],
	);
};

export const runAdapterConformance = (
	harness: AdapterConformanceHarness,
): void => {
	describe(`${harness.name} adapter conformance`, () => {
		for (const entry of adapterConformanceCases(harness)) {
			test(entry.name, entry.run, 60_000);
		}
	});
};
