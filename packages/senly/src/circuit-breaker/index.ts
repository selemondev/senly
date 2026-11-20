import { ApiError } from "@senly/errors";
import { createLogContext } from "@senly/logger";
import { PaymentProviders } from "@senly/shared";
import CircuitBreaker from "opossum";

import {
	isFinalProviderRefusal,
	isSubscriberBusyRefusal,
} from "@/core/providers/daraja/initiation-outcome";

import { createWebhookCircuitBreakers } from "./webhook-circuit-breaker";

export const DARAJA_CALL_TIMEOUT_MS = 30_000;

export const DARAJA_BREAKER_RESET_MS = 30_000;

export type CircuitBreakerState = "open" | "half_open" | "closed";

const BREAKER_REFUSED_CODES: ReadonlySet<string> = new Set([
	"EOPENBREAKER",
	"ESEMLOCKED",
	"ESHUTDOWN",
]);

export const isBreakerRefusal = (error: unknown): boolean =>
	typeof error === "object" &&
	error !== null &&
	"code" in error &&
	typeof error.code === "string" &&
	BREAKER_REFUSED_CODES.has(error.code);

export const createProviderCircuitBreakers = () => {
	const darajaFn = new CircuitBreaker(async <T>(fn: () => Promise<T>) => fn(), {
		name: "provider:daraja",
		timeout: DARAJA_CALL_TIMEOUT_MS,
		errorThresholdPercentage: 50,
		resetTimeout: DARAJA_BREAKER_RESET_MS,
		rollingCountTimeout: 60_000,
		rollingCountBuckets: 6,
		volumeThreshold: 5,
		errorFilter: (cause: unknown) =>
			isFinalProviderRefusal(cause) ||
			isSubscriberBusyRefusal(cause) ||
			(cause instanceof ApiError &&
				cause.errorCode === "PAYMENT_METHOD_INACTIVE"),
	});

	for (const breaker of [darajaFn]) {
		const emitCircuitLog = (state: CircuitBreakerState) => {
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

	return { darajaFn, webhook: createWebhookCircuitBreakers() };
};

export type ProviderCircuitBreakers = ReturnType<
	typeof createProviderCircuitBreakers
>;

export { CircuitBreaker };
