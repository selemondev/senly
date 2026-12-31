import { ProviderUnavailableError } from "@senly/errors";

import { classifyTransportError } from "../errors";
import type { RequestBudget } from "./registry";

export interface SourcePoolOptions {
	readonly clock?: () => number;
	readonly baseBackoffMs?: number;
	readonly maxBackoffMs?: number;
	readonly retryDelayMs?: number;
}

type SourceAvailability =
	| { type: "ready" }
	| { type: "backoff"; retryAtMs: number; backoffMs: number }
	| { type: "retry"; backoffMs: number };

function availabilityAt(state: SourceState, nowMs: number): SourceAvailability {
	const { availability } = state;
	if (availability.type === "backoff" && nowMs >= availability.retryAtMs) {
		return { type: "retry", backoffMs: availability.backoffMs };
	}
	return availability;
}

function checkAvailability(state: SourceState, source: number, nowMs: number) {
	const availability = availabilityAt(state, nowMs);
	if (availability.type === "backoff")
		throw new ProviderUnavailableError({
			source,
			retryAfterMs: availability.retryAtMs - nowMs,
		});
}

interface SourceState {
	tokens: number;
	lastRefillMs: number;
	availability: SourceAvailability;
	readonly budget: RequestBudget;
}

const DEFAULT_BASE_BACKOFF_MS = 1_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;

const waitWithSignal = (ms: number, signal: AbortSignal): Promise<void> => {
	if (signal.aborted) {
		return Promise.reject(new ProviderUnavailableError());
	}
	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const onAbort = () => {
		clearTimeout(timer);
		reject(new ProviderUnavailableError());
	};
	const timer = setTimeout(() => {
		signal.removeEventListener("abort", onAbort);
		resolve();
	}, ms);
	signal.addEventListener("abort", onAbort, { once: true });
	return promise;
};

export class SourcePool {
	private readonly clock: () => number;
	private readonly baseBackoffMs: number;
	private readonly maxBackoffMs: number;
	private readonly retryDelayMs: number;
	private readonly networks = new Map<string, SourceState[]>();

	constructor(
		networks: readonly {
			readonly id: string;
			readonly sources: number;
			readonly budget: RequestBudget;
		}[],
		options: SourcePoolOptions = {},
	) {
		this.clock = options.clock ?? (() => Date.now());
		this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
		this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
		this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
		for (const [name, delay] of Object.entries({
			baseBackoffMs: this.baseBackoffMs,
			maxBackoffMs: this.maxBackoffMs,
			retryDelayMs: this.retryDelayMs,
		})) {
			if (!Number.isFinite(delay) || delay < 0)
				throw new RangeError(name + " must be a finite, nonnegative delay.");
		}
		const nowMs = this.clock();
		for (const network of networks) {
			if (this.networks.has(network.id))
				throw new RangeError("Duplicate network ID: " + network.id);
			if (!Number.isSafeInteger(network.sources) || network.sources < 1)
				throw new RangeError(
					"A stablecoin network requires at least one RPC source.",
				);
			const { requestsPerSecond, burst } = network.budget;
			if (
				!Number.isFinite(requestsPerSecond) ||
				requestsPerSecond <= 0 ||
				!Number.isFinite(burst) ||
				burst < 1
			)
				throw new RangeError(
					"Set requestsPerSecond above zero and burst to at least one request.",
				);
			const budget = { requestsPerSecond, burst };
			const states: SourceState[] = [];
			for (let index = 0; index < network.sources; index += 1) {
				states.push({
					tokens: network.budget.burst,
					lastRefillMs: nowMs,
					availability: { type: "ready" },
					budget,
				});
			}
			this.networks.set(network.id, states);
		}
	}

	sourceCount(network: string): number {
		return this.networks.get(network)?.length ?? 0;
	}

	isBackedOff(network: string, source: number): boolean {
		return this.backoffRemainingMs(network, source) > 0;
	}

	backoffRemainingMs(network: string, source: number): number {
		const state = this.stateOf(network, source);
		const nowMs = this.clock();
		const availability = availabilityAt(state, nowMs);
		return availability.type === "backoff" ? availability.retryAtMs - nowMs : 0;
	}

	orderedSources(network: string, excludeSource?: number): readonly number[] {
		const states = this.networks.get(network);
		if (states === undefined) return [];
		const nowMs = this.clock();
		const ready: number[] = [];
		const backedOff: { source: number; retryAtMs: number }[] = [];
		for (let index = 0; index < states.length; index += 1) {
			if (index === excludeSource) continue;
			const availability = availabilityAt(states[index]!, nowMs);
			if (availability.type === "backoff")
				backedOff.push({ source: index, retryAtMs: availability.retryAtMs });
			else ready.push(index);
		}
		backedOff.sort((left, right) => left.retryAtMs - right.retryAtMs);
		return [...ready, ...backedOff.map((entry) => entry.source)];
	}

	async acquire(
		network: string,
		source: number,
		signal: AbortSignal,
	): Promise<void> {
		const state = this.stateOf(network, source);
		for (;;) {
			if (signal.aborted) {
				throw new ProviderUnavailableError({ source });
			}
			const nowMs = this.clock();
			checkAvailability(state, source, nowMs);
			const elapsedMs = Math.max(0, nowMs - state.lastRefillMs);
			if (elapsedMs > 0) {
				const added = (elapsedMs / 1000) * state.budget.requestsPerSecond;
				state.tokens = Math.min(state.budget.burst, state.tokens + added);
				state.lastRefillMs = nowMs;
			}
			if (state.tokens >= 1) {
				state.tokens -= 1;
				return;
			}
			const missing = 1 - state.tokens;
			const waitMs = Math.max(
				1,
				Math.ceil((missing / state.budget.requestsPerSecond) * 1000),
			);
			try {
				await waitWithSignal(waitMs, signal);
			} catch {
				throw new ProviderUnavailableError({ source });
			}
		}
	}

	async request<T>(
		network: string,
		source: number,
		run: (signal: AbortSignal) => Promise<T>,
		signal: AbortSignal,
	): Promise<T> {
		const state = this.stateOf(network, source);
		await this.acquire(network, source, signal);
		if (signal.aborted) throw new ProviderUnavailableError({ source });
		const startedWith = state.availability;
		if (startedWith.type === "backoff")
			checkAvailability(state, source, this.clock());
		try {
			const value = await run(signal);
			if (signal.aborted) throw new ProviderUnavailableError({ source });
			if (state.availability === startedWith && startedWith.type !== "ready")
				state.availability = { type: "ready" };
			return value;
		} catch (error) {
			const failedAtMs = this.clock();
			const classified = classifyTransportError(error, failedAtMs);
			if (classified.rateLimited) {
				const current = availabilityAt(state, failedAtMs);
				const backoffMs = Math.min(
					this.maxBackoffMs,
					current.type === "ready" ? this.baseBackoffMs : current.backoffMs * 2,
				);
				const requestedDelay = classified.retryAfterMs;
				const delayMs = Math.max(
					1,
					Math.min(
						this.maxBackoffMs,
						requestedDelay !== null && requestedDelay > 0
							? requestedDelay
							: backoffMs,
					),
				);
				state.availability = {
					type: "backoff",
					backoffMs,
					retryAtMs: Math.max(
						current.type === "backoff" ? current.retryAtMs : 0,
						failedAtMs + delayMs,
					),
				};
				throw new ProviderUnavailableError({
					source,
					retryAfterMs: state.availability.retryAtMs - failedAtMs,
				});
			}
			throw new ProviderUnavailableError({ source });
		}
	}

	async runAcrossSources<T>(
		network: string,
		run: (source: number, signal: AbortSignal) => Promise<T>,
		signal: AbortSignal,
		excludeSource?: number,
	): Promise<{ source: number; value: T }> {
		const order = this.orderedSources(network, excludeSource);
		const canRetry =
			excludeSource === undefined && this.sourceCount(network) === 1;
		let lastError: ProviderUnavailableError | null = null;
		for (const source of order) {
			const request = () =>
				this.request(
					network,
					source,
					(requestSignal) => run(source, requestSignal),
					signal,
				);
			try {
				return { source, value: await request() };
			} catch (error) {
				lastError =
					error instanceof ProviderUnavailableError
						? error
						: new ProviderUnavailableError({ source });
				if (signal.aborted) throw lastError;
				if (!canRetry || lastError.retryAfterMs !== null) continue;
				await waitWithSignal(this.retryDelayMs, signal).catch(() => {
					throw new ProviderUnavailableError({ source });
				});
				return { source, value: await request() };
			}
		}
		throw lastError ?? new ProviderUnavailableError();
	}

	private stateOf(network: string, source: number): SourceState {
		const states = this.networks.get(network);
		const state = states?.[source];
		if (state === undefined) {
			throw new ProviderUnavailableError({ source });
		}
		return state;
	}
}
