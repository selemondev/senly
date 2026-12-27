import { ApiError, EndpointError } from "@senly/errors";
import {
	CheckoutSessionMode,
	CollectionMethod,
	Currency,
	PaymentIntentStatus,
	Price,
	Product,
	ProrationBehavior,
	RefundStatus,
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

import { router } from "@/core/api";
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
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import type { ModelName } from "@/core/db/hooks/model-map";
import { stripPrefix } from "@/core/db/utils";
import { purgeExpiredIdempotencyRecords } from "@/core/idempotency";
import { createQueues } from "@/core/queue/queues/queue.config";
import { createRuntimeEvents } from "@/core/runtime/events";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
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
const CONCURRENCY = 20;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type RouteEndpoint =
	| ReturnType<typeof createRefund>
	| ReturnType<typeof createPaymentIntent>
	| ReturnType<typeof confirmPaymentIntent>
	| ReturnType<typeof createCheckoutSession>
	| ReturnType<typeof createSubscription>
	| ReturnType<typeof createSubscriptionItem>
	| ReturnType<typeof assignSubscriptionSeat>
	| ReturnType<typeof payInvoice>;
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
	endpoint: RouteEndpoint,
	input: DirectEndpointInput,
	key: string | null,
): Promise<Outcome> => {
	try {
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const directEndpoint = endpoint as DirectEndpoint;
		// SAFETY: passing asResponse: true instructs better-call to return a Fetch Response.
		const response = (await directEndpoint({
			...input,
			request: new Request("https://merchant.example.com", {
				method: "POST",
				headers: key === null ? {} : { "idempotency-key": key },
			}),
			asResponse: true,
		})) as Response;
		// SAFETY: API route responses are JSON objects with optional id, code, or error.code.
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
			stubDarajaCollectEnv();
			vi.stubEnv("DARAJA_INITIATOR_NAME", "testapi");
			vi.stubEnv("DARAJA_SECURITY_CREDENTIAL", "credential");
			[kit, redis] = await Promise.all([
				createTestDatabase(),
				createTestRedis(),
			]);
			queues = createQueues({
				connection: redis.connection,
				prefix: `idempotency-routes-${process.pid}`,
			});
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
				internalAdapter: kit.internalAdapter,
				paymentRegistry: createTestPaymentRegistry(),
				internalQueues: queues,
				runtimeEvents: createRuntimeEvents(),
				requestId: "idempotency-routes-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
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

		const countRows = async (model: ModelName, field: string, value: string) =>
			(await kit.adapter.findMany({ model, where: [{ field, value }] })).length;

		const refundRoute = async (): Promise<RouteUnderTest> => {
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
								provider: "DARAJA",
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
				provider: "DARAJA",
			});
			return {
				scope: `payment_intent.confirm:${intent.id}`,
				send: (body, key) =>
					invoke(
						confirmPaymentIntent(rateLimiters),
						{
							params: { id: intent.id },
							query: {},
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
				payer: { type: "phone", value: "+254711111111" },
				provider: "DARAJA",
			});
			const second = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: { type: "phone", value: "+254722222222" },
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
						: { status: 422, code: "IDEMPOTENCY_KEY_REUSE" },
				);
			}

			expect(await route.executions(), summary).toBe(1);
			const record = await kit.internalAdapter.findIdempotencyRecord(
				route.scope,
				key,
			);
			expect(record?.status, summary).toBe("completed");
			if (!winnerBody) throw new Error(summary);
			expect(await route.send(winnerBody, key)).toEqual(winner);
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
			test("refuses a request without an Idempotency-Key header and runs nothing", async () => {
				const route = await seedRoute();
				const outcome = await route.send("a", null);
				expect({ status: outcome.status, code: outcome.code }).toEqual({
					status: 400,
					code: "IDEMPOTENCY_KEY_REQUIRED",
				});
				expect(await route.executions()).toBe(0);
				expect(
					await countRows("idempotency_records", "scope", route.scope),
				).toBe(0);
			}, 60_000);
		});

		test("a retried ALWAYS_INVOICE add-on with the same key adds one item and one invoice without a phone prompt", async () => {
			await queues.payment.obliterate({ force: true });
			const customer = await seedCustomer();
			const [plan, addOn] = await seedPrices([10_000, 4_000]);
			const method = await kit.internalAdapter.createPaymentMethod({
				customer_id: customer.id,
				payer: {
					type: "phone",
					value: customer.phone_number ?? "+254700000000",
				},
				provider: "DARAJA",
			});
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: plan!.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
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
				"update invoices set status = 'PAID', amount_paid = total, amount_due = 0, paid_at = now(), finalized_at = coalesce(finalized_at, now()), number = coalesce(number, 'INV-T' || substr(md5(id::text), 1, 8)), period_start = $2, period_end = $3 where subscription_id = $1",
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
			).filter((job) => job.name === "payment:attempt_send");
			expect({
				retry,
				items: rows[0]!.items,
				openProrationInvoices: rows[0]!.open,
				stkPrompts: prompts.length,
			}).toEqual({
				retry: first,
				items: 2,
				openProrationInvoices: 1,
				stkPrompts: 0,
			});
			expect(first.ok).toBe(true);
		}, 60_000);
		describe("requests that fail after claiming their key", () => {
			const post = async (path: string, body: UnknownRecord, key: string) => {
				const response = await router(
					{
						...context,
						options: { ...context.options, rateLimit: { enabled: false } },
					},
					{ routeServerOnly: "all" },
				).handler(
					new Request(`https://merchant.example.com${path}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"idempotency-key": key,
						},
						body: JSON.stringify(body),
					}),
				);
				// SAFETY: router JSON responses are objects with optional id or error.code.
				const parsedBody = (await response.json()) as {
					id?: string;
					error?: { code?: string };
				};
				return {
					status: response.status,
					body: parsedBody,
				};
			};

			const refuseWrite = async (
				table: "checkout_sessions" | "subscriptions",
				send: () => ReturnType<typeof post>,
			) => {
				await kit.pool.query(
					`create function refuse_insert() returns trigger language plpgsql as $$
					 begin
					   raise exception 'insert into % failed with params %', tg_table_name, new.metadata;
					 end $$;
					 create trigger refuse_insert before insert on ${table}
					 for each row execute function refuse_insert()`,
				);
				try {
					return await send();
				} finally {
					await kit.pool.query(
						`drop trigger refuse_insert on ${table}; drop function refuse_insert()`,
					);
				}
			};

			const succeededIntent = async () => {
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
				return intent;
			};

			test("a refund write Postgres refuses stores only the response the client got and replays it", async () => {
				const intent = await succeededIntent();
				const body = {
					payment_intent_id: intent.id,
					amount: 10_000,
					description: "Refund for Achieng Otieno\u0000",
					metadata: { phone: "+254712345678" },
				};

				const first = await post("/refunds", body, "refused-by-postgres");
				const record = await kit.internalAdapter.findIdempotencyRecord(
					`refund.create:${intent.id}`,
					"refused-by-postgres",
				);
				const retry = await post("/refunds", body, "refused-by-postgres");

				expect(first.status).toBe(500);
				expect(first.body.error?.code).toBe("INTERNAL_SERVER_ERROR");
				expect(record?.error_body ?? "").not.toMatch(
					/insert|params|refunds|Achieng|254712345678/i,
				);
				expect(JSON.parse(record?.error_body ?? "null")).toEqual(first.body);
				expect(retry).toEqual(first);
			}, 60_000);

			test("a refused refund amount is refused again on a retry with the same key and creates no refund", async () => {
				const intent = await succeededIntent();
				const body = { payment_intent_id: intent.id, amount: 90_000 };

				const first = await post("/refunds", body, "too-much");
				const retry = await post("/refunds", body, "too-much");

				expect(first.status).toBe(409);
				expect(first.body.error?.code).toBe("REFUND_AMOUNT_EXCEEDS_PAYMENT");
				expect({
					status: retry.status,
					code: retry.body.error?.code,
				}).toEqual({ status: 409, code: "REFUND_AMOUNT_EXCEEDS_PAYMENT" });
				expect(
					await countRows(
						"refunds",
						"payment_intent_id",
						stripPrefix(intent.id),
					),
				).toBe(0);
			}, 60_000);

			test("a refund refused while another is in flight runs once that refund ends", async () => {
				const intent = await succeededIntent();
				const inFlight = await post(
					"/refunds",
					{ payment_intent_id: intent.id, amount: 10_000 },
					"first-refund",
				);
				const body = { payment_intent_id: intent.id, amount: 20_000 };

				const refused = await post("/refunds", body, "second-refund");
				const canceled = await kit.internalAdapter.updateRefundStatusIfCurrent(
					inFlight.body.id ?? "",
					[RefundStatus.PENDING, RefundStatus.PROCESSING],
					{ status: RefundStatus.CANCELED, canceled_at: new Date() },
				);
				expect(canceled?.status).toBe(RefundStatus.CANCELED);
				const retry = await post("/refunds", body, "second-refund");

				expect(refused.body.error?.code).toBe("REFUND_ALREADY_IN_FLIGHT");
				expect(retry.status).toBe(201);
				expect(retry.body.id).toEqual(expect.any(String));
			}, 60_000);

			test("a payment intent write Postgres refuses replays its stored error", async () => {
				const customer = await seedCustomer();
				const body = {
					amount: 10_000,
					currency: Currency.KES,
					customer_id: customer.id,
					phone_number: customer.phone_number ?? "+254700000000",
					provider: "DARAJA",
					description: "School fees for Achieng\u0000",
				};

				const first = await post("/payment_intents", body, "pi-refused");
				const retry = await post("/payment_intents", body, "pi-refused");

				expect(first.status).toBe(500);
				expect(retry).toEqual(first);
			}, 60_000);

			test("a checkout session write Postgres refuses replays its stored error instead of reporting it in progress", async () => {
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
				const body = {
					mode: CheckoutSessionMode.PAYMENT,
					customer_id: customer.id,
					success_url: "/billing/success",
					cancel_url: "/billing/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					metadata: { note: "Achieng" },
				};

				const send = () => post("/checkout/sessions", body, "cs-refused");
				const first = await refuseWrite("checkout_sessions", send);
				const retry = await send();

				expect(first.status).toBe(500);
				expect(retry).toEqual(first);
			}, 60_000);

			test("a subscription write Postgres refuses stores only the response the client got and replays it", async () => {
				const customer = await seedCustomer();
				const [monthly] = await seedPrices([30_000]);
				const body = {
					customer_id: customer.id,
					items: [{ price_id: monthly!.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 7,
					metadata: { note: "Achieng Otieno", phone: "+254712345678" },
				};

				const send = () => post("/subscriptions", body, "sub-refused");
				const first = await refuseWrite("subscriptions", send);
				const record = await kit.internalAdapter.findIdempotencyRecord(
					`subscription.create:${customer.id}`,
					"sub-refused",
				);
				const retry = await send();

				expect(first.status).toBe(500);
				expect(first.body.error?.code).toBe("INTERNAL_SERVER_ERROR");
				expect(record?.error_body ?? "").not.toMatch(
					/insert|params|subscriptions|Achieng|254712345678/i,
				);
				expect(JSON.parse(record?.error_body ?? "null")).toEqual(first.body);
				expect(retry).toEqual(first);
				expect(
					await countRows(
						"subscriptions",
						"customer_id",
						stripPrefix(customer.id),
					),
				).toBe(0);
			}, 60_000);

			test("purges expired records in bounded batches and keeps live ones", async () => {
				const now = new Date();
				const past = new Date(now.getTime() - 60_000);
				const future = new Date(now.getTime() + 60 * 60_000);
				const rows = Array.from({ length: 2_005 }, (_, index) => ({
					key: `expired-${index}`,
					expires_at: past,
				})).concat([
					{ key: "live-1", expires_at: future },
					{ key: "live-2", expires_at: future },
				]);
				for (const row of rows) {
					await kit.internalAdapter.createIdempotencyRecord({
						scope: "purge.test",
						key: row.key,
						request_hash: "hash",
						status: "completed",
						expires_at: row.expires_at,
					});
				}
				const remaining = () =>
					kit.adapter.count({
						model: "idempotency_records",
						where: [{ field: "scope", value: "purge.test" }],
					});

				const firstRun = await purgeExpiredIdempotencyRecords(context, {
					now,
					batchSize: 1_000,
					maxBatches: 2,
				});
				const afterFirst = await remaining();
				const secondRun = await purgeExpiredIdempotencyRecords(context, {
					now,
					batchSize: 1_000,
					maxBatches: 2,
				});

				expect(firstRun).toBe(2_000);
				expect(afterFirst).toBe(7);
				expect(secondRun).toBe(5);
				expect(await remaining()).toBe(2);
				expect(
					await kit.internalAdapter.findIdempotencyRecord(
						"purge.test",
						"live-1",
					),
				).not.toBeNull();
			}, 120_000);
		});
	},
);
