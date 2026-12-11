import { createLogContext } from "@senly/logger";
import CircuitBreaker from "opossum";

import { realClock } from "@/core/context/clock";

import type { CircuitBreakerState } from "./index";
import type { WebhookCircuitBreakerHandle } from "./types";

export const WEBHOOK_BREAKER_LIMIT = 1_000;

export const WEBHOOK_BREAKER_IDLE_MS = 15 * 60_000;

export interface WebhookCircuitBreakers {
	get(endpointId: string, timeoutMs?: number): WebhookCircuitBreakerHandle;
	evict(endpointId: string): void;
	readonly size: number;
	shutdown(): void;
}

const STATE_MESSAGES = {
	open: "Webhook circuit breaker opened",
	half_open: "Webhook circuit breaker half-open",
	closed: "Webhook circuit breaker closed",
} as const satisfies Record<CircuitBreakerState, string>;

const createWebhookBreaker = (
	endpointId: string,
	timeoutMs: number,
): WebhookCircuitBreakerHandle => {
	const breaker = new CircuitBreaker(async (fn: () => Promise<void>) => fn(), {
		name: `webhook:${endpointId}`,
		timeout: timeoutMs,
		errorThresholdPercentage: 50,
		resetTimeout: 60_000,
		rollingCountTimeout: 5 * 60_000,
		rollingCountBuckets: 10,
		volumeThreshold: 10,
	});

	const emitCircuitLog = (state: CircuitBreakerState) => {
		const log = createLogContext({
			domain: "circuit_breaker",
			action: "webhook.state_change",
			related: {
				endpoint_id: endpointId,
			},
			details: {
				state,
			},
			outcome: state === "open" ? "failed" : "info",
		});
		if (state === "open") {
			log.error(STATE_MESSAGES.open);
		} else {
			log.info(STATE_MESSAGES[state]);
		}
	};
	breaker.on("open", () => emitCircuitLog("open"));
	breaker.on("halfOpen", () => emitCircuitLog("half_open"));
	breaker.on("close", () => emitCircuitLog("closed"));

	return {
		get name() {
			return breaker.name;
		},
		get opened() {
			return breaker.opened;
		},
		get halfOpen() {
			return breaker.halfOpen;
		},
		get closed() {
			return breaker.closed;
		},
		get isShutdown() {
			return breaker.isShutdown;
		},
		get stats() {
			return breaker.stats;
		},
		open: () => breaker.open(),
		close: () => breaker.close(),
		shutdown: () => breaker.shutdown(),
		on: (event, listener) => {
			switch (event) {
				case "open":
					breaker.on("open", listener);
					break;
				case "halfOpen":
					breaker.on("halfOpen", listener);
					break;
				case "close":
					breaker.on("close", listener);
					break;
				case "success":
					breaker.on("success", listener);
					break;
				case "failure":
					breaker.on("failure", listener);
					break;
			}
		},
		fire: async <T>(fn: () => Promise<T>): Promise<T> => {
			let outcome: { value: T } | undefined;
			await breaker.fire(async () => {
				outcome = { value: await fn() };
			});
			if (outcome === undefined) {
				throw new Error(
					"Webhook circuit breaker resolved without running its action.",
				);
			}
			return outcome.value;
		},
	};
};

export const createWebhookCircuitBreakers = (
	options: { limit?: number; idleMs?: number } = {},
): WebhookCircuitBreakers => {
	const limit = options.limit ?? WEBHOOK_BREAKER_LIMIT;
	const idleMs = options.idleMs ?? WEBHOOK_BREAKER_IDLE_MS;
	const entries = new Map<
		string,
		{ breaker: WebhookCircuitBreakerHandle; usedAt: number }
	>();

	const evict = (endpointId: string) => {
		const entry = entries.get(endpointId);
		if (!entry) return;
		entries.delete(endpointId);
		entry.breaker.shutdown();
	};

	const get = (
		endpointId: string,
		timeoutMs = 10000,
	): WebhookCircuitBreakerHandle => {
		const at = realClock.now().getTime();
		const entry = entries.get(endpointId) ?? {
			breaker: createWebhookBreaker(endpointId, timeoutMs),
			usedAt: at,
		};
		entry.usedAt = at;
		entries.delete(endpointId);
		entries.set(endpointId, entry);
		for (const [id, oldest] of entries) {
			if (entries.size <= limit && at - oldest.usedAt < idleMs) break;
			evict(id);
		}
		return entry.breaker;
	};

	return {
		get,
		evict,
		get size() {
			return entries.size;
		},
		shutdown: () => {
			for (const { breaker } of entries.values()) breaker.shutdown();
			entries.clear();
		},
	};
};
