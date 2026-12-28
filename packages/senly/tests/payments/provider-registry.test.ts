import { API_ERROR_GUIDANCE, ApiError } from "@senly/errors";
import { PROVIDER_CATALOG } from "@senly/provider/catalog";
import { describe, expect, test, vi } from "vitest";

import { errorResponse } from "@/core/api/error-response";
import { resolveConfirm } from "@/core/payments/attempts/resolve-confirm";
import { enqueueAttemptSend } from "@/core/payments/attempts/send-attempt";
import type {
	InboundRoute,
	PaymentProviderAdapter,
	ProviderNetwork,
} from "@/core/payments/contract";
import {
	ProviderRegistrationError,
	ProviderRegistry,
} from "@/core/payments/provider-registry";
import { activate } from "@/core/providers/activation";
import type { PaymentIntentResponse } from "@/core/schemas";
import type { PaymentAttemptRecord } from "@/core/types/context";
import type {
	InternalQueues,
	PaymentJobData,
} from "@/core/types/queues.interface";
import { createDarajaRegistry, darajaFixtureEnv } from "@/test-support/daraja";
import { createInactivePaymentRegistry } from "@/test-support/inactive-payment-registry";
import {
	createTestPaymentRegistry,
	routeProbe,
} from "@/test-support/payment-registry";

const phoneRoute = () => routeProbe("POST", "/payment_intents/callback");
const payoutRegistry = () =>
	createDarajaRegistry({
		...darajaFixtureEnv(),
		DARAJA_B2C_INITIATOR_NAME: "sender",
		DARAJA_B2C_SECURITY_CREDENTIAL: "test-credential",
	});
type ServedNetwork = Pick<ProviderNetwork, "id" | "flow">;

interface FakeCollectPort {
	send?: () => Promise<Record<string, never>>;
	query?: () => Promise<Record<string, never>>;
}

interface FakeAdapterStub {
	id: string;
	describe: () => {
		networks: Array<ServedNetwork & { assets: Array<{ unit: string }> }>;
	};
	collect: FakeCollectPort;
	inbound: { routes: Record<string, InboundRoute> } | undefined;
	observe?: Record<string, never>;
}

const fakeAdapter = (
	id: string,
	networks: readonly ServedNetwork[],
	ports: {
		send?: boolean;
		query?: boolean;
		observe?: boolean;
		routes?: readonly InboundRoute[];
	},
): PaymentProviderAdapter => {
	const collect: FakeCollectPort = {};
	if (ports.send) collect.send = async () => ({});
	if (ports.query) collect.query = async () => ({});
	const adapter: FakeAdapterStub = {
		id,
		describe: () => ({
			networks: networks.map((network) => ({
				...network,
				assets: [{ unit: "KES" }],
			})),
		}),
		collect,
		inbound: ports.routes
			? {
					routes: Object.fromEntries(
						ports.routes.map((route) => [route.path, route]),
					),
				}
			: undefined,
	};
	if (ports.observe) adapter.observe = {};
	// SAFETY: ProviderRegistry only inspects id, describe(), and port presence during registration tests.
	return adapter as never;
};

const callback = (path: string, network = "acme"): InboundRoute => ({
	method: "POST",
	path,
	network,
	handle: async () => ({ kind: "ignored", reason: "duplicate" }),
});

const registrationCode = (register: () => void): string | null => {
	try {
		register();
		return null;
	} catch (error) {
		if (!(error instanceof ProviderRegistrationError)) throw error;
		return error.code;
	}
};

const darajaReport = (env: Record<string, string>) =>
	activate({
		catalog: PROVIDER_CATALOG,
		env: { NODE_ENV: "test", ...env },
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
	const added: Array<{ name: string; data: PaymentJobData }> = [];
	// SAFETY: enqueueAttemptSend only calls queues.payment.add on InternalQueues.
	const queues: InternalQueues = {
		payment: {
			add: async (name: string, data: PaymentJobData) => {
				added.push({ name, data });
				return { id: "job_1" };
			},
		},
	} as never;
	return { queues, added };
};

const intent = (
	overrides: Partial<PaymentIntentResponse> = {},
): PaymentIntentResponse => {
	// SAFETY: resolveConfirm and enqueueAttemptSend only read these intent fields.
	return {
		id: "pi_1",
		provider: "daraja",
		phone_number: "+254700000000",
		amount: 1000,
		currency: "KES",
		description: "Test payment",
		invoice_id: null,
		subscription_id: null,
		...overrides,
	} as PaymentIntentResponse;
};

// SAFETY: the round lookup reads only id, flow and raw from an attempt.
const confirmedAttempt = {
	id: "pat_first",
	flow: "PUSH_PROMPT",
	raw: {},
} as PaymentAttemptRecord;

const attemptReader = {
	listPaymentAttemptsForIntent: async () => [confirmedAttempt],
	lockPaymentAttemptsForIntent: async () => [confirmedAttempt],
	findPaymentIntentLatestAttemptId: async () => confirmedAttempt.id,
};

const sending = (paymentRegistry: ProviderRegistry) => ({
	paymentRegistry,
	internalAdapter: attemptReader,
});

const send = async (
	paymentRegistry: ProviderRegistry,
	queues: InternalQueues,
	paymentIntent: PaymentIntentResponse,
	provider = "daraja",
	phone = "254712345678",
) => {
	const context = sending(paymentRegistry);
	const route = await resolveConfirm(context, {
		intent: { ...paymentIntent, id: null },
		paymentMethod: {
			provider,
			phone,
		},
	});
	await enqueueAttemptSend(context, queues, route, paymentIntent);
};

describe("ProviderRegistry", () => {
	test("a simulator can pay a test clock customer without exposing a live payout port", () => {
		const twin = phoneRoute();
		const registry = new ProviderRegistry().registerTwin(twin);
		expect(registry.accountBalanceApps()).toBeNull();
		expect(registry.customerPayout({ testClock: false })).toBeNull();
		expect(registry.customerPayout({ testClock: true })).toMatchObject({
			provider: twin.id,
			currency: "KES",
			step: 100,
			min: 100,
			max: 25000000,
		});
		expect(
			registry.customerPayout({ testClock: true, provider: "other" }),
		).toBeNull();
	});
	test("a configured phone payout reports the adapter's minor unit bounds", async () => {
		const registry = await payoutRegistry();
		try {
			expect(registry.accountBalanceApps()).toMatchObject({
				provider: "daraja",
				payout: "daraja",
			});
			expect(registry.customerPayout({ testClock: false })).toEqual({
				provider: "daraja",
				currency: "KES",
				min: 100,
				max: 25000000,
				step: 100,
			});
			expect(
				createTestPaymentRegistry().customerPayout({ testClock: false }),
			).toBeNull();
		} finally {
			registry.shutdown();
			await registry.configured?.shutdown();
		}
	});
	test("a test clock cannot use a regular payout adapter when the simulator is unavailable", async () => {
		const registry = await payoutRegistry();
		try {
			expect(registry.customerPayout({ testClock: false })).not.toBeNull();
			expect(registry.customerPayout({ testClock: true })).toBeNull();
		} finally {
			registry.shutdown();
			await registry.configured?.shutdown();
		}
	});
	test("a retired adapter cannot accept new payouts", () => {
		const registry = new ProviderRegistry().registerRetired(phoneRoute());
		expect(registry.customerPayout({ testClock: false })).toBeNull();
	});

	test("registers and resolves a provider", () => {
		const daraja = fakeAdapter("daraja", [], { send: true });
		const registry = new ProviderRegistry().register(daraja);

		expect(registry.has("daraja")).toBe(true);
		expect(registry.adapter("daraja")).toBe(daraja);
		expect(registry.ids()).toEqual(["daraja"]);
	});

	test("adapter throws PAYMENT_PROVIDER_NOT_SUPPORTED for an unknown provider", () => {
		const registry = new ProviderRegistry();

		expect(() => registry.adapter("STRIPE")).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_PROVIDER_NOT_SUPPORTED" }),
		);
	});

	test("assertSupports gates on port", () => {
		const daraja = fakeAdapter("daraja", [], { send: true });
		const registry = new ProviderRegistry().register(daraja);

		expect(registry.assertSupports("daraja", "collect.send")).toBe(daraja);
		expect(() => registry.assertSupports("daraja", "observe")).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_CAPABILITY_UNSUPPORTED" }),
		);
	});

	test("registers the M-PESA prompt and its callback", () => {
		const registry = createTestPaymentRegistry();
		expect(
			registry.configured?.callbacks.find((route) => route.name === "stk")
				?.registration,
		).toBe("daraja");

		expect(registry.has("daraja")).toBe(true);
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
			registrationCode(() => new ProviderRegistry().register(adapter)),
		).toBe("FLOW_PORT_MISSING");
	});

	test("refuses an M-PESA adapter whose ports miss one its flow needs", () => {
		const adapter = fakeAdapter(
			"daraja",
			[{ id: "mpesa", flow: "PUSH_PROMPT" }],
			{ send: true, routes: [callback("/payment_intents/callback", "mpesa")] },
		);

		expect(
			registrationCode(() => new ProviderRegistry().register(adapter)),
		).toBe("FLOW_PORT_MISSING");
	});

	test("refuses a second adapter that declares the same network id", () => {
		const registry = new ProviderRegistry().register(
			fakeAdapter("EVM", [{ id: "base", flow: "PAYER_TRANSFER" }], {
				observe: true,
			}),
		);

		expect(
			registrationCode(() =>
				registry.register(
					fakeAdapter("TRON", [{ id: "base", flow: "PAYER_TRANSFER" }], {
						observe: true,
					}),
				),
			),
		).toBe("NETWORK_ID_DUPLICATE");
	});

	test("refuses an inbound route whose method and path another provider serves", () => {
		const registry = new ProviderRegistry().register(phoneRoute());

		expect(
			registrationCode(() =>
				registry.register(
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
			fakeAdapter("daraja", [], {}),
		);

		expect(
			registrationCode(() => registry.register(fakeAdapter("daraja", [], {}))),
		).toBe("PROVIDER_ID_DUPLICATE");
	});

	test("refuses an inbound route whose network the adapter does not describe", () => {
		expect(
			registrationCode(() =>
				new ProviderRegistry().register(
					fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
						send: true,
						query: true,
						routes: [callback("/acme/callback", "acme-usdc")],
					}),
				),
			),
		).toBe("INBOUND_ROUTE_CURRENCY_UNKNOWN");
	});

	test("registers two adapters with distinct networks and routes", () => {
		const registry = new ProviderRegistry().register(phoneRoute()).register(
			fakeAdapter("ACME", [{ id: "acme", flow: "PUSH_PROMPT" }], {
				send: true,
				query: true,
				routes: [callback("/acme/callback")],
			}),
		);

		expect(registry.adapter("ACME").id).toBe("ACME");
	});

	test("refuses Daraja when the activation report marks M-PESA inactive", () => {
		const registry = new ProviderRegistry(darajaReport({}));

		expect(registrationCode(() => registry.register(phoneRoute()))).toBe(
			"PROVIDER_NOT_ACTIVE",
		);
	});

	test("registers Daraja when the activation report marks M-PESA active", () => {
		const registry = new ProviderRegistry(darajaReport(MPESA_COLLECT)).register(
			fakeAdapter("daraja", [{ id: "mpesa", flow: "PUSH_PROMPT" }], {
				send: true,
				query: true,
				routes: [callback("/payment_intents/callback", "mpesa")],
			}),
		);

		expect(() => registry.assertActive("daraja")).not.toThrow();
	});
});

describe("PAYMENT_METHOD_INACTIVE", () => {
	const refusalOf = (
		registry: ProviderRegistry,
		audience: "buyer" | "operator",
	): ApiError => {
		try {
			registry.assertActive("daraja", audience);
		} catch (error) {
			if (!(error instanceof ApiError)) throw error;
			return error;
		}
		throw new Error("expected assertActive to throw");
	};

	test("a buyer refusal carries the buyer message and no configuration detail", () => {
		const env = { ...MPESA_COLLECT, DARAJA_ENVIRONMENT: "staging-7f3a" };
		const error = refusalOf(new ProviderRegistry(darajaReport(env)), "buyer");
		const body = JSON.stringify(errorResponse(error, "req_buyer").body);

		expect(error.context).toEqual({ provider: "daraja" });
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
			"DARAJA_ENVIRONMENT_UNKNOWN",
			"staging-7f3a",
		]) {
			expect(body).not.toContain(detail);
		}
	});

	test("an operator refusal names each missing variable of an unset network", () => {
		const error = refusalOf(new ProviderRegistry(darajaReport({})), "operator");

		expect(error.errorCode).toBe("PAYMENT_METHOD_INACTIVE");
		expect(error.statusCode).toBe(400);
		expect(error.context).toEqual({
			provider: "daraja",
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
		const error = refusalOf(
			new ProviderRegistry(darajaReport(env)),
			"operator",
		);
		const serialized = JSON.stringify({
			message: error.message,
			context: error.context,
			guidance: error.guidance,
		});

		expect(error.guidance?.action).toContain(
			"invalid_variable DARAJA_ENVIRONMENT (DARAJA_ENVIRONMENT_UNKNOWN): Set DARAJA_ENVIRONMENT to sandbox or production, or remove it to follow NODE_ENV",
		);
		for (const value of Object.values(env)) {
			expect(serialized).not.toContain(value);
		}
	});

	test("a confirm for an inactive provider is refused and queues nothing", async () => {
		const { queues, added } = captureQueues();

		await expect(
			send(new ProviderRegistry(darajaReport({})), queues, intent()),
		).rejects.toMatchObject({ errorCode: "PAYMENT_METHOD_INACTIVE" });
		expect(added).toHaveLength(0);
	});

	test("a test-clock adapter serves only rows on a test clock while M-PESA is inactive", () => {
		const adapter = phoneRoute();
		const registry = new ProviderRegistry(darajaReport({})).registerTwin(
			adapter,
		);

		expect(registry.has("daraja")).toBe(false);
		expect(registry.has("daraja", "clock_1")).toBe(true);
		expect(registry.assertSupports("daraja", "collect.send", "clock_1")).toBe(
			adapter,
		);
		expect(() => registry.adapter("daraja")).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
		);
		expect(() => registry.assertSupports("daraja", "collect.send", "")).toThrow(
			expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
		);
	});
});

describe("inactive payment provider", () => {
	test("an inactive provider exposes no operations and makes no HTTP call", async () => {
		const fetch = vi.fn(async () => {
			throw new Error("Unexpected HTTP call");
		});
		vi.stubGlobal("fetch", fetch);
		try {
			const registry = createInactivePaymentRegistry();
			const configured = registry.configured;
			if (!configured) throw new Error("Expected inactive provider registry");
			expect(
				configured.payments.options({
					money: { currency: "KES", amount: 1000 },
					sessionId: "session",
				}),
			).toEqual([]);
			expect(
				configured.payments.payoutOptions({ currency: "KES", amount: 1000 }),
			).toEqual([]);
			expect(configured.refundSources).toEqual([]);
			expect(configured.balanceSources).toEqual([]);
			expect(configured.callbacks).toEqual([]);
			expect(registry.inboundAdapterForPort("collect")).toBeNull();
			expect(registry.inboundAdapterForPort("payout")).toBeNull();
			for (const port of [
				"collect.send",
				"collect.query",
				"inbound",
				"observe",
				"authorization",
			] as const) {
				expect(() => registry.assertSupports("daraja", port)).toThrow(
					expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
				);
			}
			expect(fetch).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
	test("ten inactive requests never touch the provider circuit breaker", () => {
		const registry = createInactivePaymentRegistry();
		const createCalls = vi.spyOn(registry, "callsFor");
		try {
			for (let call = 0; call < 10; call++) {
				expect(() => registry.calls("daraja")).toThrow(
					expect.objectContaining({ errorCode: "PAYMENT_METHOD_INACTIVE" }),
				);
			}
			expect(createCalls).not.toHaveBeenCalled();
		} finally {
			createCalls.mockRestore();
		}
	});
});

describe("payment start", () => {
	test("enqueues a payment-initiation job keyed by the confirm's first push attempt", async () => {
		const { queues, added } = captureQueues();

		await send(createTestPaymentRegistry(), queues, intent());

		expect(added).toHaveLength(1);
		const first = added[0]!;
		expect(first.name).toBe("payment:attempt_send");
		expect(first.data.type).toBe("attempt_send");
		if (first.data.type !== "attempt_send") {
			throw new Error("expected attempt_send job");
		}
		const data = first.data.data;
		expect(data.payment_intent_id).toBe("pi_1");
		expect(data.attempt_id).toBe("pat_first");
		expect(data.network).toBe("mpesa");
		expect(data).not.toHaveProperty("phone_number");
	});

	test("refuses an unregistered provider", async () => {
		const { queues, added } = captureQueues();
		await expect(
			send(createTestPaymentRegistry(), queues, intent(), "STRIPE"),
		).rejects.toThrow(/not supported/);
		expect(added).toHaveLength(0);
	});
});

describe("clock provider lookup", () => {
	test("an active provider cannot serve clock lookups without an explicit twin", () => {
		const live = phoneRoute();
		const registry = new ProviderRegistry().register(live);
		expect(registry.has(live.id, "clock_1")).toBe(false);
		expect(() => registry.adapter(live.id, "clock_1")).toThrow(ApiError);
		expect(
			registry.inboundAdapterForPort("collect", { testClock: true }),
		).toBeNull();
		expect(registry.customerPayout({ testClock: true })).toBeNull();
		expect(registry.networkAccount(live.id, "mpesa", "clock_1")).toBeNull();
		expect(registry.timing(live.id, "clock_1")).toBeNull();
		expect(registry.adapter(live.id)).toBe(live);
	});
	test("active and simulated inbound routes may have the same provider id and path", () => {
		const live = phoneRoute();
		const twin = phoneRoute();
		const registry = new ProviderRegistry().register(live).registerTwin(twin);
		expect(registry.inboundAdapterForPort("collect", { testClock: true })).toBe(
			twin,
		);
		expect(registry.inboundAdapterForPort("collect")).toBe(live);
		expect(registry.assertSupports(live.id, "collect.send", "clock_1")).toBe(
			twin,
		);
		expect(registry.assertSupports(live.id, "collect.send")).toBe(live);
	});
	test("retired and watch-only accounts cannot be selected by a clock", () => {
		const retired = phoneRoute();
		const watched = phoneRoute();
		const registry = new ProviderRegistry()
			.registerRetired(retired)
			.registerWatchOnly(watched);
		expect(registry.networkAccount(retired.id, "mpesa", "clock_1")).toBeNull();
		expect(registry.timing(retired.id, "clock_1")).toBeNull();
		expect(registry.networkAccount(retired.id, "mpesa")).toBe(
			watched.describe().networks[0]?.accounts[0],
		);
		expect(registry.timing(retired.id)).toEqual(retired.describe().timing);
	});
});

test("one adapter instance cannot be both a simulator and an external provider", () => {
	const live = phoneRoute();
	expect(() =>
		new ProviderRegistry().register(live).registerTwin(live),
	).toThrow(ProviderRegistrationError);
	expect(() =>
		new ProviderRegistry().registerTwin(live).register(live),
	).toThrow(ProviderRegistrationError);
});
