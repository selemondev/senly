import type CircuitBreaker from "opossum";
import { vi } from "vitest";

import {
	createProviderCircuitBreakers,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { ProviderRegistry } from "@/core/payments/provider-registry";
import {
	createDarajaAdapter,
	createDarajaClient,
	createInactiveDarajaAdapter,
	DARAJA_NETWORK_ID,
	DARAJA_PROVIDER_ID,
	type DarajaAdapter,
} from "@/core/providers/daraja";
import {
	type DarajaSettings,
	SIMULATOR_DARAJA_SETTINGS,
} from "@/core/providers/daraja/settings";
import type { DarajaClient } from "@/core/providers/daraja/types";
import type { DarajaAdapterResolver } from "@/core/queue/workers/worker";

import { createInactivePaymentRegistry } from "./inactive-payment-registry";

export const DARAJA_BREAKER_RESET_MS =
	PROVIDER_CALL_SETTINGS.breaker.resetTimeout;

export const TEST_DARAJA_SETTINGS: DarajaSettings = SIMULATOR_DARAJA_SETTINGS;

export const TEST_DARAJA_COLLECT_ONLY_SETTINGS: DarajaSettings = {
	environment: SIMULATOR_DARAJA_SETTINGS.environment,
	stkTarget: SIMULATOR_DARAJA_SETTINGS.stkTarget,
	callbackSourceIps: SIMULATOR_DARAJA_SETTINGS.callbackSourceIps,
	callbackTokenSecret: undefined,
	collect: SIMULATOR_DARAJA_SETTINGS.collect,
};

export const NO_CANCEL = { signal: new AbortController().signal };

const unstubbed = (method: keyof DarajaClient) => (): never => {
	throw new Error(`The fake Daraja client has no ${method} stub.`);
};

export const createFakeDarajaClient = (
	overrides: Partial<DarajaClient> = {},
): DarajaClient => ({
	...createDarajaClient({ settings: () => TEST_DARAJA_SETTINGS }),
	stkPush: unstubbed("stkPush"),
	stkQuery: unstubbed("stkQuery"),
	registerC2BUrls: unstubbed("registerC2BUrls"),
	simulateC2B: unstubbed("simulateC2B"),
	registerPullUrls: unstubbed("registerPullUrls"),
	pullTransactions: unstubbed("pullTransactions"),
	transactionStatusQuery: unstubbed("transactionStatusQuery"),
	reversalRequest: unstubbed("reversalRequest"),
	b2cPayment: unstubbed("b2cPayment"),
	accountBalance: unstubbed("accountBalance"),
	...overrides,
});

export const createTestDarajaAdapter = (
	client: Partial<DarajaClient> = createDarajaClient(),
	settings: DarajaSettings = TEST_DARAJA_SETTINGS,
): DarajaAdapter =>
	createDarajaAdapter({ client: createFakeDarajaClient(client), settings });

export const testDarajaAdapterFor =
	(client: Partial<DarajaClient> | DarajaAdapter): DarajaAdapterResolver =>
	() =>
		"directClient" in client ? client : createTestDarajaAdapter(client);

export const createTestInactiveDarajaAdapter = (
	client: Partial<DarajaClient>,
	registry: ProviderRegistry = createInactivePaymentRegistry(),
): DarajaAdapter =>
	createInactiveDarajaAdapter(
		() => registry.refusal(DARAJA_PROVIDER_ID, "operator"),
		createFakeDarajaClient(client),
	);

export const createDarajaRegistry = (
	adapter: DarajaAdapter = createTestDarajaAdapter(),
): ProviderRegistry => new ProviderRegistry().register(adapter);

export const createPaybillRegistry = (businessShortCode: string) =>
	createDarajaRegistry(
		createTestDarajaAdapter(undefined, {
			...TEST_DARAJA_SETTINGS,
			collect: { ...TEST_DARAJA_SETTINGS.collect, businessShortCode },
		}),
	);

export const stubDarajaReversal = (
	registry: ProviderRegistry,
	reversalRequest: DarajaClient["reversalRequest"],
) => {
	const darajaAdapter = createTestDarajaAdapter({ reversalRequest });
	return vi
		.spyOn(registry, "adapter")
		.mockImplementation((id, testClockId) =>
			id === DARAJA_PROVIDER_ID
				? darajaAdapter
				: ProviderRegistry.prototype.adapter.call(registry, id, testClockId),
		);
};

export const createDarajaBreakers = (
	adapter: DarajaAdapter = createTestDarajaAdapter(),
): ProviderCircuitBreakers =>
	createProviderCircuitBreakers(createDarajaRegistry(adapter));

export const createPassThroughBreakers = (): ProviderCircuitBreakers =>
	createProviderCircuitBreakers();

export const darajaBreaker = (
	breakers: ProviderCircuitBreakers,
): CircuitBreaker =>
	breakers.providers.calls(DARAJA_PROVIDER_ID).breaker(DARAJA_NETWORK_ID);

export const shutdownBreakers = (breakers: ProviderCircuitBreakers): void => {
	breakers.providers.shutdown();
	breakers.webhook.shutdown();
};

export const fakeDarajaBreaker = (
	guard: <T>(run: (signal: AbortSignal) => Promise<T>) => Promise<T>,
) => ({
	providers: {
		has: () => true,
		calls: () => ({
			callThroughBreaker: <T>(
				_network: string,
				_method: string,
				run: (signal: AbortSignal) => Promise<T>,
			) => guard(run),
		}),
	},
});
