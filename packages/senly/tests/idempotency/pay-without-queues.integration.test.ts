import { ApiError, EndpointError } from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
} from "@senly/shared";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createCheckoutSession,
	payCheckoutSessionByPublicToken,
} from "@/core/api/routes/checkout-sessions/index";
import { payInvoice } from "@/core/api/routes/invoices/index";
import { initiatePaymentByToken } from "@/core/api/routes/pay";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import {
	createInactivePaymentRegistry,
	inactiveRefusal,
} from "@/test-support/inactive-payment-registry";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
import { installCatalog } from "@/test-support/provider-scope";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const skip = integrationUnavailableReason() ?? redisUnavailableReason();

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

const payInvoiceEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return payInvoice(rateLimiters) as DirectEndpoint;
};

const initiatePaymentEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return initiatePaymentByToken(rateLimiters) as DirectEndpoint;
};

const createCheckoutSessionEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return createCheckoutSession(rateLimiters) as DirectEndpoint;
};

const payCheckoutSessionEndpoint = (): DirectEndpoint => {
	// SAFETY: better-call endpoints are callable directly with an input object.
	return payCheckoutSessionByPublicToken(rateLimiters) as DirectEndpoint;
};

interface Outcome {
	status: number;
	code: string | null;
}

interface ApiJsonBody {
	id?: string;
	error?: { code?: string };
}

const call = async (
	endpoint: DirectEndpoint,
	input: DirectEndpointInput,
	key: string | null = null,
): Promise<Outcome & { json: ApiJsonBody }> => {
	try {
		const rawResponse = await endpoint({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: key === null ? {} : { "idempotency-key": key },
			}),
			asResponse: true,
		});
		if (!(rawResponse instanceof Response)) {
			throw new Error("expected Response when asResponse is true");
		}
		// SAFETY: payment and checkout endpoints return a JSON object body.
		const json = (await rawResponse.json()) as ApiJsonBody;
		return {
			status: rawResponse.status,
			code: rawResponse.ok ? null : (json.error?.code ?? null),
			json,
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				status: Number(cause.statusCode),
				code: cause.errorCode,
				json: {},
			};
		}
		throw error;
	}
};

describe.skipIf(skip !== null)(
	"payment routes without background queues (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let withQueues: PaymentContext;
		let withoutQueues: PaymentContext;
		let allowanceCalls = 0;

		let restoreCatalog: () => void;
		beforeAll(async () => {
			restoreCatalog = installCatalog({
				providers: { daraja: daraja() },
				transfers: [],
				mode: "test",
			});
			const registry = createTestPaymentRegistry();
			[kit, redis] = await Promise.all([
				createTestDatabase(undefined, () => registry),
				createTestRedis(),
			]);
			queues = createQueues({
				connection: redis.connection,
				prefix: `pay-without-queues-${process.pid}`,
			});
			withQueues = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: "2026-11-26",
					redis: {
						consumeAll: async (limits) => {
							allowanceCalls += 1;
							return limits.map(() => ({ admitted: true, reset: 0 }));
						},
					},
				},
				version: "2026-11-26",
				appName: "test",
				secret: "test-instance-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				paymentRegistry: registry,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "pay-without-queues-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
					logWarning: () => {},
				},
			});
			withoutQueues = { ...withQueues, internalQueues: undefined };
		}, 180_000);

		afterAll(async () => {
			restoreCatalog();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			allowanceCalls = 0;
		});

		let seq = 0;
		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `pay-queues-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const intentRows = async (column: string, id: string) => {
			const { rows } = await kit.pool.query<{ n: number }>(
				`select count(*)::int as n from payment_intents where ${column} = $1`,
				[stripPrefix(id)],
			);
			return rows[0]?.n ?? 0;
		};

		const seedOpenInvoice = async (unitAmount = 30_000) => {
			const customer = await seedCustomer();
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254711111111" },
				provider: "daraja",
			});
			const draft = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: draft.id,
				description: "Consulting",
				quantity: 1,
				unit_amount: unitAmount,
				currency: Currency.KES,
			});
			const invoice = (await kit.internalAdapter.finalizeInvoice(draft.id))!;
			return { customer, method, invoice };
		};

		const payInvoiceWith = (
			context: PaymentContext,
			seed: Awaited<ReturnType<typeof seedOpenInvoice>>,
			key: string,
		) =>
			call(
				payInvoiceEndpoint(),
				{
					params: { id: seed.invoice.id },
					body: { payment_method_id: seed.method.id },
					context,
				},
				key,
			);

		describe("POST /invoices/:id/pay", () => {
			test("answers 503 and creates no payment intent; a new key succeeds once queues exist", async () => {
				const seed = await seedOpenInvoice();

				const refused = await payInvoiceWith(
					withoutQueues,
					seed,
					"no-queues-1",
				);
				const afterRefusal = await kit.internalAdapter.findInvoiceById(
					seed.invoice.id,
				);
				const retried = await payInvoiceWith(withQueues, seed, "with-queues-2");
				const afterRetry = await kit.internalAdapter.findInvoiceById(
					seed.invoice.id,
				);

				expect(refused).toMatchObject({
					status: 503,
					code: "SERVICE_UNAVAILABLE",
				});
				expect(await intentRows("invoice_id", seed.invoice.id)).toBe(1);
				expect(afterRefusal?.payment_intent_id).toBeNull();
				expect(retried.status, JSON.stringify(retried.json)).toBe(200);
				expect(afterRetry?.payment_intent_id).toEqual(expect.any(String));
			}, 60_000);

			test("answers PAYMENT_AMOUNT_EXCEEDS_LIMIT for a KES 250,001 invoice, creating no payment intent and no event and spending no prompt allowance", async () => {
				const seed = await seedOpenInvoice(25_000_100);
				const events = async () =>
					(
						await kit.pool.query<{ n: number }>(
							"select count(*)::int as n from events",
						)
					).rows[0]?.n ?? 0;
				const eventsBefore = await events();

				const refused = await payInvoiceWith(withQueues, seed, "over-limit");

				expect({
					refused: { status: refused.status, code: refused.code },
					intents: await intentRows("invoice_id", seed.invoice.id),
					events: (await events()) - eventsBefore,
					allowanceCalls,
				}).toEqual({
					refused: { status: 400, code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" },
					intents: 0,
					events: 0,
					allowanceCalls: 0,
				});
			}, 60_000);

			test("the key of the refused request is released, so the same key runs the payment once queues exist", async () => {
				const seed = await seedOpenInvoice();
				const refused = await payInvoiceWith(
					withoutQueues,
					seed,
					"no-queues-same-key",
				);

				const retried = await payInvoiceWith(
					withQueues,
					seed,
					"no-queues-same-key",
				);

				expect(refused.status).toBe(503);
				expect(retried.status, JSON.stringify(retried.json)).toBe(200);
				expect(await intentRows("invoice_id", seed.invoice.id)).toBe(1);
				expect(
					(await kit.internalAdapter.findInvoiceById(seed.invoice.id))
						?.payment_intent_id,
				).toEqual(expect.any(String));
			}, 60_000);

			test("an already SUCCEEDED intent is still applied with no queues and answers 200", async () => {
				const seed = await seedOpenInvoice();
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: seed.invoice.amount_due,
					currency: Currency.KES,
					phone_number: "+254711111111",
					customer_id: seed.customer.id,
					provider: "daraja",
					invoice_id: seed.invoice.id,
				});
				await kit.internalAdapter.updateInvoice(seed.invoice.id, {
					payment_intent_id: intent.id,
				});
				await kit.internalAdapter.confirmPaymentIntent(intent.id);
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.PROCESSING],
					{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
				);

				const paid = await payInvoiceWith(
					withoutQueues,
					seed,
					"succeeded-no-queues",
				);

				expect(paid.status, JSON.stringify(paid.json)).toBe(200);
				expect(
					(await kit.internalAdapter.findInvoiceById(seed.invoice.id))?.status,
				).toBe(InvoiceStatus.PAID);
			}, 60_000);
		});

		describe("POST /pay/:token", () => {
			test("answers 503, creates no payment intent and spends no prompt allowance; the same request succeeds once queues exist", async () => {
				const { invoice } = await seedOpenInvoice();
				const token = (
					await kit.adapter.findOne({
						model: "invoices",
						where: [{ field: "id", value: stripPrefix(invoice.id) }],
					})
				)?.payment_token;
				expect(token).toEqual(expect.any(String));
				const pay = (context: PaymentContext) =>
					call(initiatePaymentEndpoint(), {
						params: { token },
						body: { phone_number: "+254711222333" },
						context,
					});

				const refused = await pay(withoutQueues);
				const afterRefusal = await kit.internalAdapter.findInvoiceById(
					invoice.id,
				);
				const allowanceAfterRefusal = allowanceCalls;
				const retried = await pay(withQueues);

				expect(refused).toMatchObject({
					status: 503,
					code: "SERVICE_UNAVAILABLE",
				});
				expect(afterRefusal?.payment_intent_id).toBeNull();
				expect(allowanceAfterRefusal).toBe(0);
				expect(retried.status, JSON.stringify(retried.json)).toBe(202);
				expect(await intentRows("invoice_id", invoice.id)).toBe(1);
				expect(allowanceCalls).toBe(1);
			}, 60_000);
		});

		describe("POST /checkout/sessions/public/:token/pay", () => {
			test("answers 503, creates no payment intent and spends no prompt allowance; the same request succeeds once queues exist", async () => {
				const customer = await seedCustomer();
				seq += 1;
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Course ${seq}`,
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 30_000,
						currency: Currency.KES,
						type: Price.ONE_TIME,
					}),
				);
				const created = await call(
					createCheckoutSessionEndpoint(),
					{
						body: {
							mode: CheckoutSessionMode.PAYMENT,
							customer_id: customer.id,
							success_url: "/billing/success",
							cancel_url: "/billing/cancel",
							line_items: [{ price_id: price.id, quantity: 1 }],
							checkout: { base_url: "https://shop.example.com" },
						},
						context: withQueues,
					},
					"checkout-setup",
				);
				expect(created.status, JSON.stringify(created.json)).toBe(201);
				const sessionId = created.json.id ?? "";
				const { rows } = await kit.pool.query<{ public_token: string }>(
					"select public_token from checkout_sessions where id = $1",
					[stripPrefix(sessionId)],
				);
				const publicToken = rows[0]?.public_token ?? "";
				expect(publicToken).not.toBe("");
				const pay = (context: PaymentContext) =>
					call(payCheckoutSessionEndpoint(), {
						params: { token: publicToken },
						body: { phone_number: "+254711222333" },
						context,
					});

				const refused = await pay(withoutQueues);
				const afterRefusal =
					await kit.internalAdapter.findCheckoutSessionById(sessionId);
				const allowanceAfterRefusal = allowanceCalls;
				const retried = await pay(withQueues);

				expect(refused).toMatchObject({
					status: 503,
					code: "SERVICE_UNAVAILABLE",
				});
				expect(afterRefusal?.payment_intent_id).toBeNull();
				expect(allowanceAfterRefusal).toBe(0);
				expect(await intentRows("customer_id", customer.id)).toBe(1);
				expect(retried.status, JSON.stringify(retried.json)).toBe(202);
				expect(allowanceCalls).toBe(1);
			}, 60_000);
		});

		describe("with M-PESA inactive", () => {
			const invoiceToken = async (invoiceId: string) =>
				(
					await kit.adapter.findOne({
						model: "invoices",
						where: [{ field: "id", value: stripPrefix(invoiceId) }],
					})
				)?.payment_token ?? "";

			const checkoutToken = async () => {
				const customer = await seedCustomer();
				seq += 1;
				const product = await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: `Inactive course ${seq}`,
						type: Product.SERVICE,
					}),
				);
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: 30_000,
						currency: Currency.KES,
						type: Price.ONE_TIME,
					}),
				);
				const created = await call(
					createCheckoutSessionEndpoint(),
					{
						body: {
							mode: CheckoutSessionMode.PAYMENT,
							customer_id: customer.id,
							success_url: "/billing/success",
							cancel_url: "/billing/cancel",
							line_items: [{ price_id: price.id, quantity: 1 }],
							checkout: { base_url: "https://shop.example.com" },
						},
						context: withQueues,
					},
					`checkout-inactive-${seq}`,
				);
				const { rows } = await kit.pool.query<{ public_token: string }>(
					"select public_token from checkout_sessions where id = $1",
					[stripPrefix(created.json.id ?? "")],
				);
				return { customerId: customer.id, token: rows[0]?.public_token ?? "" };
			};

			const gates = [
				{
					name: "POST /invoices/:id/pay",
					audience: "operator",
					start: async (context: PaymentContext) => {
						const seed = await seedOpenInvoice();
						return {
							customerId: seed.customer.id,
							run: () =>
								payInvoiceEndpoint()({
									params: { id: seed.invoice.id },
									body: { payment_method_id: seed.method.id },
									context,
									request: new Request("https://merchant.example.com", {
										method: "POST",
										headers: { "idempotency-key": `inactive-${seq}` },
									}),
								}),
						};
					},
				},
				{
					name: "POST /pay/:token",
					audience: "buyer",
					start: async (context: PaymentContext) => {
						const seed = await seedOpenInvoice();
						const token = await invoiceToken(seed.invoice.id);
						return {
							customerId: seed.customer.id,
							run: () =>
								initiatePaymentEndpoint()({
									params: { token },
									body: { phone_number: "+254711222333" },
									context,
									request: new Request("https://merchant.example.com", {
										method: "POST",
									}),
								}),
						};
					},
				},
				{
					name: "POST /checkout/sessions/public/:token/pay",
					audience: "buyer",
					start: async (context: PaymentContext) => {
						const { customerId, token } = await checkoutToken();
						return {
							customerId,
							run: () =>
								payCheckoutSessionEndpoint()({
									params: { token },
									body: { phone_number: "+254711222333" },
									context,
									request: new Request("https://merchant.example.com", {
										method: "POST",
									}),
								}),
						};
					},
				},
			] as const;

			test.each(gates)(
				"$name answers PAYMENT_METHOD_INACTIVE to the $audience, creates no payment intent and spends no prompt allowance",
				async ({ start, audience }) => {
					const inactive: PaymentContext = {
						...withQueues,
						paymentRegistry: createInactivePaymentRegistry(),
					};
					const { customerId, run } = await start(inactive);
					const intentsBefore = await intentRows("customer_id", customerId);

					const refusal = await inactiveRefusal(run);

					expect(refusal).toEqual({
						status: 400,
						code: "PAYMENT_METHOD_INACTIVE",
						audience,
					});
					expect(await intentRows("customer_id", customerId)).toBe(
						intentsBefore,
					);
					expect(allowanceCalls).toBe(0);
				},
				60_000,
			);
		});
	},
);
