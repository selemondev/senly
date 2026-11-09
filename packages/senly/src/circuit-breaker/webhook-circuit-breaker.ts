import { createLogContext } from "@senly/logger";
import CircuitBreaker from "opossum";

import { realClock } from "@/core/context/clock";

import type { CircuitBreakerState } from "./index";

export const WEBHOOK_BREAKER_LIMIT = 1_000;

export const WEBHOOK_BREAKER_IDLE_MS = 15 * 60_000;

export interface WebhookCircuitBreakers {
	get(endpointId: string): CircuitBreaker;
	evict(endpointId: string): void;
	readonly size: number;
	shutdown(): void;
}

const STATE_MESSAGES = {
	open: "Webhook circuit breaker opened",
	half_open: "Webhook circuit breaker half-open",
	closed: "Webhook circuit breaker closed",
} as const satisfies Record<CircuitBreakerState, string>;

const createWebhookBreaker = (endpointId: string): CircuitBreaker => {
	const breaker = new CircuitBreaker(async <T>(fn: () => Promise<T>) => fn(), {
		name: `webhook:${endpointId}`,
		timeout: 10_000,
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
	return breaker;
};

export const createWebhookCircuitBreakers = (
	options: { limit?: number; idleMs?: number } = {},
): WebhookCircuitBreakers => {
	const limit = options.limit ?? WEBHOOK_BREAKER_LIMIT;
	const idleMs = options.idleMs ?? WEBHOOK_BREAKER_IDLE_MS;
	const entries = new Map<
		string,
		{ breaker: CircuitBreaker; usedAt: number }
	>();

	const evict = (endpointId: string) => {
		const entry = entries.get(endpointId);
		if (!entry) return;
		entries.delete(endpointId);
		entry.breaker.shutdown();
	};

	const get = (endpointId: string): CircuitBreaker => {
		const at = realClock.now().getTime();
		const entry = entries.get(endpointId) ?? {
			breaker: createWebhookBreaker(endpointId),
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
