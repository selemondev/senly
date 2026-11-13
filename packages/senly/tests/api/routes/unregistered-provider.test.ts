import { ApiError, EndpointError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createAgentAuthorizationPolicy,
	createAgentQuote,
	updateAgentAuthorizationPolicy,
} from "@/core/api/routes/agents/index";
import { createPaymentMethod } from "@/core/api/routes/payment-methods/index";
import { addPrefix } from "@/core/db/utils";
import type { PaymentProvider } from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { testProviderBase } from "@/test-support/provider-fixtures";

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const registered = (id: string): PaymentProvider => ({
	...testProviderBase(id),
	capabilities: () => [ProviderCapability.INITIATE_PUSH],
	supports: () => true,
	initiate: async () => {},
});

const AGENT_ID = addPrefix(
	"agent_identities",
	"01a13180-f046-7ed4-968b-28aff8815cfc",
);
const CUSTOMER_ID = addPrefix(
	"customers",
	"01a13180-f046-7ed4-968b-28aff8815cfd",
);
const PRICE_ID = addPrefix("prices", "01a13180-f046-7ed4-968b-28aff8815cff");
const POLICY_ID = addPrefix(
	"agent_authorization_policies",
	"01a13180-f046-7ed4-968b-28aff8815cfe",
);

const contextWith = (providers: string[]) =>
	({
		options: { version: DEFAULT_VERSION },
		version: DEFAULT_VERSION,
		requestId: "req_unregistered_provider",
		runtimeEvents: { emit: <T>(value: T) => value },
		plugins: [],
		pluginEvents: {},
		logger: {
			debug: () => {},
			info: () => {},
			warn: () => {},
			error: () => {},
		},
		paymentRegistry: providers.reduce(
			(registry, id) => registry.register(registered(id)),
			new ProviderRegistry(),
		),
		internalAdapter: {
			findCustomerById: async () => ({ id: CUSTOMER_ID, test_clock_id: null }),
			findAgentIdentityById: async () => ({ id: AGENT_ID, status: "ACTIVE" }),
			findAgentAuthorizationPolicyById: async () => ({
				id: POLICY_ID,
				agent_identity_id: AGENT_ID,
			}),
		} as unknown as InternalAdapter,
	}) as unknown as PaymentContext;

const rejection = async (operation: () => Promise<unknown>) => {
	try {
		await operation();
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		expect(cause).toBeInstanceOf(ApiError);
		return cause as ApiError;
	}
	throw new Error("Expected the call to be refused");
};

const call = (
	endpoint: unknown,
	context: PaymentContext,
	input: Record<string, unknown>,
) =>
	(endpoint as (input: Record<string, unknown>) => Promise<unknown>)({
		...input,
		context,
		request: new Request("https://merchant.example.com", { method: "POST" }),
	});

describe("routes refuse a provider that no plugin registered", () => {
	const context = contextWith([PaymentProviders.DARAJA]);

	test("payment method creation", async () => {
		const error = await rejection(() =>
			call(createPaymentMethod(rateLimiters), context, {
				body: {
					customer_id: CUSTOMER_ID,
					phone_number: "+254712345678",
					provider: "AIRTEL_MONEY",
				},
			}),
		);
		expect(error.errorCode).toBe("PAYMENT_PROVIDER_NOT_SUPPORTED");
	});

	test("authorization policy creation lists an unregistered provider", async () => {
		const error = await rejection(() =>
			call(createAgentAuthorizationPolicy(rateLimiters), context, {
				body: {
					agent_identity_id: AGENT_ID,
					name: "Policy",
					currency: "KES",
					max_amount: 100_000,
					allowed_providers: [PaymentProviders.DARAJA, "AIRTEL_MONEY"],
				},
			}),
		);
		expect(error.errorCode).toBe("PAYMENT_PROVIDER_NOT_SUPPORTED");
	});

	test("authorization policy update lists an unregistered provider", async () => {
		const error = await rejection(() =>
			call(updateAgentAuthorizationPolicy(rateLimiters), context, {
				params: { id: POLICY_ID },
				body: { allowed_providers: ["AIRTEL_MONEY"] },
			}),
		);
		expect(error.errorCode).toBe("PAYMENT_PROVIDER_NOT_SUPPORTED");
	});

	test("agent quote creation names an unregistered provider", async () => {
		const error = await rejection(() =>
			call(createAgentQuote(rateLimiters), context, {
				body: {
					agent_identity_id: AGENT_ID,
					authorization_policy_id: POLICY_ID,
					customer_id: CUSTOMER_ID,
					provider: "AIRTEL_MONEY",
					line_items: [{ price_id: PRICE_ID, quantity: 1 }],
				},
			}),
		);
		expect(error.errorCode).toBe("PAYMENT_PROVIDER_NOT_SUPPORTED");
	});
});
