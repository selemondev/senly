import { ProviderUnavailableError } from "@senly/errors";

import { realClock } from "@/core/context/clock";

import { classifyTransportError } from "./errors";
import type { RequestBudget } from "./registry";

export interface SourcePoolOptions {
	readonly clock?: () => number;
	readonly baseBackoffMs?: number;
	readonly maxBackoffMs?: number;
	readonly retryDelayMs?: number;
}

interface SourceState {
	tokens: number;
	lastRefillMs: number;
	backoffUntilMs: number;
	rateLimitStrikes: number;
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
		this.clock = options.clock ?? (() => realClock.now().getTime());
		this.baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS;
		this.maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
		this.retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
		const nowMs = this.clock();
		for (const network of networks) {
			const states: SourceState[] = [];
			for (let index = 0; index < network.sources; index += 1) {
				states.push({
					tokens: network.budget.burst,
					lastRefillMs: nowMs,
					backoffUntilMs: 0,
					rateLimitStrikes: 0,
					budget: network.budget,
				});
			}
			this.networks.set(network.id, states);
		}
	}

	sourceCount(network: string): number {
		return this.networks.get(network)?.length ?? 0;
	}

	isBackedOff(network: string, source: number): boolean {
		const state = this.stateOf(network, source);
		return this.clock() < state.backoffUntilMs;
	}

	backoffRemainingMs(network: string, source: number): number {
		const state = this.stateOf(network, source);
		return Math.max(0, state.backoffUntilMs - this.clock());
	}

	orderedSources(network: string, excludeSource?: number): readonly number[] {
		const states = this.networks.get(network);
		if (states === undefined) return [];
		const nowMs = this.clock();
		const ready: number[] = [];
		const backedOff: number[] = [];
		for (let index = 0; index < states.length; index += 1) {
			if (index === excludeSource) continue;
			const state = states[index]!;
			if (nowMs >= state.backoffUntilMs) ready.push(index);
			else backedOff.push(index);
		}
		backedOff.sort(
			(left, right) =>
				states[left]!.backoffUntilMs - states[right]!.backoffUntilMs,
		);
		return [...ready, ...backedOff];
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
		const nowMs = this.clock();
		if (nowMs < state.backoffUntilMs) {
			throw new ProviderUnavailableError({
				source,
				retryAfterMs: state.backoffUntilMs - nowMs,
			});
		}
		await this.acquire(network, source, signal);
		try {
			const value = await run(signal);
			if (signal.aborted) throw new ProviderUnavailableError({ source });
			state.rateLimitStrikes = 0;
			state.backoffUntilMs = 0;
			return value;
		} catch (error) {
			const failedAtMs = this.clock();
			const classified = classifyTransportError(error, failedAtMs);
			if (classified.rateLimited) {
				state.rateLimitStrikes += 1;
				const explicitDelay =
					classified.retryAfterMs !== null && classified.retryAfterMs > 0
						? Math.min(classified.retryAfterMs, this.maxBackoffMs)
						: null;
				const computedDelay =
					explicitDelay ??
					Math.min(
						this.baseBackoffMs * 2 ** (state.rateLimitStrikes - 1),
						this.maxBackoffMs,
					);
				const delayMs = Math.max(1, computedDelay);
				state.backoffUntilMs = Math.max(
					state.backoffUntilMs,
					failedAtMs + delayMs,
				);
				throw new ProviderUnavailableError({ source, retryAfterMs: delayMs });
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
		const onlySource =
			excludeSource === undefined &&
			this.networks.get(network)?.length === 1 &&
			order.length === 1;
		const tries = onlySource ? [order[0]!, order[0]!] : order;
		let lastError: ProviderUnavailableError | null = null;
		for (const source of tries) {
			if (onlySource && lastError !== null) {
				if (lastError.retryAfterMs !== null) break;
				await waitWithSignal(this.retryDelayMs, signal).catch(() => {
					throw new ProviderUnavailableError({ source });
				});
			}
			try {
				const value = await this.request(
					network,
					source,
					(s) => run(source, s),
					signal,
				);
				return { source, value };
			} catch (error) {
				lastError =
					error instanceof ProviderUnavailableError
						? error
						: new ProviderUnavailableError({ source });
				if (signal.aborted) throw lastError;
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
