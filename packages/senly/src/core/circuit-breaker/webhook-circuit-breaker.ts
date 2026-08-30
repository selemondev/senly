import { createLogContext } from "@senly/logger";
import CircuitBreaker from "opossum";

/**
 * Refactor notes:
 * - Reduced the shutdown helper to the minimal equivalent loop form.
 */
const webhookBreakers = new Map<string, CircuitBreaker>();

export const getWebhookCircuitBreaker = (
	endpointId: string,
): CircuitBreaker => {
	if (!webhookBreakers.has(endpointId)) {
		const breaker = new CircuitBreaker(
			async <T>(fn: () => Promise<T>) => fn(),
			{
				name: `webhook:${endpointId}`,
				timeout: 10_000,
				errorThresholdPercentage: 50,
				resetTimeout: 60_000,
				rollingCountTimeout: 5 * 60_000,
				rollingCountBuckets: 10,
				volumeThreshold: 10,
			},
		);

		breaker.on("open", () => {
			const log = createLogContext({
				domain: "circuit_breaker",
				action: "webhook.state_change",
				related: {
					endpoint_id: endpointId,
				},
				details: {
					state: "open",
				},
				outcome: "failed",
			});
			log.error("Webhook circuit breaker opened");
		});
		breaker.on("close", () => {
			const log = createLogContext({
				domain: "circuit_breaker",
				action: "webhook.state_change",
				related: {
					endpoint_id: endpointId,
				},
				details: {
					state: "closed",
				},
				outcome: "info",
			});
			log.info("Webhook circuit breaker closed");
		});

		webhookBreakers.set(endpointId, breaker);
	}

	return webhookBreakers.get(endpointId)!;
};

/**
 * Shutdown all webhook circuit breakers.
 * Call during graceful shutdown.
 */
export const shutdownWebhookBreakers = async (): Promise<void> => {
	webhookBreakers.forEach((breaker) => {
		breaker.shutdown();
	});
	webhookBreakers.clear();
};
