import * as z from "zod";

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

const breakerErrorSchema = z.object({
	code: z.string(),
});

export const isBreakerRefusal = (error: unknown): boolean => {
	const parsed = breakerErrorSchema.safeParse(error);
	return parsed.success && BREAKER_REFUSED_CODES.has(parsed.data.code);
};

export const createProviderCircuitBreakers = (
	providers: ProviderRegistry = new ProviderRegistry(),
) => ({ providers, webhook: createWebhookCircuitBreakers() });

export type ProviderCircuitBreakers = ReturnType<
	typeof createProviderCircuitBreakers
>;
