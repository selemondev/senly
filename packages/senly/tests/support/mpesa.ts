import type CircuitBreaker from "opossum";
import { vi } from "vitest";

import {
	createProviderCircuitBreakers,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createDarajaClient,
	createMpesaAdapter,
	MPESA_ADAPTER_ID,
	MPESA_NETWORK,
	type MpesaAdapter,
} from "@/core/providers/mpesa";
import { refuseDarajaRequests } from "@/core/providers/mpesa/inactive-client";
import { darajaSettings } from "@/core/providers/mpesa/settings";
import type { DarajaClient } from "@/core/providers/mpesa/types";
import type { ProviderPort } from "@/core/providers/types";
import type { MpesaFor } from "@/core/queue/workers/worker";

import { createInactivePaymentRegistry } from "./inactive-payment-registry";

export const MPESA_BREAKER_RESET_MS =
	PROVIDER_CALL_SETTINGS.breaker.resetTimeout;

export const createTestMpesaAdapter = (
	client: Partial<DarajaClient> = createDarajaClient(),
	ports: readonly ProviderPort[] = ["collect", "refund", "payout"],
): MpesaAdapter =>
	createMpesaAdapter({
		// SAFETY: a test fake implements only the client methods its scenario calls.
		client: client as DarajaClient,
		settings: darajaSettings(),
		ports,
	});

export const testMpesaFor =
	(client: Partial<DarajaClient> | MpesaAdapter): MpesaFor =>
	() =>
		"gaps" in client ? client : createTestMpesaAdapter(client);

export const createRefusingMpesaAdapter = (
	client: Partial<DarajaClient>,
	registry: ProviderRegistry = createInactivePaymentRegistry(),
): MpesaAdapter =>
	createTestMpesaAdapter(
		// SAFETY: refuseDarajaRequests replaces every sending method, so the fake's missing ones are never called.
		refuseDarajaRequests(client as DarajaClient, () =>
			registry.refusal(MPESA_ADAPTER_ID, "operator"),
		),
	);

export const createMpesaRegistry = (
	adapter: MpesaAdapter = createTestMpesaAdapter(),
): ProviderRegistry => new ProviderRegistry().register(adapter);

export const stubMpesaReversal = (
	registry: ProviderRegistry,
	reversalRequest: DarajaClient["reversalRequest"],
) => {
	const mpesa = createTestMpesaAdapter({ reversalRequest });
	return vi
		.spyOn(registry, "adapter")
		.mockImplementation((id, testClockId) =>
			id === MPESA_ADAPTER_ID
				? mpesa
				: ProviderRegistry.prototype.adapter.call(registry, id, testClockId),
		);
};

export const createMpesaBreakers = (
	adapter: MpesaAdapter = createTestMpesaAdapter(),
): ProviderCircuitBreakers =>
	createProviderCircuitBreakers(createMpesaRegistry(adapter));

export const createPassThroughBreakers = (): ProviderCircuitBreakers =>
	createProviderCircuitBreakers();

export const mpesaBreaker = (
	breakers: ProviderCircuitBreakers,
): CircuitBreaker =>
	breakers.providers.calls(MPESA_ADAPTER_ID).breaker(MPESA_NETWORK);

export const shutdownBreakers = (breakers: ProviderCircuitBreakers): void => {
	breakers.providers.shutdown();
	breakers.webhook.shutdown();
};

export const fakeMpesaBreaker = (
	guard: (run: () => Promise<unknown>) => Promise<unknown>,
) => ({
	providers: {
		has: () => true,
		calls: () => ({
			guardUntyped: (
				_network: string,
				_method: string,
				run: () => Promise<unknown>,
			) => guard(run),
		}),
	},
});
