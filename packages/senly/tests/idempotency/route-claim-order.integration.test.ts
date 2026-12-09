import { ApiError, EndpointError } from "@senly/errors";
import type { LogFieldInput } from "@senly/logger";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	Discount,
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
	vi,
} from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createCheckoutSession } from "@/core/api/routes/checkout-sessions/index";
import { payInvoice } from "@/core/api/routes/invoices/index";
import {
	confirmPaymentIntent,
	createPaymentIntent,
} from "@/core/api/routes/payment-intents/index";
import { createRefund } from "@/core/api/routes/refunds/index";
import { createSubscriptionItem } from "@/core/api/routes/subscription-items/index";
import { assignSubscriptionSeat } from "@/core/api/routes/subscription-seats/index";
import { createSubscription } from "@/core/api/routes/subscriptions/index";
import type { ModelName } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { stubDarajaCollectEnv } from "@/test-support/daraja-env";
import type {
	DirectEndpoint,
	DirectEndpointInput,
} from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";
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

// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createSubscriptionRoute = createSubscription(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createSubscriptionItemRoute = createSubscriptionItem(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createCheckoutSessionRoute = createCheckoutSession(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createPaymentIntentRoute = createPaymentIntent(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const createRefundRoute = createRefund(rateLimiters) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const confirmPaymentIntentRoute = confirmPaymentIntent(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const payInvoiceRoute = payInvoice(rateLimiters) as DirectEndpoint;
// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
const assignSubscriptionSeatRoute = assignSubscriptionSeat(
	rateLimiters,
) as DirectEndpoint;

interface Outcome {
	ok: boolean;
	status: number;
	code: string | null;
	id: string | null;
}

interface Deferred {
	promise: Promise<void>;
	resolve: () => void;
}

const deferred = (): Deferred => Promise.withResolvers<void>();

type InvokeInput = Pick<
	DirectEndpointInput,
	"body" | "params" | "query" | "context"
>;

const invoke = async (
	endpoint: DirectEndpoint,
	input: InvokeInput,
	key: string | null,
): Promise<Outcome> => {
	try {
		// SAFETY: calling with asResponse: true returns a Response.
		const response = (await endpoint({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: key === null ? {} : { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: API routes return JSON with id, code, or error.code fields.
		const body = (await response.json()) as {
			id?: string;
			code?: string;
			error?: { code?: string };
		};
		return {
			ok: response.ok,
			status: response.status,
			code: response.ok ? null : (body.error?.code ?? body.code ?? null),
			id: response.ok ? (body.id ?? null) : null,
		};
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (cause instanceof ApiError) {
			return {
				ok: false,
				status: Number(cause.statusCode),
				code: cause.errorCode,
				id: null,
			};
		}
		throw error;
	}
};

const absent = (id: string) =>
	id.replace(/_.*$/, "_01923f3a-7c2e-7000-8000-0000000000ff");

describe.skipIf(skip !== null)(
	"idempotency claim order and settle behaviour on the money routes (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;
		let completionGate: Deferred | null = null;
		let completionReached: Deferred | null = null;
		let failFailedStore = false;
		let failRelease = false;
		let logged: { error: Error | string; fields?: LogFieldInput }[] = [];
		let emitted: { type: string }[] = [];

		beforeAll(async () => {
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			[kit, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			queues = createQueues({
				connection: redis.connection,
				prefix: `idempotency-claim-order-${process.pid}`,
			});
			const base = kit.internalAdapter;
			const faulty: typeof base = {
				...base,
				updateIdempotencyRecordIfCurrent: async (...args) => {
					const patch = args[2];
					if (completionGate && patch.status === "completed") {
						completionReached?.resolve();
						await completionGate.promise;
					}
					if (failFailedStore && patch.status === "failed") {
						throw new Error("Connection terminated unexpectedly");
					}
					return base.updateIdempotencyRecordIfCurrent(...args);
				},
				deleteIdempotencyRecordIfCurrent: async (...args) => {
					if (failRelease) {
						throw new Error("Connection terminated unexpectedly");
					}
					return base.deleteIdempotencyRecordIfCurrent(...args);
				},
			};
			context = partialFake<PaymentContext & { requestId: string }>({
				options: {
					version: "2026-11-26",
					redis: {
						get: async () => null,
						consumeAll: async (limits) =>
							limits.map(() => ({ admitted: true, reset: 0 })),
					},
				},
				version: "2026-11-26",
				appName: "test",
				secret: "test-instance-secret-0123456789abcdef",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: faulty,
				paymentRegistry: createTestPaymentRegistry(),
				internalQueues: queues,
				runtimeEvents: {
					emit: <T extends { type: string }>(value: T) => {
						emitted.push(value);
						return value;
					},
				},
				requestId: "idempotency-claim-order-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: (error, fields) => {
						logged.push({ error, fields });
					},
				},
			});
		}, 180_000);

		afterAll(async () => {
			vi.unstubAllEnvs();
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
			completionGate = null;
			completionReached = null;
			failFailedStore = false;
			failRelease = false;
			logged = [];
			emitted = [];
		});

		let seq = 0;
		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `claim-order-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const countRows = async (model: ModelName, field: string, value: string) =>
			(await kit.adapter.findMany({ model, where: [{ field, value }] })).length;

		const idempotencyRecordCount = async () => {
			const { rows } = await kit.pool.query<{ n: number }>(
				"select count(*)::int as n from idempotency_records",
			);
			return rows[0]?.n ?? 0;
		};

		const seedPlans = async (unitAmounts: number[]) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const prices = await Promise.all(
				unitAmounts.map((unitAmount) =>
					kit.internalAdapter.createPrice(
						priceCreateSchema.parse({
							product_id: product.id,
							unit_amount: unitAmount,
							currency: Currency.KES,
							type: Price.RECURRING,
							billing_interval: "MONTH",
							billing_interval_count: 1,
						}),
					),
				),
			);
			return { product, prices };
		};

		const seedOneTimePrice = async () => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Course ${seq}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 30_000,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
		};

		const seedSendInvoiceSubscription = async (quantity = 1) => {
			const customer = await seedCustomer();
			const {
				prices: [plan, addOn],
			} = await seedPlans([30_000, 5_000]);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: plan!.id, quantity }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			return { customer, subscription, plan: plan!, addOn: addOn! };
		};

		const seedSucceededIntent = async () => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 50_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: "DARAJA",
			});
			await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
				intent.id,
				[PaymentIntentStatus.REQUIRES_CONFIRMATION],
				{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
			);
			return { customer, intent };
		};

		const seedOpenInvoice = async () => {
			const customer = await seedCustomer();
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254711111111" },
				provider: "DARAJA",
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
				unit_amount: 30_000,
				currency: Currency.KES,
			});
			const invoice = (await kit.internalAdapter.finalizeInvoice(draft.id))!;
			return { customer, method, invoice };
		};

		describe("a refused request leaves no key behind", () => {
			interface Case {
				name: string;
				expected: { status: number; code: string };
				refused: (key: string) => Promise<Outcome>;
				corrected: (key: string) => Promise<Outcome>;
			}

			type SubscriptionBodyExtra = {
				collection_method?: CollectionMethod;
				days_until_due?: number;
				payment_method_id?: string;
			};

			const subscriptionBody = (
				customerId: string,
				priceId: string,
				extra: SubscriptionBodyExtra = {},
			) => ({
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				...extra,
			});

			const subscriptionCases = async (): Promise<Case[]> => {
				const customer = await seedCustomer();
				const {
					prices: [monthly],
				} = await seedPlans([30_000]);
				const method = await kit.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: "+254711111111" },
					provider: "DARAJA",
				});
				const post = (body: ReturnType<typeof subscriptionBody>, key: string) =>
					invoke(createSubscriptionRoute, { body, context }, key);
				const corrected = (key: string) =>
					post(subscriptionBody(customer.id, monthly!.id), key);
				return [
					{
						name: "POST /subscriptions with a missing customer",
						expected: { status: 404, code: "CUSTOMER_NOT_FOUND" },
						refused: (key) =>
							post(subscriptionBody(absent(customer.id), monthly!.id), key),
						corrected,
					},
					{
						name: "POST /subscriptions with a missing price",
						expected: { status: 404, code: "PRICE_NOT_FOUND" },
						refused: (key) =>
							post(subscriptionBody(customer.id, absent(monthly!.id)), key),
						corrected,
					},
					{
						name: "POST /subscriptions with a missing payment method",
						expected: { status: 404, code: "PAYMENT_METHOD_NOT_FOUND" },
						refused: (key) =>
							post(
								subscriptionBody(customer.id, monthly!.id, {
									collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
									days_until_due: undefined,
									payment_method_id: absent(method.id),
								}),
								key,
							),
						corrected,
					},
				];
			};

			const subscriptionItemCases = async (): Promise<Case[]> => {
				const { subscription, addOn } = await seedSendInvoiceSubscription();
				const {
					prices: [secondAddOn],
				} = await seedPlans([7_000]);
				const itemBody = (subscriptionId: string, priceId: string) => ({
					subscription_id: subscriptionId,
					price_id: priceId,
					quantity: 1,
				});
				const post = (body: ReturnType<typeof itemBody>, key: string) =>
					invoke(createSubscriptionItemRoute, { body, context }, key);
				const corrected = (key: string) =>
					post(itemBody(subscription.id, addOn.id), key);
				return [
					{
						name: "POST /subscription_items with a missing subscription",
						expected: { status: 404, code: "SUBSCRIPTION_NOT_FOUND" },
						refused: (key) =>
							post(itemBody(absent(subscription.id), addOn.id), key),
						corrected,
					},
					{
						name: "POST /subscription_items with a missing price",
						expected: { status: 404, code: "PRICE_NOT_FOUND" },
						refused: (key) =>
							post(itemBody(subscription.id, absent(secondAddOn!.id)), key),
						corrected: (key) =>
							post(itemBody(subscription.id, secondAddOn!.id), key),
					},
				];
			};

			const checkoutCases = async (): Promise<Case[]> => {
				const customer = await seedCustomer();
				const price = await seedOneTimePrice();
				const method = await kit.internalAdapter.createPaymentMethod({
					customer_id: customer.id,
					payer: { type: "phone", value: "+254711111111" },
					provider: "DARAJA",
				});
				const checkoutBody = (
					customerId: string,
					priceId: string,
					extra: { payment_method_id?: string } = {},
				) => ({
					mode: CheckoutSessionMode.PAYMENT,
					customer_id: customerId,
					success_url: "/billing/success",
					cancel_url: "/billing/cancel",
					line_items: [{ price_id: priceId, quantity: 1 }],
					...extra,
				});
				const post = (body: ReturnType<typeof checkoutBody>, key: string) =>
					invoke(createCheckoutSessionRoute, { body, context }, key);
				const corrected = (key: string) =>
					post(checkoutBody(customer.id, price.id), key);
				return [
					{
						name: "POST /checkout/sessions with a missing customer",
						expected: { status: 404, code: "CUSTOMER_NOT_FOUND" },
						refused: (key) =>
							post(checkoutBody(absent(customer.id), price.id), key),
						corrected,
					},
					{
						name: "POST /checkout/sessions with a missing price",
						expected: { status: 404, code: "PRICE_NOT_FOUND" },
						refused: (key) =>
							post(checkoutBody(customer.id, absent(price.id)), key),
						corrected,
					},
					{
						name: "POST /checkout/sessions with a missing payment method",
						expected: { status: 404, code: "PAYMENT_METHOD_NOT_FOUND" },
						refused: (key) =>
							post(
								checkoutBody(customer.id, price.id, {
									payment_method_id: absent(method.id),
								}),
								key,
							),
						corrected,
					},
				];
			};

			const paymentIntentCases = async (): Promise<Case[]> => {
				const { customer, subscription } = await seedSendInvoiceSubscription();
				const { invoice } = await seedOpenInvoice();
				const intentBody = (
					customerId: string,
					extra: { subscription_id?: string; invoice_id?: string } = {},
				) => ({
					amount: 10_000,
					currency: Currency.KES,
					customer_id: customerId,
					phone_number: "+254700000001",
					provider: "DARAJA",
					...extra,
				});
				const post = (body: ReturnType<typeof intentBody>, key: string) =>
					invoke(createPaymentIntentRoute, { body, context }, key);
				const corrected = (key: string) => post(intentBody(customer.id), key);
				return [
					{
						name: "POST /payment_intents with a missing customer",
						expected: { status: 404, code: "CUSTOMER_NOT_FOUND" },
						refused: (key) => post(intentBody(absent(customer.id)), key),
						corrected,
					},
					{
						name: "POST /payment_intents with a missing subscription",
						expected: { status: 404, code: "SUBSCRIPTION_NOT_FOUND" },
						refused: (key) =>
							post(
								intentBody(customer.id, {
									subscription_id: absent(subscription.id),
								}),
								key,
							),
						corrected,
					},
					{
						name: "POST /payment_intents with a missing invoice",
						expected: { status: 404, code: "INVOICE_NOT_FOUND" },
						refused: (key) =>
							post(
								intentBody(customer.id, { invoice_id: absent(invoice.id) }),
								key,
							),
						corrected,
					},
				];
			};

			const refundCases = async (): Promise<Case[]> => {
				const { intent } = await seedSucceededIntent();
				const post = (paymentIntentId: string, key: string) =>
					invoke(
						createRefundRoute,
						{
							body: { payment_intent_id: paymentIntentId, amount: 10_000 },
							context,
						},
						key,
					);
				return [
					{
						name: "POST /refunds with a missing payment intent",
						expected: { status: 404, code: "PAYMENT_INTENT_NOT_FOUND" },
						refused: (key) => post(absent(intent.id), key),
						corrected: (key) => post(intent.id, key),
					},
				];
			};

			const confirmCases = async (): Promise<Case[]> => {
				const customer = await seedCustomer();
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					phone_number: customer.phone_number ?? "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
				});
				const post = (paymentIntentId: string, key: string) =>
					invoke(
						confirmPaymentIntentRoute,
						{ params: { id: paymentIntentId }, query: {}, body: {}, context },
						key,
					);
				return [
					{
						name: "POST /payment_intents/:id/confirm with a missing payment intent",
						expected: { status: 404, code: "PAYMENT_INTENT_NOT_FOUND" },
						refused: (key) => post(absent(intent.id), key),
						corrected: (key) => post(intent.id, key),
					},
				];
			};

			const invoicePayCases = async (): Promise<Case[]> => {
				const { method, invoice } = await seedOpenInvoice();
				const second = await seedOpenInvoice();
				const post = (
					invoiceId: string,
					paymentMethodId: string,
					key: string,
				) =>
					invoke(
						payInvoiceRoute,
						{
							params: { id: invoiceId },
							body: { payment_method_id: paymentMethodId },
							context,
						},
						key,
					);
				const corrected = (key: string) => post(invoice.id, method.id, key);
				return [
					{
						name: "POST /invoices/:id/pay with a missing invoice",
						expected: { status: 404, code: "INVOICE_NOT_FOUND" },
						refused: (key) => post(absent(invoice.id), method.id, key),
						corrected,
					},
					{
						name: "POST /invoices/:id/pay with a missing payment method",
						expected: { status: 404, code: "PAYMENT_METHOD_NOT_FOUND" },
						refused: (key) => post(second.invoice.id, absent(method.id), key),
						corrected: (key) => post(second.invoice.id, second.method.id, key),
					},
				];
			};

			const seatCases = async (): Promise<Case[]> => {
				const { subscription } = await seedSendInvoiceSubscription(5);
				const [item] =
					await kit.internalAdapter.findSubscriptionItemsBySubscription(
						subscription.id,
					);
				const post = (itemId: string, key: string) =>
					invoke(
						assignSubscriptionSeatRoute,
						{
							params: { id: itemId },
							body: { external_seat_id: "seat-a" },
							context,
						},
						key,
					);
				return [
					{
						name: "POST /subscription_items/:id/seats with a missing item",
						expected: { status: 404, code: "SUBSCRIPTION_ITEM_NOT_FOUND" },
						refused: (key) => post(absent(item!.id), key),
						corrected: (key) => post(item!.id, key),
					},
				];
			};

			const builders: [string, () => Promise<Case[]>][] = [
				["subscriptions", subscriptionCases],
				["subscription items", subscriptionItemCases],
				["checkout sessions", checkoutCases],
				["payment intents", paymentIntentCases],
				["refunds", refundCases],
				["payment intent confirm", confirmCases],
				["invoice pay", invoicePayCases],
				["seats", seatCases],
			];

			test.each(builders)(
				"%s: every missing-row refusal stores no record and the corrected retry with the same key succeeds",
				async (_label, build) => {
					const cases = await build();
					expect(cases.length).toBeGreaterThan(0);
					for (const [index, entry] of cases.entries()) {
						const key = `claim-order-${seq}-${index}`;
						const refused = await entry.refused(key);
						expect(
							{ status: refused.status, code: refused.code },
							entry.name,
						).toEqual(entry.expected);
						expect(await idempotencyRecordCount(), entry.name).toBe(0);

						const retry = await entry.corrected(key);
						expect(retry.ok, `${entry.name}: ${retry.code}`).toBe(true);
						const stored = await kit.pool.query<{ status: string }>(
							"select status from idempotency_records where key = $1",
							[key],
						);
						expect(
							stored.rows.map((row) => row.status),
							entry.name,
						).toEqual(["completed"]);
						await kit.pool.query("delete from idempotency_records");
					}
				},
				90_000,
			);
		});

		describe("a completed key still replays after its price is archived", () => {
			test("POST /subscriptions replays its 201 and creates no second subscription", async () => {
				const customer = await seedCustomer();
				const {
					prices: [monthly],
				} = await seedPlans([30_000]);
				const send = () =>
					invoke(
						createSubscriptionRoute,
						{
							body: {
								customer_id: customer.id,
								items: [{ price_id: monthly!.id, quantity: 1 }],
								collection_method: CollectionMethod.SEND_INVOICE,
								days_until_due: 7,
							},
							context,
						},
						"archive-after-subscription",
					);

				const first = await send();
				await kit.internalAdapter.archivePrice(monthly!.id);
				const replay = await send();

				expect(first.ok, first.code ?? "ok").toBe(true);
				expect(replay).toEqual(first);
				expect(
					await countRows(
						"subscriptions",
						"customer_id",
						stripPrefix(customer.id),
					),
				).toBe(1);
			}, 60_000);

			test("POST /checkout/sessions replays its 201 and creates no second session", async () => {
				const customer = await seedCustomer();
				const price = await seedOneTimePrice();
				const send = () =>
					invoke(
						createCheckoutSessionRoute,
						{
							body: {
								mode: CheckoutSessionMode.PAYMENT,
								customer_id: customer.id,
								success_url: "/billing/success",
								cancel_url: "/billing/cancel",
								line_items: [{ price_id: price.id, quantity: 1 }],
							},
							context,
						},
						"archive-after-checkout",
					);

				const first = await send();
				await kit.internalAdapter.archivePrice(price.id);
				const replay = await send();

				expect(first.ok, first.code ?? "ok").toBe(true);
				expect(replay).toEqual(first);
				expect(
					await countRows(
						"checkout_sessions",
						"customer_id",
						stripPrefix(customer.id),
					),
				).toBe(1);
			}, 60_000);

			test("POST /subscription_items replays its 201 and adds no second item", async () => {
				const { subscription, addOn } = await seedSendInvoiceSubscription();
				const send = () =>
					invoke(
						createSubscriptionItemRoute,
						{
							body: {
								subscription_id: subscription.id,
								price_id: addOn.id,
								quantity: 1,
							},
							context,
						},
						"archive-after-item",
					);

				const first = await send();
				await kit.internalAdapter.archivePrice(addOn.id);
				const replay = await send();

				expect(first.ok, first.code ?? "ok").toBe(true);
				expect(replay).toEqual(first);
				expect(
					await countRows(
						"subscription_items",
						"subscription_id",
						stripPrefix(subscription.id),
					),
				).toBe(2);
			}, 60_000);
		});

		describe("a retry sent while the first request is still running", () => {
			interface Gated {
				name: string;
				send: (key: string) => Promise<Outcome>;
				executions: () => Promise<number>;
			}

			const gatedRoutes = async (): Promise<Gated[]> => {
				const refundSeed = await seedSucceededIntent();
				const piCustomer = await seedCustomer();
				const confirmCustomer = await seedCustomer();
				const confirmIntent = await kit.internalAdapter.createPaymentIntent({
					amount: 10_000,
					currency: Currency.KES,
					phone_number: confirmCustomer.phone_number ?? "+254700000000",
					customer_id: confirmCustomer.id,
					provider: "DARAJA",
				});
				const checkoutCustomer = await seedCustomer();
				const checkoutPrice = await seedOneTimePrice();
				const subCustomer = await seedCustomer();
				const {
					prices: [monthly],
				} = await seedPlans([30_000]);
				const itemSeed = await seedSendInvoiceSubscription();
				const seatSeed = await seedSendInvoiceSubscription(5);
				const [seatItem] =
					await kit.internalAdapter.findSubscriptionItemsBySubscription(
						seatSeed.subscription.id,
					);
				const paySeed = await seedOpenInvoice();

				return [
					{
						name: "POST /refunds",
						send: (key) =>
							invoke(
								createRefundRoute,
								{
									body: {
										payment_intent_id: refundSeed.intent.id,
										amount: 10_000,
									},
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"refunds",
								"payment_intent_id",
								stripPrefix(refundSeed.intent.id),
							),
					},
					{
						name: "POST /payment_intents",
						send: (key) =>
							invoke(
								createPaymentIntentRoute,
								{
									body: {
										amount: 10_000,
										currency: Currency.KES,
										customer_id: piCustomer.id,
										phone_number: "+254700000001",
										provider: "DARAJA",
									},
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"payment_intents",
								"customer_id",
								stripPrefix(piCustomer.id),
							),
					},
					{
						name: "POST /payment_intents/:id/confirm",
						send: (key) =>
							invoke(
								confirmPaymentIntentRoute,
								{
									params: { id: confirmIntent.id },
									query: {},
									body: { phone_number: "+254711111111" },
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"audit_logs",
								"object_id",
								stripPrefix(confirmIntent.id),
							),
					},
					{
						name: "POST /checkout/sessions",
						send: (key) =>
							invoke(
								createCheckoutSessionRoute,
								{
									body: {
										mode: CheckoutSessionMode.PAYMENT,
										customer_id: checkoutCustomer.id,
										success_url: "/billing/success",
										cancel_url: "/billing/cancel",
										line_items: [{ price_id: checkoutPrice.id, quantity: 1 }],
									},
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"checkout_sessions",
								"customer_id",
								stripPrefix(checkoutCustomer.id),
							),
					},
					{
						name: "POST /subscriptions",
						send: (key) =>
							invoke(
								createSubscriptionRoute,
								{
									body: {
										customer_id: subCustomer.id,
										items: [{ price_id: monthly!.id, quantity: 1 }],
										collection_method: CollectionMethod.SEND_INVOICE,
										days_until_due: 7,
									},
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"subscriptions",
								"customer_id",
								stripPrefix(subCustomer.id),
							),
					},
					{
						name: "POST /subscription_items",
						send: (key) =>
							invoke(
								createSubscriptionItemRoute,
								{
									body: {
										subscription_id: itemSeed.subscription.id,
										price_id: itemSeed.addOn.id,
										quantity: 1,
									},
									context,
								},
								key,
							),
						executions: async () =>
							(await countRows(
								"subscription_items",
								"subscription_id",
								stripPrefix(itemSeed.subscription.id),
							)) - 1,
					},
					{
						name: "POST /subscription_items/:id/seats",
						send: (key) =>
							invoke(
								assignSubscriptionSeatRoute,
								{
									params: { id: seatItem!.id },
									body: { external_seat_id: "seat-a" },
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"subscription_seats",
								"subscription_item_id",
								stripPrefix(seatItem!.id),
							),
					},
					{
						name: "POST /invoices/:id/pay",
						send: (key) =>
							invoke(
								payInvoiceRoute,
								{
									params: { id: paySeed.invoice.id },
									body: { payment_method_id: paySeed.method.id },
									context,
								},
								key,
							),
						executions: () =>
							countRows(
								"payment_intents",
								"invoice_id",
								stripPrefix(paySeed.invoice.id),
							),
					},
				];
			};

			test("every claim-order route answers 409 IDEMPOTENCY_IN_PROGRESS, then replays the first response once it completes", async () => {
				const routes = await gatedRoutes();
				expect(routes).toHaveLength(8);
				for (const [index, route] of routes.entries()) {
					const key = `in-progress-${index}`;
					completionGate = deferred();
					completionReached = deferred();
					const gate = completionGate;

					const first = route.send(key);
					await Promise.race([
						completionReached.promise,
						first.then((outcome) => {
							throw new Error(
								`${route.name} finished before completing its key: ${outcome.status} ${outcome.code}`,
							);
						}),
					]);
					const duringFirst = await route.send(key);
					gate.resolve();
					const firstOutcome = await first;
					completionGate = null;
					const afterFirst = await route.send(key);

					expect(
						{ status: duringFirst.status, code: duringFirst.code },
						route.name,
					).toEqual({ status: 409, code: "IDEMPOTENCY_IN_PROGRESS" });
					expect(firstOutcome.ok, `${route.name}: ${firstOutcome.code}`).toBe(
						true,
					);
					expect(afterFirst, route.name).toEqual(firstOutcome);
					expect(await route.executions(), route.name).toBe(1);
				}
			}, 180_000);

			test("POST /invoices/:id/pay retried after the invoice is PAID but before the key completes gets 409, then the 200 replay", async () => {
				const { customer, method, invoice } = await seedOpenInvoice();
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: invoice.amount_due,
					currency: Currency.KES,
					phone_number: "+254711111111",
					customer_id: customer.id,
					provider: "DARAJA",
					invoice_id: invoice.id,
				});
				await kit.internalAdapter.updateInvoice(invoice.id, {
					payment_intent_id: intent.id,
				});
				await kit.internalAdapter.confirmPaymentIntent(intent.id);
				await kit.internalAdapter.updatePaymentIntentStatusIfCurrent(
					intent.id,
					[PaymentIntentStatus.PROCESSING],
					{ status: PaymentIntentStatus.SUCCEEDED, completed_at: new Date() },
				);
				const send = (key: string) =>
					invoke(
						payInvoiceRoute,
						{
							params: { id: invoice.id },
							body: { payment_method_id: method.id },
							context,
						},
						key,
					);
				completionGate = deferred();
				completionReached = deferred();
				const gate = completionGate;

				const first = send("paid-before-complete");
				await Promise.race([
					completionReached.promise,
					first.then((outcome) => {
						throw new Error(
							`finished early: ${outcome.status} ${outcome.code}`,
						);
					}),
				]);
				const paidNow = await kit.internalAdapter.findInvoiceById(invoice.id);
				const retry = await send("paid-before-complete");
				gate.resolve();
				const firstOutcome = await first;
				completionGate = null;
				const replay = await send("paid-before-complete");

				expect(paidNow?.status).toBe(InvoiceStatus.PAID);
				expect({ status: retry.status, code: retry.code }).toEqual({
					status: 409,
					code: "IDEMPOTENCY_IN_PROGRESS",
				});
				expect(firstOutcome).toMatchObject({ ok: true, status: 200 });
				expect(replay).toEqual(firstOutcome);
			}, 60_000);
		});

		describe("named-row failures after the claim store no record", () => {
			test("a missing subscription or invoice on POST /payment_intents, a missing intent on /confirm and a missing item on seats leave idempotency_records empty", async () => {
				const { customer, subscription } = await seedSendInvoiceSubscription(5);
				const { invoice } = await seedOpenInvoice();
				const [item] =
					await kit.internalAdapter.findSubscriptionItemsBySubscription(
						subscription.id,
					);
				const createBody = (extra: {
					subscription_id?: string;
					invoice_id?: string;
				}) => ({
					amount: 10_000,
					currency: Currency.KES,
					customer_id: customer.id,
					phone_number: "+254700000001",
					provider: "DARAJA",
					...extra,
				});
				const outcomes = [
					await invoke(
						createPaymentIntentRoute,
						{
							body: createBody({ subscription_id: absent(subscription.id) }),
							context,
						},
						"named-1",
					),
					await invoke(
						createPaymentIntentRoute,
						{
							body: createBody({ invoice_id: absent(invoice.id) }),
							context,
						},
						"named-2",
					),
					await invoke(
						confirmPaymentIntentRoute,
						{
							params: { id: absent(invoice.id).replace("in_", "pi_") },
							query: {},
							body: {},
							context,
						},
						"named-3",
					),
					await invoke(
						assignSubscriptionSeatRoute,
						{
							params: { id: absent(item!.id) },
							body: { external_seat_id: "seat-a" },
							context,
						},
						"named-4",
					),
				];

				expect(outcomes.map((outcome) => outcome.status)).toEqual([
					404, 404, 404, 404,
				]);
				expect(await idempotencyRecordCount()).toBe(0);
			}, 60_000);
		});

		describe("a failure that cannot be stored", () => {
			test("subscriptions create answers its own 400, still emits subscription.create_failed, and leaves the key pending", async () => {
				const customer = await seedCustomer();
				const planA = await seedPlans([30_000]);
				const planB = await seedPlans([30_000]);
				const discount = await kit.internalAdapter.createDiscount(
					discountCreateRequestSchema.parse({
						code: `CLAIM${Date.now()}`,
						type: Discount.PERCENTAGE,
						percent_off: 10,
						minimum_amount: 0,
						maximum_discount_amount: 0,
						max_uses_per_customer: 10,
						product_ids: [planB.product.id],
					}),
				);
				const send = () =>
					invoke(
						createSubscriptionRoute,
						{
							body: {
								customer_id: customer.id,
								items: [{ price_id: planA.prices[0]!.id, quantity: 1 }],
								collection_method: CollectionMethod.SEND_INVOICE,
								days_until_due: 7,
								discount_id: discount.id,
							},
							context,
						},
						"settle-down-subscription",
					);
				failFailedStore = true;

				const outcome = await send();

				expect(outcome).toMatchObject({
					ok: false,
					status: 400,
					code: "DISCOUNT_NOT_APPLICABLE_TO_ITEMS",
				});
				expect(emitted.map((event) => event.type)).toContain(
					"subscription.create_failed",
				);
				expect(logged).toHaveLength(1);
				expect(logged[0]?.fields).toMatchObject({
					request: { requestId: expect.stringMatching(/^req_/) },
					details: { idempotencyRecordId: expect.any(String) },
				});
				const record = await kit.internalAdapter.findIdempotencyRecord(
					`subscription.create:${customer.id}`,
					"settle-down-subscription",
				);
				expect(record).toMatchObject({
					status: "pending",
					error_body: null,
				});
				expect(record?.locked_until).toEqual(expect.any(Number));
			}, 60_000);

			test("refunds create answers its own 409 when the key cannot be released, and logs the release failure once", async () => {
				const { intent } = await seedSucceededIntent();
				failRelease = true;

				const outcome = await invoke(
					createRefundRoute,
					{
						body: { payment_intent_id: intent.id, amount: 90_000 },
						context,
					},
					"release-down-refund",
				);

				expect(outcome).toMatchObject({
					ok: false,
					status: 409,
					code: "REFUND_AMOUNT_EXCEEDS_PAYMENT",
				});
				expect(logged).toHaveLength(1);
				expect(logged[0]?.fields).toMatchObject({
					action: "idempotency.release_failed",
					details: { idempotencyRecordId: expect.any(String) },
				});
				const record = await kit.internalAdapter.findIdempotencyRecord(
					`refund.create:${intent.id}`,
					"release-down-refund",
				);
				expect(record?.status).toBe("pending");
				expect(
					await countRows(
						"refunds",
						"payment_intent_id",
						stripPrefix(intent.id),
					),
				).toBe(0);
			}, 60_000);

			test("refunds create answers its own 400 when its refusal cannot be stored", async () => {
				const customer = await seedCustomer();
				const intent = await kit.internalAdapter.createPaymentIntent({
					amount: 50_000,
					currency: Currency.KES,
					phone_number: customer.phone_number ?? "+254700000000",
					customer_id: customer.id,
					provider: "DARAJA",
				});
				failFailedStore = true;

				const outcome = await invoke(
					createRefundRoute,
					{
						body: { payment_intent_id: intent.id, amount: 10_000 },
						context,
					},
					"store-down-refund",
				);

				expect(outcome).toMatchObject({
					ok: false,
					status: 400,
					code: "REFUND_PAYMENT_INTENT_NOT_SUCCEEDED",
				});
			}, 60_000);
		});
	},
);
