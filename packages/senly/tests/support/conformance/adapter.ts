import { inspect } from "node:util";

import { ProviderUnavailableError } from "@senly/errors";
import { describe, expect, test } from "vitest";

import {
	createProviderCalls,
	type ProviderCallMethod,
	type ProviderCalls,
	type ProviderCallSettings,
} from "@/core/circuit-breaker/provider-call-policy";
import type {
	CollectPort,
	InboundRequest,
	PaymentProviderAdapter,
	ProviderAsset,
	ProviderNetwork,
	ScanInput,
} from "@/core/payments/contract";

export type ProviderFault =
	| "none"
	| "unreachable"
	| "lost_response"
	| "hang"
	| "server_error"
	| "unreadable";

export const PROVIDER_FAULTS: readonly ProviderFault[] = [
	"none",
	"unreachable",
	"lost_response",
	"hang",
	"server_error",
	"unreadable",
];

export type EffectKind = "collect" | "refund" | "payout";

export interface ConformanceProvider {
	fault(fault: ProviderFault): void;
	requests(): number;
	effects(kind: EffectKind): number;
}

export interface ConformanceSamples {
	payer: string;
	receipt: string;
	recipient: string;
	providerReference: string;
	transaction: string;
	inbound: readonly InboundRequest[];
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
					{ ...base, reference, idempotencyKey: reference, payer, now: NOW },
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
	for (const kind of ["collect", "refund", "payout"] as const) {
		expect(
			context.provider.effects(kind),
			`${kind} effects for ${context.references[kind].size} references`,
		).toBeLessThanOrEqual(context.references[kind].size);
	}
};

const withContext =
	(
		harness: AdapterConformanceHarness,
		body: (context: CaseContext) => Promise<void>,
	) =>
	async (): Promise<void> => {
		const context = startContext(harness);
		try {
			await body(context);
		} finally {
			context.provider.fault("none");
		}
		await finish(context);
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
	const { provider } = context;
	for (const operation of readOperations(context)) {
		const healthy = openSession(context);
		const answered = await operation.run(healthy.calls);
		context.outcomes.push(answered);
		expect(answered.ok, `${operation.method} with the provider up`).toBe(true);
		expect(countOf(healthy, operation.method)).toBe(1);
		expect(breakerStats(healthy, operation.network).fires).toBe(1);

		const down = openSession(context);
		provider.fault("unreachable");
		const failed = await operation.run(down.calls);
		provider.fault("none");
		context.outcomes.push(failed);
		const expected = failed.ok ? 1 : RETRIES + 1;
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
			name: "call policy: describe, normalizePayer and prepare run directly with no breaker pass",
			enabled: adapter.collect !== undefined,
			body: directCallsCase,
		},
		{
			name: "call policy: verify, handle and check get a timeout only and leave the breaker closed",
			enabled: true,
			body: timeoutOnlyCase,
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
			name: "payout.start causes at most one provider effect per core reference",
			enabled: adapter.payout !== undefined,
			body: oneEffectPerReferenceCase("payout.start", "payout"),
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
