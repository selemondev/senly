import { ApiError } from "@senly/errors";
import {
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createPriceTiers,
	replacePriceTiers,
} from "@/core/api/routes/price-tiers/index";
import { createPrice } from "@/core/api/routes/prices/index";
import { createProduct } from "@/core/api/routes/products/index";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import type { DirectEndpoint } from "@/test-support/direct-endpoint";
import { partialFake } from "@/test-support/partial-fake";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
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

type Body = Record<string, JsonRecordValue>;

const INT32_MAX = 2_147_483_647;
const MAX_TRIAL_PERIOD_DAYS = 730;

const largestAccepted = (field: string) =>
	field === "trial_period_days" ? MAX_TRIAL_PERIOD_DAYS : INT32_MAX;

describe.skipIf(skip !== null)(
	"price, product and tier integer column limits (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let productId: string;
		let meterId: string;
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
				paymentRegistry: createTestPaymentRegistry(),
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "price-column-limits-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			});
			productId = (
				await kit.internalAdapter.createProduct(
					productCreateRequestSchema.parse({
						name: "Limits plan",
						type: Product.SERVICE,
					}),
				)
			).id;
			meterId = (
				await kit.internalAdapter.createMeter(
					meterCreateSchema.parse({
						name: "Limit calls",
						slug: "limit_calls",
						event_name: "limit.calls",
						aggregation: UsageAggregation.SUM,
						aggregation_property: "quantity",
						active: true,
					}),
				)
			).id;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const send = async (
			endpoint: DirectEndpoint,
			input: { body: Body; params?: Record<string, string> },
		) => {
			try {
				const response = await endpoint({
					...input,
					context,
					asResponse: true,
				});
				if (!(response instanceof Response)) {
					throw new TypeError("route did not return a Response");
				}
				return { status: response.status, body: await response.json() };
			} catch (error) {
				const cause = toCallError(error);
				if (cause instanceof ApiError) {
					return {
						status: Number(cause.statusCode),
						body: { error: { code: cause.errorCode } },
					};
				}
				throw error;
			}
		};

		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createPriceRoute = createPrice(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createProductRoute = createProduct(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createPriceTiersRoute = createPriceTiers(
			rateLimiters,
		) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const replacePriceTiersRoute = replacePriceTiers(
			rateLimiters,
		) as DirectEndpoint;

		const recurring = (overrides: Body) => ({
			product_id: productId,
			currency: Currency.KES,
			type: Price.RECURRING,
			unit_amount: 1_000,
			billing_interval: "MONTH",
			billing_interval_count: 1,
			...overrides,
		});

		const priceInt32Bodies = {
			billing_interval_count: (value: number) =>
				recurring({ billing_interval_count: value }),
			trial_period_days: (value: number) =>
				recurring({ trial_period_days: value }),
			"transform_quantity.divide_by": (value: number) =>
				recurring({
					pricing_model: Model.PACKAGE,
					transform_quantity: { divide_by: value, round: "UP" },
				}),
		} satisfies Record<string, (value: number) => Body>;

		const priceBigintBodies = {
			unit_amount: (value: number) => recurring({ unit_amount: value }),
			"billing_thresholds.amount_gte": (value: number) =>
				recurring({
					type: Price.METERED,
					meter_id: meterId,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
					billing_thresholds: { amount_gte: value },
				}),
		} satisfies Record<string, (value: number) => Body>;

		const productInt32Bodies = {
			billing_interval_count: (value: number) => ({
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: value,
			}),
			trial_period_days: (value: number) => ({
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
				trial_period_days: value,
			}),
			"transform_quantity.divide_by": (value: number) => ({
				pricing_model: Model.PACKAGE,
				transform_quantity: { divide_by: value, round: "UP" },
			}),
		} satisfies Record<string, (value: number) => Body>;

		const productBigintBodies = {
			unit_amount: (value: number) => ({ unit_amount: value }),
		} satisfies Record<string, (value: number) => Body>;

		const productBody = (priceData: Body) => {
			seq += 1;
			return {
				name: `Limits product ${seq}`,
				default_price_data: {
					unit_amount: 1_000,
					currency: Currency.KES,
					...priceData,
				},
			};
		};

		describe("POST /prices", () => {
			test.each(Object.entries(priceInt32Bodies))(
				"%s at 2^31 is a 400",
				async (_field, buildBody) => {
					const result = await send(createPriceRoute, {
						body: buildBody(INT32_MAX + 1),
					});

					expect(result.status).toBe(400);
					expect(result.body).toMatchObject({
						error: { code: "VALIDATION_ERROR" },
					});
				},
			);

			test.each(Object.entries(priceInt32Bodies))(
				"%s at its largest accepted value creates the price",
				async (field, buildBody) => {
					const result = await send(createPriceRoute, {
						body: buildBody(largestAccepted(field)),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "price" });
				},
			);

			test.each(Object.entries(priceBigintBodies))(
				"%s above 2^31-1 creates the price",
				async (_field, buildBody) => {
					const result = await send(createPriceRoute, {
						body: buildBody(INT32_MAX + 1),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "price" });
				},
			);

			test("transform_quantity.divide_by 2.5 is a 400", async () => {
				const result = await send(createPriceRoute, {
					body: priceInt32Bodies["transform_quantity.divide_by"](2.5),
				});

				expect(result.status).toBe(400);
			});
		});

		describe("POST /products default_price_data", () => {
			test.each(Object.entries(productInt32Bodies))(
				"%s at 2^31 is a 400",
				async (_field, buildBody) => {
					const result = await send(createProductRoute, {
						body: productBody(buildBody(INT32_MAX + 1)),
					});

					expect(result.status).toBe(400);
					expect(result.body).toMatchObject({
						error: { code: "VALIDATION_ERROR" },
					});
				},
			);

			test.each(Object.entries(productInt32Bodies))(
				"%s at its largest accepted value creates the product",
				async (field, buildBody) => {
					const result = await send(createProductRoute, {
						body: productBody(buildBody(largestAccepted(field))),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "product" });
				},
			);

			test.each(Object.entries(productBigintBodies))(
				"%s above 2^31-1 creates the product",
				async (_field, buildBody) => {
					const result = await send(createProductRoute, {
						body: productBody(buildBody(INT32_MAX + 1)),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "product" });
				},
			);

			test("transform_quantity.divide_by 2.5 is a 400", async () => {
				const result = await send(createProductRoute, {
					body: productBody(
						productInt32Bodies["transform_quantity.divide_by"](2.5),
					),
				});

				expect(result.status).toBe(400);
			});
		});

		describe("/prices/{id}/tiers", () => {
			const seedTieredPrice = async (withTiers: boolean) => {
				const price = await kit.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: productId,
						currency: Currency.KES,
						type: Price.RECURRING,
						pricing_model: Model.TIERED,
						usage_aggregation: UsageAggregation.SUM,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
				if (withTiers) {
					await kit.internalAdapter.createPriceTiers(price.id, [
						{ up_to: 10, unit_amount: 100, flat_amount: 0 },
						{ up_to: null, unit_amount: 50, flat_amount: 0 },
					]);
				}
				return price.id;
			};

			const tiersWith = (field: string, value: number) => {
				const first = { up_to: 10, unit_amount: 100, flat_amount: 0 };
				return [
					{ ...first, [field]: value },
					{ up_to: null, unit_amount: 50, flat_amount: 0 },
				];
			};

			const routes = [
				{ name: "POST", route: createPriceTiersRoute, seeded: false },
				{ name: "PUT", route: replacePriceTiersRoute, seeded: true },
			] as const;

			describe.each(routes)("$name", ({ route, seeded }) => {
				test("up_to at 2^31 is a 400", async () => {
					const priceId = await seedTieredPrice(seeded);

					const result = await send(route, {
						params: { price_id: priceId },
						body: { tiers: tiersWith("up_to", INT32_MAX + 1) },
					});

					expect(result.status).toBe(400);
					expect(result.body).toMatchObject({
						error: { code: "VALIDATION_ERROR" },
					});
					expect(
						(await kit.internalAdapter.findPriceTiersByPrice(priceId)).data,
					).toHaveLength(seeded ? 2 : 0);
				});

				test.each(["unit_amount", "flat_amount"] as const)(
					"%s above 2^31-1 is stored",
					async (field) => {
						const priceId = await seedTieredPrice(seeded);

						const result = await send(route, {
							params: { price_id: priceId },
							body: { tiers: tiersWith(field, INT32_MAX + 1) },
						});

						expect(result.status).toBeLessThan(300);
						const stored = (
							await kit.internalAdapter.findPriceTiersByPrice(priceId)
						).data;
						expect(stored[0]?.[field]).toBe(INT32_MAX + 1);
					},
				);

				test.each(["up_to", "unit_amount", "flat_amount"] as const)(
					"%s at 2^31-1 is stored",
					async (field) => {
						const priceId = await seedTieredPrice(seeded);

						const result = await send(route, {
							params: { price_id: priceId },
							body: { tiers: tiersWith(field, INT32_MAX) },
						});

						expect(result.status).toBeLessThan(300);
						const stored = (
							await kit.internalAdapter.findPriceTiersByPrice(priceId)
						).data;
						expect(stored[0]?.[field]).toBe(INT32_MAX);
					},
				);
			});
		});
	},
);
