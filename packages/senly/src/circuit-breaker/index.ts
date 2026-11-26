import { ProviderRegistry } from "@/core/payments/provider-registry";

import { createWebhookCircuitBreakers } from "./webhook-circuit-breaker";

export type {
	CircuitBreakerHandle,
	CircuitBreakerStats,
	WebhookCircuitBreakerHandle,
} from "./types";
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

export const createProviderCircuitBreakers = (
	providers: ProviderRegistry = new ProviderRegistry(),
) => ({ providers, webhook: createWebhookCircuitBreakers() });

export type ProviderCircuitBreakers = ReturnType<
	typeof createProviderCircuitBreakers
>;
