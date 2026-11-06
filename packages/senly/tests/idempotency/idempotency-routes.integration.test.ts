import { ApiError, EndpointError } from "@senly/errors";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	PaymentProviders,
	Price,
	Product,
	ProrationBehavior,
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
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { InternalQueues } from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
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
const CONCURRENCY = 20;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;
type Body = "a" | "b";

interface Outcome {
	ok: boolean;
	status: number;
	code: string | null;
	id: string | null;
}

interface RouteUnderTest {
	scope: string;
	send: (body: Body, key: string | null) => Promise<Outcome>;
	executions: () => Promise<number>;
}

const invoke = async (
	endpoint: unknown,
	input: Record<string, unknown>,
	key: string | null,
): Promise<Outcome> => {
	try {
		const response = (await (endpoint as DirectEndpoint)({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: key === null ? {} : { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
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

describe.skipIf(skip !== null)(
	"concurrent same-key requests to idempotent routes (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let redis: TestRedis;
		let queues: InternalQueues;
		let context: PaymentContext;

		beforeAll(async () => {
			[kit, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			queues = createQueues({
				connection: redis.connection,
				prefix: `idempotency-routes-${process.pid}`,
			});
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				internalQueues: queues,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "idempotency-routes-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 180_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			await Promise.allSettled([kit?.teardown(), redis?.teardown()]);
		}, 60_000);

		beforeEach(async () => {
			await kit.reset();
		});

		let seq = 0;
		const seedCustomer = () => {
			seq += 1;
			return kit.internalAdapter.createCustomer({
				email: `idem-${seq}@example.com`,
				first_name: "Achieng",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
		};

		const countRows = async (model: string, field: string, value: string) =>
			(await kit.adapter.findMany({ model, where: [{ field, value }] })).length;

		const refundRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 50_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			await kit.internalAdapter.updatePaymentIntentStatus(intent.id, {
				status: PaymentIntentStatus.SUCCEEDED,
				completed_at: new Date(),
			});
			return {
				scope: `refund.create:${intent.id}`,
				send: (body, key) =>
					invoke(
						createRefund(rateLimiters),
						{
							body: {
								payment_intent_id: intent.id,
								amount: body === "a" ? 10_000 : 20_000,
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows("refunds", "payment_intent_id", stripPrefix(intent.id)),
			};
		};

		const paymentIntentCreateRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
			return {
				scope: `payment_intent.create:${customer.id}`,
				send: (body, key) =>
					invoke(
						createPaymentIntent(rateLimiters),
						{
							body: {
								amount: body === "a" ? 10_000 : 20_000,
								currency: Currency.KES,
								customer_id: customer.id,
								phone_number: customer.phone_number ?? "+254700000000",
								provider: PaymentProviders.DARAJA,
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows("payment_intents", "customer_id", stripPrefix(customer.id)),
			};
		};

		const paymentIntentConfirmRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
			const intent = await kit.internalAdapter.createPaymentIntent({
				amount: 10_000,
				currency: Currency.KES,
				phone_number: customer.phone_number ?? "+254700000000",
				customer_id: customer.id,
				provider: PaymentProviders.DARAJA,
			});
			return {
				scope: `payment_intent.confirm:${intent.id}`,
				send: (body, key) =>
					invoke(
						confirmPaymentIntent(rateLimiters),
						{
							params: { id: intent.id },
							body: {
								phone_number: body === "a" ? "+254711111111" : "+254722222222",
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows("audit_logs", "object_id", stripPrefix(intent.id)),
			};
		};

		const checkoutSessionCreateRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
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
			return {
				scope: `checkout_session.create:${customer.id}`,
				send: (body, key) =>
					invoke(
						createCheckoutSession(rateLimiters),
						{
							body: {
								mode: CheckoutSessionMode.PAYMENT,
								customer_id: customer.id,
								success_url:
									body === "a" ? "/billing/success" : "/billing/thanks",
								cancel_url: "/billing/cancel",
								line_items: [{ price_id: price.id, quantity: 1 }],
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows(
						"checkout_sessions",
						"customer_id",
						stripPrefix(customer.id),
					),
			};
		};

		const seedPrices = async (unitAmounts: number[]) => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			return Promise.all(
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
		};

		const seedSendInvoiceSubscription = async (quantity = 1) => {
			const customer = await seedCustomer();
			const [plan, addOnA, addOnB] = await seedPrices([30_000, 5_000, 7_000]);
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: plan!.id, quantity }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			return { customer, subscription, addOnA: addOnA!, addOnB: addOnB! };
		};

		const subscriptionCreateRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
			const [monthly, premium] = await seedPrices([30_000, 45_000]);
			return {
				scope: `subscription.create:${customer.id}`,
				send: (body, key) =>
					invoke(
						createSubscription(rateLimiters),
						{
							body: {
								customer_id: customer.id,
								items: [
									{
										price_id: body === "a" ? monthly!.id : premium!.id,
										quantity: 1,
									},
								],
								collection_method: CollectionMethod.SEND_INVOICE,
								days_until_due: 7,
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows("subscriptions", "customer_id", stripPrefix(customer.id)),
			};
		};

		const subscriptionItemCreateRoute = async (): Promise<RouteUnderTest> => {
			const { subscription, addOnA, addOnB } =
				await seedSendInvoiceSubscription();
			return {
				scope: `subscription_item.create:${subscription.id}`,
				send: (body, key) =>
					invoke(
						createSubscriptionItem(rateLimiters),
						{
							body: {
								subscription_id: subscription.id,
								price_id: body === "a" ? addOnA.id : addOnB.id,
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
						stripPrefix(subscription.id),
					)) - 1,
			};
		};

		const subscriptionSeatAssignRoute = async (): Promise<RouteUnderTest> => {
			const { subscription } = await seedSendInvoiceSubscription(5);
			const [item] =
				await kit.internalAdapter.findSubscriptionItemsBySubscription(
					subscription.id,
				);
			return {
				scope: `subscription_seat.assign:${item!.id}`,
				send: (body, key) =>
					invoke(
						assignSubscriptionSeat(rateLimiters),
						{
							params: { id: item!.id },
							body: { external_seat_id: `seat-${body}` },
							context,
						},
						key,
					),
				executions: () =>
					countRows(
						"subscription_seats",
						"subscription_item_id",
						stripPrefix(item!.id),
					),
			};
		};

		const invoicePayRoute = async (): Promise<RouteUnderTest> => {
			const customer = await seedCustomer();
			const first = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				phone_number: "+254711111111",
				provider: PaymentProviders.DARAJA,
			});
			const second = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				phone_number: "+254722222222",
				provider: PaymentProviders.DARAJA,
			});
			const draft = await kit.internalAdapter.createInvoice({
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
			const invoice = await kit.internalAdapter.finalizeInvoice(draft.id);
			return {
				scope: `invoice.pay:${invoice!.id}`,
				send: (body, key) =>
					invoke(
						payInvoice(rateLimiters),
						{
							params: { id: invoice!.id },
							body: {
								payment_method_id: body === "a" ? first.id : second.id,
							},
							context,
						},
						key,
					),
				executions: () =>
					countRows("payment_intents", "invoice_id", stripPrefix(invoice!.id)),
			};
		};

		const expectSingleExecution = async (
			route: RouteUnderTest,
			key: string,
			outcomes: { body: Body; outcome: Outcome }[],
		) => {
			const summary = JSON.stringify(
				outcomes.map(
					({ body, outcome }) =>
						`${body}:${outcome.status}:${outcome.code ?? "ok"}`,
				),
			);
			const wins = outcomes.filter(({ outcome }) => outcome.ok);
			const winnerBodies = new Set(wins.map(({ body }) => body));
			const winnerResponses = new Set(
				wins.map(({ outcome }) => `${outcome.status}:${outcome.id}`),
			);
			expect(winnerBodies.size, summary).toBe(1);
			expect(winnerResponses.size, summary).toBe(1);
			const [winnerBody] = [...winnerBodies];
			const [winner] = wins.map(({ outcome }) => outcome);
			expect(winner?.id, summary).toEqual(expect.any(String));

			for (const { body, outcome } of outcomes) {
				if (outcome.ok) continue;
				expect({ status: outcome.status, code: outcome.code }, summary).toEqual(
					body === winnerBody
						? { status: 409, code: "IDEMPOTENCY_IN_PROGRESS" }
						: { status: 400, code: "IDEMPOTENCY_KEY_REUSE" },
				);
			}

			expect(await route.executions(), summary).toBe(1);
			const record = await kit.internalAdapter.findIdempotencyRecord(
				route.scope,
				key,
			);
			expect(record?.status, summary).toBe("completed");
			expect(await route.send(winnerBody as Body, key)).toEqual(winner);
		};

		describe.each([
			["POST /refunds", refundRoute],
			["POST /payment_intents", paymentIntentCreateRoute],
			["POST /payment_intents/:id/confirm", paymentIntentConfirmRoute],
			["POST /checkout/sessions", checkoutSessionCreateRoute],
			["POST /subscriptions", subscriptionCreateRoute],
			["POST /subscription_items", subscriptionItemCreateRoute],
			["POST /subscription_items/:id/seats", subscriptionSeatAssignRoute],
			["POST /invoices/:id/pay", invoicePayRoute],
		] as const)("%s", (_name, seedRoute) => {
			test(`${CONCURRENCY} same-key requests execute once`, async () => {
				const route = await seedRoute();
				const key = `same-body-${seq}`;
				const outcomes = await Promise.all(
					Array.from({ length: CONCURRENCY }, async () => ({
						body: "a" as const,
						outcome: await route.send("a", key),
					})),
				);
				await expectSingleExecution(route, key, outcomes);
			}, 60_000);

			test(`${CONCURRENCY} same-key requests with two bodies execute once`, async () => {
				const route = await seedRoute();
				const key = `mixed-body-${seq}`;
				const outcomes = await Promise.all(
					Array.from({ length: CONCURRENCY }, async (_, index) => {
						const body: Body = index % 2 === 0 ? "a" : "b";
						return { body, outcome: await route.send(body, key) };
					}),
				);
				await expectSingleExecution(route, key, outcomes);
			}, 60_000);

			test("refuses an empty or blank key with 400 before any write", async () => {
				const route = await seedRoute();
				for (const key of ["", "   ", '"   "', '""']) {
					expect(await route.send("a", key), JSON.stringify(key)).toEqual({
						ok: false,
						status: 400,
						code: "IDEMPOTENCY_KEY_REQUIRED",
						id: null,
					});
				}
				expect(await route.executions()).toBe(0);
			}, 60_000);

			test("accepts a key of 1 and of 255 characters and replays it", async () => {
				for (const key of ["k", "k".repeat(255)]) {
					const route = await seedRoute();
					const first = await route.send("a", key);
					expect(first.ok, `${key.length}: ${first.code}`).toBe(true);
					expect(await route.send("a", key)).toEqual(first);
					expect(await route.executions()).toBe(1);
				}
			}, 60_000);

			test("refuses a key of 256 and of 10,000 characters with 400 before any write", async () => {
				const route = await seedRoute();
				for (const length of [256, 10_000]) {
					expect(
						await route.send("a", "k".repeat(length)),
						String(length),
					).toEqual({
						ok: false,
						status: 400,
						code: "IDEMPOTENCY_KEY_TOO_LONG",
						id: null,
					});
				}
				expect(await route.executions()).toBe(0);
				expect(
					await countRows("idempotency_records", "scope", route.scope),
				).toBe(0);
			}, 60_000);

			test("replays a bare key sent first as a quoted string, and the reverse", async () => {
				const bare = "8e03978e-40d5-43e8-bc93-6894a57f9324";
				const pairs: [string, string][] = [
					[`"${bare}"`, bare],
					[bare, `"${bare}"`],
				];
				for (const [first, second] of pairs) {
					const route = await seedRoute();
					const original = await route.send("a", first);
					expect(original.ok, original.code ?? "ok").toBe(true);
					expect(await route.send("a", second)).toEqual(original);
					expect(await route.executions()).toBe(1);
					expect(
						await countRows("idempotency_records", "key", bare),
						first,
					).toBe(1);
					await kit.reset();
				}
			}, 60_000);

			test("strips one pair of quotes: empty quotes are blank, 257 quoted characters fit", async () => {
				const route = await seedRoute();
				expect(await route.send("a", '""')).toEqual({
					ok: false,
					status: 400,
					code: "IDEMPOTENCY_KEY_REQUIRED",
					id: null,
				});
				const quoted = await route.send("a", `"${"q".repeat(255)}"`);
				expect(quoted.ok, quoted.code ?? "ok").toBe(true);
				expect(await route.send("a", "q".repeat(255))).toEqual(quoted);
				expect(await route.send("a", `"${"q".repeat(256)}"`)).toEqual({
					ok: false,
					status: 400,
					code: "IDEMPOTENCY_KEY_TOO_LONG",
					id: null,
				});
				expect(await route.executions()).toBe(1);
			}, 60_000);

			test("keeps a lone or unbalanced quote as part of the key", async () => {
				const route = await seedRoute();
				const unbalanced = await route.send("a", '"abc');
				expect(unbalanced.ok, unbalanced.code ?? "ok").toBe(true);
				expect(await countRows("idempotency_records", "key", '"abc')).toBe(1);
			}, 60_000);
		});

		describe.each([
			["POST /subscriptions", subscriptionCreateRoute],
			["POST /subscription_items", subscriptionItemCreateRoute],
			["POST /subscription_items/:id/seats", subscriptionSeatAssignRoute],
			["POST /invoices/:id/pay", invoicePayRoute],
		] as const)("%s", (_name, seedRoute) => {
			test("runs a request without an Idempotency-Key header once and stores no key", async () => {
				const route = await seedRoute();
				const outcome = await route.send("a", null);
				expect(outcome.ok, outcome.code ?? "ok").toBe(true);
				expect(await route.executions()).toBe(1);
				expect(
					await countRows("idempotency_records", "scope", route.scope),
				).toBe(0);
			}, 60_000);
		});

		test("a retried ALWAYS_INVOICE add-on with the same key adds one item, one invoice and one STK prompt", async () => {
			await queues.payment.obliterate({ force: true });
			const customer = await seedCustomer();
			const [plan, addOn] = await seedPrices([10_000, 4_000]);
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				phone_number: customer.phone_number ?? "+254700000000",
				provider: PaymentProviders.DARAJA,
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: plan!.id, quantity: 1 }],
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				payment_method_id: method.id,
				cancel_at_period_end: false,
			});
			const subscriptionId = stripPrefix(subscription.id);
			const periodStart = new Date(
				Math.floor(Date.now() / 1000 - 15 * 86_400) * 1000,
			);
			const periodEnd = new Date(
				Math.floor(Date.now() / 1000 + 15 * 86_400) * 1000,
			);
			await kit.pool.query(
				"update payment_intents set status = 'SUCCEEDED', completed_at = now() where subscription_id = $1",
				[subscriptionId],
			);
			await kit.pool.query(
				"update subscriptions set status = 'ACTIVE', current_period_start = $2, current_period_end = $3, billing_cycle_anchor = $2 where id = $1",
				[subscriptionId, periodStart, periodEnd],
			);
			await kit.pool.query(
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now(), finalized_at = coalesce(finalized_at, now()), period_start = $2, period_end = $3 where subscription_id = $1",
				[subscriptionId, periodStart, periodEnd],
			);
			const key = `add-on-retry-${seq}`;
			const send = () =>
				invoke(
					createSubscriptionItem(rateLimiters),
					{
						body: {
							subscription_id: subscription.id,
							price_id: addOn!.id,
							quantity: 1,
							proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
						},
						context,
					},
					key,
				);

			const first = await send();
			const retry = await send();

			const { rows } = await kit.pool.query<{ items: number; open: number }>(
				`select (select count(*)::int from subscription_items where subscription_id = $1) as items,
				        (select count(*)::int from invoices where subscription_id = $1 and status = 'OPEN') as open`,
				[subscriptionId],
			);
			const prompts = (
				await queues.payment.getJobs(["wait", "delayed", "active"])
			).filter((job) => String(job.id).startsWith("pay-init-"));
			expect({
				retry,
				items: rows[0]!.items,
				openProrationInvoices: rows[0]!.open,
				stkPrompts: prompts.length,
			}).toEqual({
				retry: first,
				items: 2,
				openProrationInvoices: 1,
				stkPrompts: 1,
			});
			expect(first.ok).toBe(true);
		}, 60_000);
	},
);
