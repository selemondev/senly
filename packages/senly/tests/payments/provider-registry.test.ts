import { API_ERROR_GUIDANCE, type ApiError } from "@senly/errors";
import { PaymentProviders } from "@senly/shared";
import { describe, expect, test, vi } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { createProviderCircuitBreakers } from "@/core/circuit-breaker";
import type { PaymentProviderAdapter } from "@/core/payments/contract";
import { initiateProviderPayment } from "@/core/payments/initiate-provider-payment";
import type {
	InboundRoute,
	PaymentProvider,
	ServedNetwork,
} from "@/core/payments/provider-registry";
import {
	ProviderCapability,
	ProviderRegistrationError,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { createDarajaProvider } from "@/core/payments/providers/daraja-provider";
import { activate } from "@/core/providers/activation";
import { PROVIDER_CATALOG } from "@/core/providers/catalog";
import { createDarajaClient } from "@/core/providers/daraja/client";
import { refuseDarajaRequests } from "@/core/providers/daraja/inactive-client";
import { classifyProviderInitiationFailure } from "@/core/providers/daraja/initiation-outcome";
import type { EnvSnapshot } from "@/core/providers/types";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { InternalQueues } from "@/core/types/queues.interface";

const PUSH_CAPABILITIES = [
	ProviderCapability.INITIATE_PUSH,
	ProviderCapability.QUERY_STATUS,
	ProviderCapability.REGISTER_CALLBACKS,
];

const fakeProvider = (
	id: string,
	capabilities: ProviderCapability[],
	served: {
		networks?: readonly ServedNetwork[];
		routes?: readonly InboundRoute[];
	} = {},
): PaymentProvider => {
	const set = new Set(capabilities);
	return {
		id: id as PaymentProvider["id"],
		networks: served.networks ?? [],
		routes: served.routes ?? [],
		capabilities: () => capabilities,
		supports: (capability) => set.has(capability),
		initiate: async () => {},
	};
};

const fakeAdapter = (
	id: string,
	networks: readonly ServedNetwork[],
	ports: {
		send?: boolean;
		query?: boolean;
		observe?: boolean;
		routes?: readonly InboundRoute[];
	},
): PaymentProviderAdapter =>
	({
		id,
		describe: () => ({ networks }),
		collect: {
			...(ports.send ? { send: async () => ({}) } : {}),
			...(ports.query ? { query: async () => ({}) } : {}),
		},
		...(ports.routes ? { inbound: { routes: ports.routes } } : {}),
		...(ports.observe ? { observe: {} } : {}),
	}) as unknown as PaymentProviderAdapter;

const callback = (path: string): InboundRoute => ({
	name: path,
	method: "POST",
	path,
});

const registrationCode = (register: () => unknown): string | null => {
	try {
		register();
		return null;
	} catch (error) {
		if (!(error instanceof ProviderRegistrationError)) throw error;
		return error.code;
	}
};

const mpesaReport = (env: Record<string, string>) =>
	activate({
		catalog: PROVIDER_CATALOG,
		env: { NODE_ENV: "test", ...env } as EnvSnapshot,
		baseURL: null,
		storedMode: null,
		peers: {},
		pins: {},
	});

const MPESA_COLLECT = {
	DARAJA_CONSUMER_KEY: "ck_acme_7f3a",
	DARAJA_CONSUMER_SECRET: "cs_acme_91bd",
	DARAJA_BUSINESS_SHORT_CODE: "600123",
	DARAJA_PASS_KEY: "pk_acme_c42e",
};

const captureQueues = () => {
	const added: Array<{ name: string; data: unknown }> = [];
	const queues = {
		payment: {
			add: async (name: string, data: unknown) => {
				added.push({ name, data });
				return { id: "job_1" };
			},
		},
	} as unknown as InternalQueues;
	return { queues, added };
};

const intent = (
	overrides: Partial<PaymentIntentResponse> = {},
): PaymentIntentResponse =>
	({
		id: "pi_1",
		provider: PaymentProviders.DARAJA,
		phone_number: "+254700000000",
		amount: 1000,
		currency: "KES",
		description: "Test payment",
		invoice_id: null,
		subscription_id: null,
		...overrides,
	}) as PaymentIntentResponse;

describe("ProviderRegistry", () => {
	test("registers and resolves a provider", () => {
		const daraja = fakeProvider(PaymentProviders.DARAJA, [
			ProviderCapability.INITIATE_PUSH,
		]);
		const registry = new ProviderRegistry().register(daraja);

		expect(registry.has(PaymentProviders.DARAJA)).toBe(true);
		expect(registry.resolve(PaymentProviders.DARAJA)).toBe(daraja);
		expect(registry.list()).toEqual([daraja]);
	});

	test("resolve throws PAYMENT_PROVIDER_NOT_SUPPORTED for an unknown provider", () => {
		const registry = new ProviderRegistry();

		expect(() => registry.resolve("STRIPE" as PaymentProvider["id"])).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_PROVIDER_NOT_SUPPORTED" }),
		);
	});

	test("assertSupports gates on capability", () => {
		const daraja = fakeProvider(PaymentProviders.DARAJA, [
			ProviderCapability.INITIATE_PUSH,
		]);
		const registry = new ProviderRegistry().register(daraja);

		expect(
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.INITIATE_PUSH,
			),
		).toBe(daraja);
		expect(() =>
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.REVERSE,
			),
		).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED" }),
		);
	});

	test("registers today's Daraja provider", () => {
		const registry = new ProviderRegistry().register(
			createDarajaProvider(createDarajaClient()),
		);

		expect(registry.has(PaymentProviders.DARAJA)).toBe(true);
	});
});

describe("ProviderRegistry registration asserts", () => {
	test.each([
		[
			"a PUSH_PROMPT network without collect.query",
			fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
				send: true,
				routes: [callback("/acme/callback")],
			}),
		],
		[
			"a PUSH_PROMPT network without inbound",
			fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
				send: true,
				query: true,
			}),
		],
		[
			"a PAYER_TRANSFER network without observe",
			fakeAdapter("ACME", [{ id: "acme-usdc", flow: "PAYER_TRANSFER" }], {}),
		],
		[
			"a PUSH_PROMPT network without collect.send",
			fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
				query: true,
				routes: [callback("/acme/callback")],
			}),
		],
	])("refuses %s", (_name, adapter) => {
		expect(
			registrationCode(() => new ProviderRegistry().registerAdapter(adapter)),
		).toBe("FLOW_PORT_MISSING");
	});

	test("refuses a legacy provider whose capabilities miss a port its flow needs", () => {
		const provider = fakeProvider(
			PaymentProviders.DARAJA,
			[ProviderCapability.INITIATE_PUSH, ProviderCapability.REGISTER_CALLBACKS],
			{ networks: [{ id: "mpesa", flow: "PUSH_PROMPT" }] },
		);

		expect(
			registrationCode(() => new ProviderRegistry().register(provider)),
		).toBe("FLOW_PORT_MISSING");
	});

	test("refuses a second adapter that declares the same network id", () => {
		const registry = new ProviderRegistry().registerAdapter(
			fakeAdapter("EVM", [{ id: "base", flow: "PAYER_TRANSFER" }], {
				observe: true,
			}),
		);

		expect(
			registrationCode(() =>
				registry.registerAdapter(
					fakeAdapter("TRON", [{ id: "base", flow: "PAYER_TRANSFER" }], {
						observe: true,
					}),
				),
			),
		).toBe("NETWORK_ID_DUPLICATE");
	});

	test("refuses an inbound route whose method and path another provider serves", () => {
		const registry = new ProviderRegistry().register(
			createDarajaProvider(createDarajaClient()),
		);

		expect(
			registrationCode(() =>
				registry.registerAdapter(
					fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
						send: true,
						query: true,
						routes: [callback("/payment_intents/callback")],
					}),
				),
			),
		).toBe("INBOUND_ROUTE_DUPLICATE");
	});

	test("refuses a provider id that is already registered", () => {
		const registry = new ProviderRegistry().register(
			fakeProvider(PaymentProviders.DARAJA, []),
		);

		expect(
			registrationCode(() =>
				registry.register(fakeProvider(PaymentProviders.DARAJA, [])),
			),
		).toBe("PROVIDER_ID_DUPLICATE");
	});

	test("registers two adapters with distinct networks and routes", () => {
		const registry = new ProviderRegistry()
			.register(createDarajaProvider(createDarajaClient()))
			.registerAdapter(
				fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
					send: true,
					query: true,
					routes: [callback("/acme/callback")],
				}),
			);

		expect(registry.adapter("ACME").id).toBe("ACME");
	});

	test("refuses Daraja when the activation report marks M-PESA inactive", () => {
		const registry = new ProviderRegistry(mpesaReport({}));

		expect(
			registrationCode(() =>
				registry.register(createDarajaProvider(createDarajaClient())),
			),
		).toBe("PROVIDER_NOT_ACTIVE");
	});

	test("registers Daraja when the activation report marks M-PESA active", () => {
		const registry = new ProviderRegistry(mpesaReport(MPESA_COLLECT)).register(
			fakeProvider(PaymentProviders.DARAJA, PUSH_CAPABILITIES, {
				networks: [{ id: "mpesa", flow: "PUSH_PROMPT" }],
				routes: [callback("/payment_intents/callback")],
			}),
		);

		expect(() => registry.assertActive(PaymentProviders.DARAJA)).not.toThrow();
	});
});

describe("PAYMENT_METHOD_INACTIVE", () => {
	const refusalOf = (
		registry: ProviderRegistry,
		audience: "buyer" | "operator",
	): ApiError => {
		try {
			registry.assertActive(PaymentProviders.DARAJA, audience);
		} catch (error) {
			return error as ApiError;
		}
		throw new Error("expected assertActive to throw");
	};

	test("a buyer refusal carries the buyer message and no configuration detail", () => {
		const env = { ...MPESA_COLLECT, DARAJA_ENVIRONMENT: "staging-7f3a" };
		const error = refusalOf(new ProviderRegistry(mpesaReport(env)), "buyer");
		const body = JSON.stringify(errorResponse(error, "req_buyer").body);

		expect(error.context).toEqual({ provider: "mpesa" });
		expect(error.guidance).toBeUndefined();
		expect(JSON.parse(body).error).toMatchObject({
			code: "PAYMENT_METHOD_INACTIVE",
			message:
				"This payment method is not available for this merchant right now. Another method can be chosen.",
			action: API_ERROR_GUIDANCE.PAYMENT_METHOD_INACTIVE?.action,
		});
		for (const detail of [
			"DARAJA_",
			"SENLY_URL",
			"missing_variable",
			"invalid_variable",
			"MPESA_ENVIRONMENT_UNKNOWN",
			"staging-7f3a",
		]) {
			expect(body).not.toContain(detail);
		}
	});

	test("an operator refusal names each missing variable of an unset network", () => {
		const error = refusalOf(new ProviderRegistry(mpesaReport({})), "operator");

		expect(error.errorCode).toBe("PAYMENT_METHOD_INACTIVE");
		expect(error.statusCode).toBe(400);
		expect(error.context).toEqual({
			provider: "mpesa",
			networks: [
				{
					id: "mpesa",
					state: "unset",
					reasons: [
						{ kind: "missing_variable", variable: "DARAJA_CONSUMER_KEY" },
						{ kind: "missing_variable", variable: "DARAJA_CONSUMER_SECRET" },
						{
							kind: "missing_variable",
							variable: "DARAJA_BUSINESS_SHORT_CODE",
						},
						{ kind: "missing_variable", variable: "DARAJA_PASS_KEY" },
					],
				},
			],
		});
		expect(error.guidance?.action).toBe(
			"M-PESA is inactive on this server: missing_variable DARAJA_CONSUMER_KEY | missing_variable DARAJA_CONSUMER_SECRET | missing_variable DARAJA_BUSINESS_SHORT_CODE | missing_variable DARAJA_PASS_KEY. Set or fix each named setting, then restart the server.",
		);
		expect(error.guidance?.agent).toMatchObject({
			retry: "none",
			needs_customer: true,
		});
	});

	test("an operator refusal names the reason code, variable and fix and never a value", () => {
		const env = { ...MPESA_COLLECT, DARAJA_ENVIRONMENT: "staging-7f3a" };
		const error = refusalOf(new ProviderRegistry(mpesaReport(env)), "operator");
		const serialized = JSON.stringify({
			message: error.message,
			context: error.context,
			guidance: error.guidance,
		});

		expect(error.guidance?.action).toContain(
			"invalid_variable DARAJA_ENVIRONMENT (MPESA_ENVIRONMENT_UNKNOWN): Set DARAJA_ENVIRONMENT to sandbox or production, or remove it to follow NODE_ENV",
		);
		for (const value of Object.values(env)) {
			expect(serialized).not.toContain(value);
		}
	});

	test("initiateProviderPayment queues nothing for an inactive provider", async () => {
		const { queues, added } = captureQueues();

		await expect(
			initiateProviderPayment(
				new ProviderRegistry(mpesaReport({})),
				queues,
				intent(),
			),
		).rejects.toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
		expect(added).toHaveLength(0);
	});

	test("a test-clock provider serves only rows on a test clock while M-PESA is inactive", () => {
		const provider = createDarajaProvider(createDarajaClient());
		const registry = new ProviderRegistry(mpesaReport({})).registerTestClock(
			provider,
		);

		expect(registry.has(PaymentProviders.DARAJA)).toBe(false);
		expect(registry.has(PaymentProviders.DARAJA, "clock_1")).toBe(true);
		expect(
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.INITIATE_PUSH,
				"clock_1",
			),
		).toBe(provider);
		expect(() => registry.resolve(PaymentProviders.DARAJA)).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
		);
		expect(() =>
			registry.assertSupports(
				PaymentProviders.DARAJA,
				ProviderCapability.INITIATE_PUSH,
				"",
			),
		).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
		);
	});
});

describe("refuseDarajaRequests", () => {
	test("an inactive network refuses every send and makes no HTTP call", async () => {
		const fetch = vi.fn();
		const registry = new ProviderRegistry(mpesaReport({}));
		const client = refuseDarajaRequests(
			createDarajaClient({
				fetch: fetch as unknown as NonNullable<
					Parameters<typeof createDarajaClient>[0]
				>["fetch"],
			}),
			() => registry.refusal(PaymentProviders.DARAJA, "operator"),
		);
		const sends = [
			() =>
				client.stkPush({
					phone_number: "+254700000000",
					amount: 1000,
					account_reference: "INV-1",
					transaction_desc: "Invoice",
				}),
			() => client.stkQuery({ checkout_request_id: "ws_CO_1" }),
			() => client.reversalRequest({ transaction_id: "QKA1", amount: 1000 }),
			() =>
				client.b2cPayment({
					originator_conversation_id: "oc_1",
					phone_number: "+254700000000",
					amount: 1000,
					command_id: "BusinessPayment",
					remarks: "Refund",
				}),
			() => client.accountBalance({}),
			() => client.transactionStatusQuery({ transaction_id: "QKA1" }),
			() =>
				client.registerC2BUrls({
					response_type: "Completed",
					confirmation_url: "https://shop.example.co.ke/c",
					validation_url: "https://shop.example.co.ke/v",
				}),
			() => client.pullTransactions({ start_date: "", end_date: "" }),
			() =>
				client.simulateC2B({
					command_id: "CustomerPayBillOnline",
					amount: 1000,
					msisdn: "254700000000",
				}),
			() =>
				client.registerPullUrls({
					nominated_number: "254700000000",
					callback_url: "https://shop.example.co.ke/pull",
				}),
		] as const;

		for (const send of sends) {
			const error = await (send as () => Promise<unknown>)().catch(
				(cause: unknown) => cause,
			);
			expect(error).toMatchObject({
				errorCode: "PAYMENT_METHOD_INACTIVE",
				message: expect.stringContaining(
					"M-PESA is inactive on this server: missing_variable DARAJA_CONSUMER_KEY | ",
				),
			});
			expect(classifyProviderInitiationFailure(error).kind).toBe(
				"definitive_rejection",
			);
		}
		expect(sends).toHaveLength(10);
		expect(fetch).not.toHaveBeenCalled();
	});

	test("ten refused calls through the provider:daraja breaker leave it closed", async () => {
		const registry = new ProviderRegistry(mpesaReport({}));
		const client = refuseDarajaRequests(createDarajaClient(), () =>
			registry.refusal(PaymentProviders.DARAJA, "operator"),
		);
		const breakers = createProviderCircuitBreakers();

		for (let call = 0; call < 10; call += 1) {
			await expect(
				breakers.darajaFn.fire(() =>
					client.stkQuery({ checkout_request_id: "ws_CO_1" }),
				),
			).rejects.toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
		}
		const { opened, closed } = breakers.darajaFn;
		breakers.darajaFn.shutdown();
		breakers.webhook.shutdown();

		expect({ opened, closed }).toEqual({ opened: false, closed: true });
	});
});

describe("DarajaProvider.initiate", () => {
	test("enqueues a payment-initiation job with the intent's fields", async () => {
		const daraja = createDarajaProvider(createDarajaClient());
		const { queues, added } = captureQueues();

		await daraja.initiate({ queues }, intent());

		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
		const data = (added[0]!.data as { data: Record<string, unknown> }).data;
		expect(data.payment_intent_id).toBe("pi_1");
		expect(data.provider).toBe(PaymentProviders.DARAJA);
		expect(data).not.toHaveProperty("phone_number");
		expect(data.amount).toBe(1000);
	});
});

describe("initiateProviderPayment", () => {
	const registry = new ProviderRegistry().register(
		createDarajaProvider(createDarajaClient()),
	);

	test("routes a Daraja intent through the registry and enqueues it", async () => {
		const { queues, added } = captureQueues();
		await initiateProviderPayment(registry, queues, intent());
		expect(added).toHaveLength(1);
		expect(added[0]!.name).toBe(`payment:initiate:${PaymentProviders.DARAJA}`);
	});

	test("throws for an unregistered provider", async () => {
		const { queues } = captureQueues();
		await expect(
			initiateProviderPayment(
				registry,
				queues,
				intent({ provider: "STRIPE" as PaymentIntentResponse["provider"] }),
			),
		).rejects.toThrow(/not supported/);
	});
});
