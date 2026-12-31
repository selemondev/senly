import { ApiError, EndpointError } from "@senly/errors";
import { ioRedisAdapter } from "@senly/redis/ioredis-adapter";
import { generateSQL, generateTriggers } from "@senly/schema/engine";
import {
	CheckoutSessionStatus,
	Currency,
	Discount,
	DiscountDuration,
	Price,
	Product,
} from "@senly/shared";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createCheckoutSession,
	payCheckoutSessionByPublicToken,
} from "@/core/api/routes/checkout-sessions/index";
import { drizzleAdapter } from "@/core/db/adapters/drizzle-adapter/adapter";
import { createInternalAdapter } from "@/core/db/adapters/internal-adapter";
import type { DatabaseRuntime, MySqlPool } from "@/core/db/runtime";
import { createMySqlRuntime, createPostgresRuntime } from "@/core/db/runtime";
import { senlySchema } from "@/core/db/schema";
import { stripPrefix } from "@/core/db/utils";
import { createQueues } from "@/core/queue/queues/queue.config";
import type { CheckoutSessionResponse } from "@/core/schemas";
import {
	discountCreateRequestSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type { SenlyOptions } from "@/core/types/init";
import type {
	InternalQueues,
	PaymentCallbackJobData,
} from "@/core/types/queues.interface";
import type { RateLimiters } from "@/core/types/redis";
import { DEFAULT_VERSION } from "@/core/utils/version";
import { createSettlementFixture } from "@/test-support/configured-settlement";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import {
	createMySQLHarness,
	integrationUnavailableReason as mysqlUnavailableReason,
} from "@/test-support/mysql-harness";
import { partialFake } from "@/test-support/partial-fake";
import {
	createTestDatabase,
	integrationUnavailableReason as pgUnavailableReason,
} from "@/test-support/pg-harness";
import type { TestRedis } from "@/test-support/redis-harness";
import {
	createTestRedis,
	redisUnavailableReason,
} from "@/test-support/redis-harness";

const { settleConfiguredPrompt, settlementRegistry } =
	await createSettlementFixture();

const describeLive =
	(pgUnavailableReason() ??
	mysqlUnavailableReason() ??
	redisUnavailableReason())
		? describe.skip
		: describe;

type DialectName = "pg" | "mysql";

interface Backend {
	adapter: DBAdapter<SenlyOptions>;
	internal: InternalAdapter;
	context: PaymentContext;
}

interface StartedDatabase {
	runtime: DatabaseRuntime;
	stop: () => Promise<void>;
}

const DIALECTS: DialectName[] = ["pg", "mysql"];
const BUYERS = 20;
const PRICE = 5_000;

const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly.
const createCheckoutSessionRoute = createCheckoutSession(
	rateLimiters,
) as DirectEndpoint;
// SAFETY: better-call endpoints accept DirectEndpointInput when invoked directly.
const payCheckoutSessionRoute = payCheckoutSessionByPublicToken(
	rateLimiters,
) as DirectEndpoint;

const silent = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

type Outcome =
	| { ok: true; status: string | undefined }
	| { ok: false; code: string };

const settle = async (
	operation: () => Promise<{ status?: string }>,
): Promise<Outcome> => {
	try {
		const body = await operation();
		return { ok: true, status: body.status };
	} catch (error) {
		const cause = error instanceof EndpointError ? error.cause : error;
		if (!(cause instanceof ApiError)) throw cause;
		return { ok: false, code: String(cause.errorCode) };
	}
};

const describeOutcome = (outcome: Outcome) =>
	outcome.ok ? (outcome.status ?? "ok") : outcome.code;

const startDatabase: Record<DialectName, () => Promise<StartedDatabase>> = {
	pg: async () => {
		const kit = await createTestDatabase(undefined, () => settlementRegistry);
		return {
			runtime: await createPostgresRuntime(kit.pool, {
				portableSchema: senlySchema,
			}),
			stop: () => kit.teardown(),
		};
	},
	mysql: async () => {
		const harness = await createMySQLHarness();
		try {
			await harness.apply(
				generateSQL({ dialect: "mysql", schema: senlySchema }).sql,
			);
			await harness.apply(
				generateTriggers({ dialect: "mysql", schema: senlySchema }).sql,
			);
			return {
				runtime: await createMySqlRuntime(
					partialFake<MySqlPool>(harness.pool),
					{
						portableSchema: senlySchema,
					},
				),
				stop: () => harness.teardown(),
			};
		} catch (error) {
			await harness.teardown();
			throw error;
		}
	},
};

describeLive.each(DIALECTS)(
	"the last use of a discount code on %s goes to one of many checkouts at once",
	(dialect) => {
		let database: StartedDatabase;
		let redis: TestRedis;
		let redisClient: Redis;
		let queues: InternalQueues;
		let backend: Backend;

		beforeAll(async () => {
			[database, redis] = await Promise.all([
				startDatabase[dialect](),
				createTestRedis(),
			]);
			redisClient = new Redis({
				host: redis.host,
				port: redis.port,
				maxRetriesPerRequest: null,
			});
			queues = createQueues({
				connection: redis.connection,
				prefix: `last-use-${dialect}-${process.pid}`,
			});
			const options = partialFake<SenlyOptions>({
				version: DEFAULT_VERSION,
				redis: ioRedisAdapter({ client: redisClient }),
			});
			// SAFETY: drizzleAdapter returns a DBAdapter bound to the provided SenlyOptions.
			const adapter = drizzleAdapter(database.runtime)(
				options,
			) as DBAdapter<SenlyOptions>;
			const internal = createInternalAdapter(adapter, {
				paymentRegistry: () => settlementRegistry,
			});
			backend = {
				adapter,
				internal,
				context: partialFake<PaymentContext & { requestId: string }>({
					options,
					version: DEFAULT_VERSION,
					appName: "last-use",
					secret: "last-use-instance-secret-0123456789abcdef",
					baseURL: "https://merchant.example.com",
					tunnelURL: "",
					adapter,
					internalAdapter: internal,
					internalQueues: queues,
					paymentRegistry: settlementRegistry,
					runtimeEvents: { emit: <T>(value: T) => value },
					requestId: `last-use-${dialect}`,
					plugins: [],
					pluginEvents: {},
					logger: silent,
				}),
			};
		}, 600_000);

		afterAll(async () => {
			await Promise.allSettled(
				Object.values(queues ?? {}).map((queue) => queue.close()),
			);
			redisClient?.disconnect();
			await Promise.allSettled([database?.stop(), redis?.teardown()]);
		}, 60_000);

		let seq = 0;

		const seedPrice = async () => {
			seq += 1;
			const product = await backend.internal.createProduct(
				productCreateRequestSchema.parse({
					name: `Last use course ${seq}`,
					type: Product.SERVICE,
				}),
			);
			return backend.internal.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: PRICE,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
		};

		const seedDiscount = (percent: number) => {
			seq += 1;
			return backend.internal.createDiscount(
				discountCreateRequestSchema.parse({
					code: `LAUNCH${seq}`,
					type: Discount.PERCENTAGE,
					percent_off: percent,
					minimum_amount: 0,
					maximum_discount_amount: 0,
					max_uses: 1,
					max_uses_per_customer: 1,
					duration: DiscountDuration.ONCE,
					applies_to_all_products: true,
					applies_to_all_prices: true,
				}),
			);
		};

		const openSession = async (priceId: string, discountId: string) => {
			seq += 1;
			const phone = `+2547${String(seq).padStart(8, "0")}`;
			const customer = await backend.internal.createCustomer({
				email: `last-use-${seq}@example.com`,
				first_name: "Wanjiru",
				phone_number: phone,
			});
			// SAFETY: createCheckoutSession returns a CheckoutSessionResponse body.
			const session = (await createCheckoutSessionRoute({
				context: backend.context,
				headers: { "idempotency-key": crypto.randomUUID() },
				body: {
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/billing/success",
					cancel_url: "/billing/cancel",
					line_items: [{ price_id: priceId, quantity: 1 }],
					discounts: [{ discount_id: discountId }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			})) as CheckoutSessionResponse;
			return { customer, session, phone };
		};

		const openSessions = (priceId: string, discountId: string) =>
			Promise.all(
				Array.from({ length: BUYERS }, () => openSession(priceId, discountId)),
			);

		const pay = async (buyer: {
			session: CheckoutSessionResponse;
			phone: string;
		}) => {
			// SAFETY: payCheckoutSessionByPublicToken returns a response payload with status.
			return (await payCheckoutSessionRoute({
				context: backend.context,
				params: { token: buyer.session.public_token },
				body: { phone_number: buyer.phone },
			})) as { status?: string };
		};

		const succeeded = (
			intentId: string,
			amount: number,
		): PaymentCallbackJobData => ({
			provider: "daraja",
			provider_account_id: "600000",
			payment_intent_id: intentId,
			provider_transaction_id: `ws_CO_${intentId}`,
			provider_event_id: `EVT_${intentId}`,
			provider_event_payload_hash: `hash_${intentId}`,
			result_code: 0,
			result_description: "The service request is processed successfully.",
			amount,
		});

		const redemptionsOf = (discountId: string) =>
			backend.adapter.findMany({
				model: "discount_redemptions",
				where: [{ field: "discount_id", value: stripPrefix(discountId) }],
			});

		const intentsOf = (customerId: string) =>
			backend.adapter.findMany({
				model: "payment_intents",
				where: [{ field: "customer_id", value: stripPrefix(customerId) }],
			});

		const refundsOf = (intentId: string) =>
			backend.adapter.findMany({
				model: "refunds",
				where: [{ field: "payment_intent_id", value: stripPrefix(intentId) }],
			});

		const statusOf = async (sessionId: string) =>
			(await backend.internal.findCheckoutSessionById(stripPrefix(sessionId)))
				?.status;

		it("20 sessions that a max_uses=1 code brings to KES 0 complete once and the other 19 are refused with DISCOUNT_NOT_APPLICABLE", async () => {
			const price = await seedPrice();
			const discount = await seedDiscount(100);
			const buyers = await openSessions(price.id, discount.id);

			const outcomes = await Promise.all(
				buyers.map((buyer) => settle(() => pay(buyer))),
			);

			const completed = outcomes.flatMap((outcome, index) =>
				outcome.ok && outcome.status === "not_required" ? [index] : [],
			);
			const refused = outcomes.flatMap((outcome) =>
				outcome.ok ? [] : [outcome.code],
			);
			const redemptions = await redemptionsOf(discount.id);
			const states = await Promise.all(
				buyers.map((buyer) => statusOf(buyer.session.id)),
			);
			const winner = buyers[completed[0] ?? -1];
			expect(completed).toHaveLength(1);
			expect(refused).toEqual(
				Array.from({ length: BUYERS - 1 }, () => "DISCOUNT_NOT_APPLICABLE"),
			);
			expect(redemptions).toHaveLength(1);
			expect(redemptions[0]).toMatchObject({
				customer_id: stripPrefix(winner?.customer.id ?? ""),
				discount_amount: PRICE,
			});
			expect(
				states.filter((state) => state === CheckoutSessionStatus.COMPLETE),
			).toHaveLength(1);
			expect(
				states.filter((state) => state === CheckoutSessionStatus.OPEN),
			).toHaveLength(BUYERS - 1);
			for (const buyer of buyers) {
				expect(await intentsOf(buyer.customer.id)).toEqual([]);
			}
		}, 120_000);

		it("20 sessions paid at once with a max_uses=1 code complete one discounted session, refund the other 19 payments in full and refuse a later buyer", async () => {
			const price = await seedPrice();
			const discount = await seedDiscount(50);
			const buyers = await openSessions(price.id, discount.id);
			const prompts = await Promise.all(
				buyers.map((buyer) => settle(() => pay(buyer))),
			);
			expect(prompts.map(describeOutcome)).toEqual(
				Array.from({ length: BUYERS }, () => "pending"),
			);
			const intents = await Promise.all(
				buyers.map(async (buyer) => {
					const [intent] = await intentsOf(buyer.customer.id);
					if (!intent) throw new Error("a paid session made no intent");
					return intent;
				}),
			);

			await Promise.all(
				intents.map((intent) =>
					settleConfiguredPrompt(
						backend.context,
						succeeded(intent.id, intent.amount),
					),
				),
			);

			const redemptions = await redemptionsOf(discount.id);
			const settled = await Promise.all(
				buyers.map(async (buyer, index) => ({
					customerId: stripPrefix(buyer.customer.id),
					status: await statusOf(buyer.session.id),
					refunds: await refundsOf(intents[index]?.id ?? ""),
				})),
			);
			const redeemed = settled.filter(
				(buyer) => buyer.status === CheckoutSessionStatus.COMPLETE,
			);
			const unredeemed = settled.filter(
				(buyer) => buyer.status !== CheckoutSessionStatus.COMPLETE,
			);
			const unrefunded = settled.filter((buyer) => buyer.refunds.length === 0);

			expect(intents.map((intent) => intent.amount)).toEqual(
				Array.from({ length: BUYERS }, () => PRICE / 2),
			);
			expect(redemptions).toHaveLength(1);
			expect(redemptions[0]?.discount_amount).toBe(PRICE / 2);
			expect(redeemed.map((buyer) => buyer.customerId)).toEqual(
				redemptions.map((redemption) => redemption.customer_id),
			);
			expect(unredeemed).toHaveLength(BUYERS - 1);
			for (const buyer of unredeemed) {
				expect(buyer.status).toBe(CheckoutSessionStatus.EXPIRED);
				expect(buyer.refunds.map((refund) => refund.amount)).toEqual([
					PRICE / 2,
				]);
			}
			expect(unrefunded.map((buyer) => buyer.customerId)).toEqual(
				redemptions.map((redemption) => redemption.customer_id),
			);

			const later = await settle(async () =>
				pay(await openSession(price.id, discount.id)),
			);
			expect(later).toEqual({ ok: false, code: "DISCOUNT_NOT_APPLICABLE" });
		}, 180_000);
	},
);
