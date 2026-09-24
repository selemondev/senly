import { createLogContext } from "@senly/logger";
import { PaymentProviders } from "@senly/shared";
import CircuitBreaker from "opossum";

/** Circuit breakers wrapping provider calls, e.g. `breakers.darajaFn.fire(stkPushFn)`. */

export const createProviderCircuitBreakers = () => {
	const darajaFn = new CircuitBreaker(async <T>(fn: () => Promise<T>) => fn(), {
		name: "provider:daraja",
		timeout: 30_000, // Daraja can be slow
		errorThresholdPercentage: 50,
		resetTimeout: 30_000,
		rollingCountTimeout: 60_000,
		rollingCountBuckets: 6, // 10s per bucket
		volumeThreshold: 5, // Min 5 requests before tripping
	});

	for (const breaker of [darajaFn]) {
		const emitCircuitLog = (state: "open" | "half_open" | "closed") => {
			const log = createLogContext({
				domain: "circuit_breaker",
				action: "provider.state_change",
				provider: {
					provider: PaymentProviders.DARAJA,
				},
				details: {
					breaker: breaker.name,
					state,
				},
				outcome: state === "open" ? "failed" : "info",
			});
			if (state === "open") {
				log.error("Provider circuit breaker opened");
			} else {
				log.info("Provider circuit breaker state changed");
			}
		};
		breaker.on("open", () => emitCircuitLog("open"));
		breaker.on("halfOpen", () => emitCircuitLog("half_open"));
		breaker.on("close", () => emitCircuitLog("closed"));
	}

	return { darajaFn };
};

export type ProviderCircuitBreakers = ReturnType<
	typeof createProviderCircuitBreakers
>;

export { CircuitBreaker };
