import { randomUUID } from "node:crypto";

import { ApiError, EndpointError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	EventsEnum,
	Model,
	Price,
	Product,
	SubscriptionStatus,
	UsageAggregation,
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
import {
	createPriceTiers,
	deletePriceTiers,
	replacePriceTiers,
} from "@/core/api/routes/price-tiers/index";
import {
	getCurrentDBAdapterAsyncLocalStorage,
	runWithTransaction,
} from "@/core/context/transaction";
import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = partialFake<RateLimiters>({
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
});

type PriceTierEndpoint =
	| ReturnType<typeof createPriceTiers>
	| ReturnType<typeof replacePriceTiers>
	| ReturnType<typeof deletePriceTiers>;

const TIERS = [
	{ up_to: 10, unit_amount: 100, flat_amount: 0 },
	{ up_to: null, unit_amount: 50, flat_amount: 0 },
];
const NEW_TIERS = [
	{ up_to: 5, unit_amount: 300, flat_amount: 0 },
	{ up_to: null, unit_amount: 10, flat_amount: 0 },
];

describe.skipIf(skip !== null)(
	"price tiers of a price with live subscriptions (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentContext & { requestId: string }>({
				options: { version: "2026-11-26" },
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "price-tiers-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const call = async (
			endpoint: PriceTierEndpoint,
			priceId: string,
			body?: { tiers: typeof NEW_TIERS },
		) => {
			try {
				// SAFETY: better-call endpoints accept direct-call input objects in integration tests.
				const direct = endpoint as DirectEndpoint;
				const response = await direct({
					params: { price_id: priceId },
					body,
					context,
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new Error("expected Response");
				}
				return { status: response.status, code: null };
			} catch (error) {
				const cause = error instanceof EndpointError ? error.cause : error;
				if (!(cause instanceof ApiError)) throw error;
				return { status: cause.statusCode, code: cause.errorCode };
			}
		};

		const operations = {
			replace: (priceId: string) =>
				call(replacePriceTiers(rateLimiters), priceId, { tiers: NEW_TIERS }),
			delete: (priceId: string) =>
				call(deletePriceTiers(rateLimiters), priceId),
		};

		const seedTieredPrice = async () => {
			seq += 1;
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					currency: Currency.KES,
					type: Price.RECURRING,
					pricing_model: Model.TIERED,
					usage_aggregation: UsageAggregation.SUM,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			await kit.internalAdapter.createPriceTiers(price.id, TIERS);
			return price;
		};

		const subscribe = async (priceId: string) => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `price-tiers-${seq}@example.com`,
				first_name: "Akinyi",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
				external_id: `user_${randomUUID()}`,
			});
			return kit.internalAdapter.createSubscription({
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
		};

		const setStatus = (subscriptionId: string, status: SubscriptionStatus) =>
			kit.pool.query("update subscriptions set status = $2 where id = $1", [
				stripPrefix(subscriptionId),
				status,
			]);

		const storedTiers = async (priceId: string) =>
			(await kit.internalAdapter.findPriceTiersByPrice(priceId)).data.map(
				(tier) => [tier.up_to, tier.unit_amount],
			);

		test.for(
			[
				SubscriptionStatus.ACTIVE,
				SubscriptionStatus.TRIALING,
				SubscriptionStatus.PAST_DUE,
				SubscriptionStatus.UNPAID,
				SubscriptionStatus.PAUSED,
				SubscriptionStatus.INCOMPLETE,
			].flatMap((status) =>
				(["replace", "delete"] as const).map((operation) => ({
					status,
					operation,
				})),
			),
		)(
			"$operation of the tiers of a price a $status subscription uses answers 409",
			async ({ status, operation }) => {
				const price = await seedTieredPrice();
				const subscription = await subscribe(price.id);
				await setStatus(subscription.id, status);

				const outcome = await operations[operation](price.id);

				expect(outcome).toEqual({
					status: 409,
					code: "PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
				});
				expect(await storedTiers(price.id)).toEqual([
					[10, 100],
					[null, 50],
				]);
			},
		);

		test("adding tiers to a price a PAST_DUE subscription uses answers 409", async () => {
			const price = await seedTieredPrice();
			const subscription = await subscribe(price.id);
			await setStatus(subscription.id, SubscriptionStatus.PAST_DUE);
			await kit.internalAdapter.deletePriceTiersByPrice(price.id);

			const outcome = await call(createPriceTiers(rateLimiters), price.id, {
				tiers: NEW_TIERS,
			});

			expect(outcome).toEqual({
				status: 409,
				code: "PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
			});
			expect(await storedTiers(price.id)).toEqual([]);
		});

		test.for([
			SubscriptionStatus.CANCELED,
			SubscriptionStatus.INCOMPLETE_EXPIRED,
		])(
			"the tiers of a price only a %s subscription used can be replaced",
			async (status) => {
				const price = await seedTieredPrice();
				const subscription = await subscribe(price.id);
				await setStatus(subscription.id, status);

				const outcome = await operations.replace(price.id);

				expect(outcome).toEqual({ status: 200, code: null });
				expect(await storedTiers(price.id)).toEqual([
					[5, 300],
					[null, 10],
				]);
			},
		);

		test("a tier delete racing an uncommitted subscription on the price waits and answers 409", async () => {
			const price = await seedTieredPrice();
			const storage = await getCurrentDBAdapterAsyncLocalStorage();
			let inflight: Promise<{ status: number; code: string | null }> =
				Promise.resolve({ status: 0, code: null });

			await runWithTransaction(kit.adapter, async () => {
				await subscribe(price.id);
				inflight = storage.exit(() => operations.delete(price.id));
				const settled = inflight.then(() => true);
				for (;;) {
					const done = await Promise.race([
						settled,
						kit.pool
							.query<{ waiting: string }>(
								"select count(*) as waiting from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()",
							)
							.then((result) => Number(result.rows[0]!.waiting) > 0),
					]);
					if (done) break;
				}
			});

			expect(await inflight).toEqual({
				status: 409,
				code: "PRICE_HAS_ACTIVE_SUBSCRIPTIONS",
			});
			expect(await storedTiers(price.id)).toEqual([
				[10, 100],
				[null, 50],
			]);
		});

		test.for(["create", "replace", "delete"] as const)(
			"%s of the tiers sends price.updated with the price as stored after the change",
			async (operation) => {
				const price = await seedTieredPrice();
				if (operation === "create") {
					await kit.internalAdapter.deletePriceTiersByPrice(price.id);
				}
				const lock = kit.internalAdapter.lockPriceTiersForChange;
				const spy = vi
					.spyOn(kit.internalAdapter, "lockPriceTiersForChange")
					.mockImplementation(async (priceId) => {
						await kit.internalAdapter.updatePrice(priceId, {
							metadata: { plan: "gold" },
						});
						return lock(priceId);
					});

				const outcome =
					operation === "create"
						? await call(createPriceTiers(rateLimiters), price.id, {
								tiers: NEW_TIERS,
							})
						: await operations[operation](price.id);
				spy.mockRestore();

				expect(outcome.status).toBe(operation === "create" ? 201 : 200);
				const { rows } = await kit.pool.query<{
					data: { price: { metadata: Record<string, string> } };
				}>("select data from events where type = $1", [
					EventsEnum.PRICE_UPDATED,
				]);
				expect(rows.map((row) => row.data.price.metadata)).toEqual([
					{ plan: "gold" },
				]);
			},
		);
	},
);
