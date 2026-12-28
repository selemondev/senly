import { createProviderRegistry, type PaymentProvider } from "@senly/provider";
import { daraja } from "@senly/provider/daraja";
import {
	createDarajaClient,
	type DarajaClientOptions,
} from "@senly/provider/daraja/client";
import type { DarajaClient } from "@senly/provider/daraja/contracts";
import {
	type DarajaSettings,
	PAYMENT_INTENT_CALLBACK_PATH,
	resolveDarajaPathUrl,
	SANDBOX_SHORT_CODE,
} from "@senly/provider/daraja/protocol";

import {
	createProviderCircuitBreakers,
	type ProviderCircuitBreakers,
} from "@/core/circuit-breaker";
import { PROVIDER_CALL_SETTINGS } from "@/core/circuit-breaker/provider-call-policy";
import { createPaymentRegistry } from "@/core/payments/provider-registry";
import { buildProviderCatalog } from "@/core/providers/catalog";
import { inspectConfigured } from "@/core/providers/configured";

export const DARAJA_BREAKER_RESET_MS =
	PROVIDER_CALL_SETTINGS.breaker.resetTimeout;
export const NO_CANCEL = { signal: new AbortController().signal };
const baseURL = "https://merchant.example/api/billing";
const initiator = {
	name: "test-initiator",
	securityCredential: "test-credential",
	password: undefined,
};

export const TEST_DARAJA_COLLECT_ONLY_SETTINGS: DarajaSettings = {
	environment: "sandbox",
	stkTarget: { transactionType: "paybill" },
	callbackSourceIps: ["203.0.113.8"],
	callbackTokenSecret: "test-callback-secret-unique-to-the-merchant",
	collect: {
		consumerKey: "test-consumer-key",
		consumerSecret: "test-consumer-secret",
		passKey: "test-pass-key",
		businessShortCode: SANDBOX_SHORT_CODE,
	},
};

export const TEST_DARAJA_SETTINGS: DarajaSettings = {
	...TEST_DARAJA_COLLECT_ONLY_SETTINGS,
	refund: { initiator },
	balance: { initiator },
	payout: {
		tokenApp: "primary",
		shortCode: SANDBOX_SHORT_CODE,
		consumerKey: TEST_DARAJA_COLLECT_ONLY_SETTINGS.collect.consumerKey,
		consumerSecret: TEST_DARAJA_COLLECT_ONLY_SETTINGS.collect.consumerSecret,
		initiator,
	},
};

export function darajaClientOptions(
	request: DarajaClientOptions["request"],
	publicBaseURL = () => baseURL,
): DarajaClientOptions {
	return {
		request,
		settings: () => TEST_DARAJA_SETTINGS,
		callbackURL: () =>
			resolveDarajaPathUrl(PAYMENT_INTENT_CALLBACK_PATH, publicBaseURL()),
		publicBaseURL,
		markRequestNotSent: () => {},
		now: () => new Date(),
	};
}

export const createFakeDarajaClient = (
	overrides: Partial<DarajaClient> = {},
): DarajaClient => ({
	...createDarajaClient(
		darajaClientOptions(async ({ path }) => {
			throw new Error("Unexpected Daraja request: " + path);
		}),
	),
	...overrides,
});

export function testDarajaProvider(
	values: Readonly<Record<string, string | undefined>>,
): PaymentProvider {
	const provider = daraja();
	const readEnv = (name: string) => values[name];
	return {
		...provider,
		inspect: () => provider.inspect(readEnv),
		connect: (input) => provider.connect({ ...input, readEnv }),
	};
}

export function darajaFixtureEnv() {
	const { collect, callbackTokenSecret, callbackSourceIps } =
		TEST_DARAJA_SETTINGS;
	return {
		DARAJA_CONSUMER_KEY: collect.consumerKey,
		DARAJA_CONSUMER_SECRET: collect.consumerSecret,
		DARAJA_BUSINESS_SHORT_CODE: collect.businessShortCode,
		DARAJA_PASS_KEY: collect.passKey,
		DARAJA_CALLBACK_TOKEN_SECRET: callbackTokenSecret,
		DARAJA_CALLBACK_SOURCE_IPS: callbackSourceIps.join(","),
		DARAJA_INITIATOR_NAME: initiator.name,
		DARAJA_SECURITY_CREDENTIAL: initiator.securityCredential,
	};
}

export async function darajaRegistryFactory(
	values: Readonly<Record<string, string | undefined>> = darajaFixtureEnv(),
) {
	const { input, report } = inspectConfigured({
		providers: { daraja: testDarajaProvider(values) },
		mode: "test",
		baseURL,
	});
	const registry = await createProviderRegistry({
		providers: input.providers,
		mode: input.mode,
		baseURL,
	});
	return () =>
		createPaymentRegistry(
			{ registry, report },
			input.providers,
			buildProviderCatalog(input),
		);
}

export async function createDarajaRegistry(
	values?: Readonly<Record<string, string | undefined>>,
) {
	const create = await darajaRegistryFactory(values);
	return create();
}

export const createPaybillRegistry = (businessShortCode: string) =>
	createDarajaRegistry({
		...darajaFixtureEnv(),
		DARAJA_BUSINESS_SHORT_CODE: businessShortCode,
		DARAJA_C2B_ENABLED: "true",
	});

export const createPassThroughBreakers = (): ProviderCircuitBreakers =>
	createProviderCircuitBreakers();

export const shutdownBreakers = (breakers: ProviderCircuitBreakers): void => {
	breakers.providers.shutdown();
	breakers.webhook.shutdown();
};
