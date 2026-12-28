import { ProviderUnavailableError, SenlyError } from "@senly/errors";
import { createLogContext } from "@senly/logger";
import { OBSERVE_SCAN_TIMEOUT_MS } from "@senly/provider/transfer-contract";
import CircuitBreaker from "opossum";

import {
	type AdapterWith,
	type BalanceRequestInput,
	type BalanceRequestResult,
	type CollectQueryResult,
	hasPort,
	type InboundRequest,
	type InboundResult,
	type LookupInput,
	type LookupResult,
	type NetworkCheck,
	type NetworkCheckInput,
	type PaymentProviderAdapter,
	type PayoutQueryInput,
	type PayoutStartInput,
	type PayoutStartResult,
	type PrepareInput,
	type PrepareResult,
	type ProviderDescription,
	type ProviderPortName,
	type ProviderResult,
	type QueryInput,
	type RefundQueryInput,
	type RefundStartInput,
	type RefundStartResult,
	type ScanInput,
	type ScanResult,
	type SendInput,
	type SendResult,
	type StreamHead,
} from "@/core/payments/contract";

import type { CircuitBreakerHandle } from "./types";

export type ProviderCallMethod =
	| "inbound.verify"
	| "inbound.handle"
	| "check"
	| "collect.send"
	| "refund.start"
	| "payout.start"
	| "balance.request"
	| "collect.query"
	| "collect.lookup"
	| "refund.query"
	| "payout.query"
	| "observe.head"
	| "observe.scan";

export interface ProviderCallSettings {
	timeoutMs: Readonly<Record<ProviderCallMethod, number>>;
	retries: number;
	retryBaseDelayMs: number;
	retryMaxDelayMs: number;
	breaker: {
		errorThresholdPercentage: number;
		resetTimeout: number;
		rollingCountTimeout: number;
		rollingCountBuckets: number;
		volumeThreshold: number;
	};
}

export const PROVIDER_CALL_SETTINGS: ProviderCallSettings = {
	timeoutMs: {
		"inbound.verify": 10_000,
		"inbound.handle": 10_000,
		check: 10_000,
		"collect.send": 30_000,
		"refund.start": 30_000,
		"payout.start": 30_000,
		"balance.request": 30_000,
		"collect.query": 30_000,
		"collect.lookup": 10_000,
		"refund.query": 30_000,
		"payout.query": 30_000,
		"observe.head": 10_000,
		"observe.scan": OBSERVE_SCAN_TIMEOUT_MS,
	},
	retries: 3,
	retryBaseDelayMs: 1_000,
	retryMaxDelayMs: 10_000,
	breaker: {
		errorThresholdPercentage: 50,
		resetTimeout: 30_000,
		rollingCountTimeout: 60_000,
		rollingCountBuckets: 6,
		volumeThreshold: 5,
	},
};

export type ProviderCallFailure =
	| { kind: "unavailable"; source: number | null; retryAfterMs: number | null }
	| { kind: "defect"; errorClass: string }
	| { kind: "timeout" }
	| { kind: "aborted" };

export type TimedOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; failure: ProviderCallFailure };

export type ReadOutcome<T> = (
	| { ok: true; value: T }
	| { ok: false; failure: ProviderCallFailure | { kind: "breaker_open" } }
) & { attempts: number };

export type OnceOutcome<T extends { kind: string }> =
	| Exclude<T, { kind: "outcome_unknown" }>
	| { kind: "outcome_unknown"; failure: ProviderCallFailure | null }
	| { kind: "not_sent"; reason: "breaker_open" | "aborted" };

export interface ProviderCallOptions {
	shutdown?: AbortSignal;
	settings?: Partial<Omit<ProviderCallSettings, "breaker" | "timeoutMs">> & {
		timeoutMs?: Partial<Record<ProviderCallMethod, number>>;
		breaker?: Partial<ProviderCallSettings["breaker"]>;
	};
}

export interface ProviderCalls {
	breaker(network: string): CircuitBreakerHandle;
	describe(): ProviderDescription;
	normalizePayer(network: string, value: string): string | null;
	prepare(input: PrepareInput): PrepareResult;
	verify(
		request: InboundRequest,
		signal?: AbortSignal,
	): Promise<TimedOutcome<"trusted" | "untrusted">>;
	handle(
		request: InboundRequest,
		signal?: AbortSignal,
	): Promise<TimedOutcome<InboundResult>>;
	check(
		input: NetworkCheckInput,
		signal?: AbortSignal,
	): Promise<TimedOutcome<NetworkCheck>>;
	send(
		input: SendInput,
		signal?: AbortSignal,
	): Promise<OnceOutcome<SendResult>>;
	refundStart(
		input: RefundStartInput,
		signal?: AbortSignal,
	): Promise<OnceOutcome<RefundStartResult>>;
	payoutStart(
		input: PayoutStartInput,
		signal?: AbortSignal,
	): Promise<OnceOutcome<PayoutStartResult>>;
	balanceRequest(
		input: BalanceRequestInput,
		signal?: AbortSignal,
	): Promise<OnceOutcome<BalanceRequestResult>>;
	query(
		input: QueryInput,
		signal?: AbortSignal,
	): Promise<ReadOutcome<CollectQueryResult>>;
	lookup(
		input: LookupInput,
		signal?: AbortSignal,
	): Promise<ReadOutcome<LookupResult>>;
	refundQuery(
		input: RefundQueryInput,
		signal?: AbortSignal,
	): Promise<ReadOutcome<ProviderResult>>;
	payoutQuery(
		input: PayoutQueryInput,
		signal?: AbortSignal,
	): Promise<ReadOutcome<ProviderResult>>;
	head(
		stream: string,
		now: Date,
		signal?: AbortSignal,
	): Promise<ReadOutcome<StreamHead>>;
	scan(
		input: ScanInput,
		signal?: AbortSignal,
	): Promise<ReadOutcome<ScanResult>>;
	callThroughBreaker<T>(
		network: string,
		method: ProviderCallMethod,
		run: (signal: AbortSignal) => Promise<T>,
		isRefusal: (error: Error) => boolean,
	): Promise<T>;
	shutdown(): void;
}

type Call<T> = (signal: AbortSignal) => Promise<T>;

class CountedFailure extends Error {
	constructor(readonly failure: ProviderCallFailure) {
		super(failure.kind);
		this.name = "CountedFailure";
	}
}

const INCONCLUSIVE_CHECK: NetworkCheck = {
	outcome: "inconclusive",
	code: null,
	results: [],
	latestTime: null,
};

const raceSignal = <T>(run: Call<T>, signal: AbortSignal): Promise<T> => {
	const { promise, resolve, reject } = Promise.withResolvers<T>();
	const onAbort = () => reject(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		run(signal).then(resolve, reject);
	} catch (error) {
		reject(error);
	}
	return promise.finally(() => signal.removeEventListener("abort", onAbort));
};

const sleep = (
	ms: number,
	signal: AbortSignal | undefined,
): Promise<boolean> => {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	if (signal?.aborted) {
		resolve(false);
		return promise;
	}
	const onAbort = () => {
		clearTimeout(timer);
		resolve(false);
	};
	const timer = setTimeout(() => {
		signal?.removeEventListener("abort", onAbort);
		resolve(true);
	}, ms);
	signal?.addEventListener("abort", onAbort, { once: true });
	return promise;
};

// STRUCTURAL: describes an unexpected non-Error thrown value or malformed adapter return for defect telemetry.
const describeValueType = (value: unknown): string => {
	if (value === null) return "null";
	if (value === undefined) return "undefined";
	if (value instanceof Function) return "function";
	const tag = Object.prototype.toString.call(value);
	if (tag === "[object String]") return "string";
	if (tag === "[object Number]") return "number";
	if (tag === "[object Boolean]") return "boolean";
	if (tag === "[object BigInt]") return "bigint";
	if (tag === "[object Symbol]") return "symbol";
	return "object";
};

const requirePort = <P>(
	adapterId: string,
	name: string,
	port: P | undefined,
): P => {
	if (port === undefined) {
		throw new SenlyError(`Provider ${adapterId} has no ${name} port.`);
	}
	return port;
};

export const createProviderCalls = (
	adapter: PaymentProviderAdapter,
	options: ProviderCallOptions = {},
): ProviderCalls => {
	const id = adapter.id;
	const settings: ProviderCallSettings = {
		...PROVIDER_CALL_SETTINGS,
		...options.settings,
		timeoutMs: {
			...PROVIDER_CALL_SETTINGS.timeoutMs,
			...options.settings?.timeoutMs,
		},
		breaker: {
			...PROVIDER_CALL_SETTINGS.breaker,
			...options.settings?.breaker,
		},
	};
	let checkTimeoutMs: number | undefined;
	const timeoutFor = (method: ProviderCallMethod): number => {
		if (method !== "check") return settings.timeoutMs[method];
		checkTimeoutMs ??= Math.max(
			settings.timeoutMs.check,
			adapter.describe().timing.checkTimeoutMs ?? 0,
		);
		return checkTimeoutMs;
	};
	const breakers = new Map<
		string,
		CircuitBreaker<[() => Promise<void>], void>
	>();
	let slugs: ReadonlyMap<string, string> | undefined;
	const breakerFor = (
		network: string,
	): CircuitBreaker<[() => Promise<void>], void> => {
		slugs ??= new Map(
			adapter.describe().networks.map((row) => [row.id, row.slug]),
		);
		const slug = slugs.get(network);
		if (slug === undefined) {
			throw new SenlyError(`Provider ${id} has no network ${network}.`);
		}
		const existing = breakers.get(slug);
		if (existing) return existing;
		// STRUCTURAL: opossum invokes errorFilter with any arbitrary thrown rejection value.
		const errorFilter = (error: unknown) =>
			error instanceof CountedFailure &&
			error.failure.kind === "aborted" &&
			!breaker.halfOpen;
		const breaker: CircuitBreaker<[() => Promise<void>], void> =
			new CircuitBreaker(async (task: () => Promise<void>) => task(), {
				name: `provider:${id.toLowerCase()}:${slug}`,
				timeout: false,
				...settings.breaker,
				errorFilter,
			});
		const logBreakerState = (state: "open" | "half_open" | "closed") => {
			const log = createLogContext({
				domain: "circuit_breaker",
				action: "provider.state_change",
				provider: { provider: id },
				details: { breaker: breaker.name, network, state },
				outcome: state === "open" ? "failed" : "info",
			});
			if (state === "open") log.error("Provider circuit breaker opened");
			else log.info("Provider circuit breaker state changed");
		};
		breaker.on("open", () => logBreakerState("open"));
		breaker.on("halfOpen", () => logBreakerState("half_open"));
		breaker.on("close", () => logBreakerState("closed"));
		breakers.set(slug, breaker);
		return breaker;
	};

	const outerSignal = (caller: AbortSignal | undefined) => {
		const signals = [caller, options.shutdown].filter(
			(signal): signal is AbortSignal => signal !== undefined,
		);
		return signals.length === 0 ? undefined : AbortSignal.any(signals);
	};

	const defect = (
		method: ProviderCallMethod,
		errorClass: string,
	): ProviderCallFailure => {
		createLogContext({
			domain: "circuit_breaker",
			action: "provider.call_defect",
			provider: { provider: id },
			details: { method, errorClass },
			outcome: "failed",
		}).error("Provider adapter broke the call contract");
		return { kind: "defect", errorClass };
	};

	// STRUCTURAL: classifies arbitrary thrown values from provider adapter calls into ProviderCallFailure.
	const classify = (
		method: ProviderCallMethod,
		error: unknown,
	): ProviderCallFailure => {
		if (error instanceof ProviderUnavailableError) {
			return {
				kind: "unavailable",
				source: error.source,
				retryAfterMs: error.retryAfterMs,
			};
		}
		return defect(
			method,
			error instanceof Error
				? error.constructor.name
				: describeValueType(error),
		);
	};

	const invoke = async <T>(
		method: ProviderCallMethod,
		run: Call<T>,
		outer: AbortSignal | undefined,
	): Promise<TimedOutcome<T>> => {
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), timeoutFor(method));
		const signal = outer
			? AbortSignal.any([deadline.signal, outer])
			: deadline.signal;
		try {
			return { ok: true, value: await raceSignal(run, signal) };
		} catch (error) {
			if (deadline.signal.aborted) {
				return { ok: false, failure: { kind: "timeout" } };
			}
			if (outer?.aborted) return { ok: false, failure: { kind: "aborted" } };
			return { ok: false, failure: classify(method, error) };
		} finally {
			clearTimeout(timer);
		}
	};

	const guarded = async <T>(
		breaker: CircuitBreaker<[() => Promise<void>], void>,
		method: ProviderCallMethod,
		run: Call<T>,
		outer: AbortSignal | undefined,
	): Promise<
		| { ok: true; value: T }
		| { ok: false; failure: ProviderCallFailure | { kind: "breaker_open" } }
	> => {
		let started = false;
		let captured: { value: T } | undefined;
		try {
			await breaker.fire(async () => {
				started = true;
				const outcome = await invoke(method, run, outer);
				if (outcome.ok) {
					captured = { value: outcome.value };
					return;
				}
				throw new CountedFailure(outcome.failure);
			});
			if (captured === undefined) {
				return {
					ok: false,
					failure: defect(method, "undefined"),
				};
			}
			return { ok: true, value: captured.value };
		} catch (error) {
			if (error instanceof CountedFailure) {
				return { ok: false, failure: error.failure };
			}
			if (!started) return { ok: false, failure: { kind: "breaker_open" } };
			return { ok: false, failure: classify(method, error) };
		}
	};

	const timed = <T>(
		method: ProviderCallMethod,
		run: Call<T>,
		caller: AbortSignal | undefined,
	): Promise<TimedOutcome<T>> => {
		const outer = outerSignal(caller);
		if (outer?.aborted) {
			return Promise.resolve({ ok: false, failure: { kind: "aborted" } });
		}
		return invoke(method, run, outer);
	};

	const once = async <T extends { kind: string }>(
		network: string,
		method: ProviderCallMethod,
		run: Call<T>,
		caller: AbortSignal | undefined,
	): Promise<OnceOutcome<T>> => {
		const breaker = breakerFor(network);
		const outer = outerSignal(caller);
		if (outer?.aborted) return { kind: "not_sent", reason: "aborted" };
		const result = await guarded(breaker, method, run, outer);
		if (!result.ok) {
			return result.failure.kind === "breaker_open"
				? { kind: "not_sent", reason: "breaker_open" }
				: { kind: "outcome_unknown", failure: result.failure };
		}
		const value: unknown = result.value;
		if (
			!(value instanceof Object) ||
			value instanceof Function ||
			!("kind" in value)
		) {
			return {
				kind: "outcome_unknown",
				failure: defect(method, describeValueType(value)),
			};
		}
		if (isAnswered(result.value)) return result.value;
		return { kind: "outcome_unknown", failure: null };
	};

	const read = async <T>(
		network: string,
		method: ProviderCallMethod,
		run: Call<T>,
		caller: AbortSignal | undefined,
	): Promise<ReadOutcome<T>> => {
		const breaker = breakerFor(network);
		const outer = outerSignal(caller);
		const retries = adapter.readsRetried === true ? 0 : settings.retries;
		for (let attempts = 1; ; attempts += 1) {
			if (outer?.aborted) {
				return {
					ok: false,
					failure: { kind: "aborted" },
					attempts: attempts - 1,
				};
			}
			const result = await guarded(breaker, method, run, outer);
			if (result.ok) return { ...result, attempts };
			const failure = result.failure;
			if (
				(failure.kind !== "unavailable" && failure.kind !== "timeout") ||
				attempts > retries
			) {
				return { ok: false, failure, attempts };
			}
			const retryAfterMs =
				failure.kind === "unavailable" ? (failure.retryAfterMs ?? 0) : 0;
			if (retryAfterMs > settings.retryMaxDelayMs) {
				return { ok: false, failure, attempts };
			}
			const backOffMs = Math.min(
				settings.retryBaseDelayMs * 2 ** (attempts - 1),
				settings.retryMaxDelayMs,
			);
			if (!(await sleep(Math.max(backOffMs, retryAfterMs), outer))) {
				return { ok: false, failure: { kind: "aborted" }, attempts };
			}
		}
	};

	const port = <P extends ProviderPortName>(name: P): AdapterWith<P>[P] => {
		if (!hasPort(adapter, name)) {
			throw new SenlyError(`Provider ${id} has no ${name} port.`);
		}
		return adapter[name];
	};
	const collect = () => port("collect");
	const inbound = () => port("inbound");
	const observe = () => port("observe");
	const refund = () => port("refund");
	const payout = () => port("payout");
	const balance = () => port("balance");
	const streamNetwork = (stream: string): string => {
		const row = observe()
			.streams()
			.find((candidate) => candidate.id === stream);
		if (row === undefined) {
			throw new SenlyError(`Provider ${id} has no stream ${stream}.`);
		}
		return row.network;
	};

	return {
		breaker: breakerFor,
		describe: () => adapter.describe(),
		normalizePayer: (network, value) =>
			collect().normalizePayer(network, value),
		prepare: (input) => collect().prepare(input),
		verify: (request, signal) => {
			const port = inbound();
			return timed("inbound.verify", (s) => port.verify(request, s), signal);
		},
		handle: (request, signal) => {
			const route = inbound().routes[request.route];
			if (route === undefined) {
				throw new SenlyError(
					`Provider ${id} has no inbound route ${request.route}.`,
				);
			}
			return timed("inbound.handle", (s) => route.handle(request, s), signal);
		},
		check: async (input, signal) => {
			const result = await timed(
				"check",
				(s) => adapter.check(input, s),
				signal,
			);
			if (
				!result.ok &&
				(result.failure.kind === "unavailable" ||
					result.failure.kind === "timeout")
			) {
				return { ok: true, value: INCONCLUSIVE_CHECK };
			}
			return result;
		},
		send: (input, signal) => {
			const send = requirePort(id, "collect.send", collect().send);
			return once(input.network, "collect.send", (s) => send(input, s), signal);
		},
		refundStart: (input, signal) => {
			const port = refund();
			return once(
				input.network,
				"refund.start",
				(s) => port.start(input, s),
				signal,
			);
		},
		payoutStart: (input, signal) => {
			const port = payout();
			return once(
				input.network,
				"payout.start",
				(s) => port.start(input, s),
				signal,
			);
		},
		balanceRequest: (input, signal) => {
			const port = balance();
			return once(
				input.network,
				"balance.request",
				(s) => port.request(input, s),
				signal,
			);
		},
		query: (input, signal) => {
			const query = requirePort(id, "collect.query", collect().query);
			return read(
				input.network,
				"collect.query",
				(s) => query(input, s),
				signal,
			);
		},
		lookup: (input, signal) => {
			const port = collect();
			return read(
				input.network,
				"collect.lookup",
				(s) => port.lookup(input, s),
				signal,
			);
		},
		refundQuery: (input, signal) => {
			const port = refund();
			return read(
				input.network,
				"refund.query",
				(s) => port.query(input, s),
				signal,
			);
		},
		payoutQuery: (input, signal) => {
			const port = payout();
			return read(
				input.network,
				"payout.query",
				(s) => port.query(input, s),
				signal,
			);
		},
		head: (stream, now, signal) => {
			const port = observe();
			return read(
				streamNetwork(stream),
				"observe.head",
				(s) => port.head(stream, now, s),
				signal,
			);
		},
		scan: (input, signal) => {
			const port = observe();
			return read(
				streamNetwork(input.stream),
				"observe.scan",
				(s) => port.scan(input, s),
				signal,
			);
		},
		callThroughBreaker: async <T>(
			network: string,
			method: ProviderCallMethod,
			run: (signal: AbortSignal) => Promise<T>,
			isRefusal: (error: Error) => boolean,
		): Promise<T> => {
			let heldRefusal: Error | null = null;
			let captured: { value: T } | undefined;
			const timeoutMs = settings.timeoutMs[method];
			await breakerFor(network).fire(async () => {
				const deadline = new AbortController();
				const timedOut = Promise.withResolvers<never>();
				const timer = setTimeout(() => {
					const error = Object.assign(
						new Error(`Timed out after ${timeoutMs}ms`),
						{ code: "ETIMEDOUT" },
					);
					deadline.abort(error);
					timedOut.reject(error);
				}, timeoutMs);
				const signal = options.shutdown
					? AbortSignal.any([deadline.signal, options.shutdown])
					: deadline.signal;
				try {
					captured = {
						value: await Promise.race([run(signal), timedOut.promise]),
					};
				} catch (error) {
					if (!(error instanceof Error) || !isRefusal(error)) throw error;
					heldRefusal = error;
				} finally {
					clearTimeout(timer);
				}
			});
			if (heldRefusal !== null) throw heldRefusal;
			if (captured === undefined) {
				throw new SenlyError(
					"Provider circuit breaker resolved without running its action.",
				);
			}
			return captured.value;
		},
		shutdown: () => {
			for (const breaker of breakers.values()) breaker.shutdown();
		},
	};
};

const isAnswered = <T extends { kind: string }>(
	value: T,
): value is Exclude<T, { kind: "outcome_unknown" }> =>
	value.kind !== "outcome_unknown";
