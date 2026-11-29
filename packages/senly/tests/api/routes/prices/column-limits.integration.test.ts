import { EndpointError } from "@senly/errors";
import {
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import {
	createPriceTiers,
	replacePriceTiers,
} from "@/core/api/routes/price-tiers/index";
import { createPrice } from "@/core/api/routes/prices/index";
import { createProduct } from "@/core/api/routes/products/index";
import {
	meterCreateSchema,
	priceCreateSchema,
	productCreateRequestSchema,
} from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

const failureOf = (error: unknown) => {
	const cause = error instanceof EndpointError ? error.cause : error;
	// SAFETY: both APIError classes expose statusCode and a code.
	const { statusCode, errorCode, body } = cause as {
		statusCode?: unknown;
		errorCode?: string;
		body?: { code?: string };
	};
	if (typeof statusCode !== "number") throw error;
	return {
		status: statusCode,
		body: { error: { code: errorCode ?? body?.code } },
	};
};

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;
type Body = Record<string, unknown>;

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
			context = {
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
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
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
			endpoint: unknown,
			input: { body: Body; params?: Record<string, string> },
		) => {
			try {
				const response = (await (endpoint as DirectEndpoint)({
					...input,
					context,
					asResponse: true,
				})) as Response;
				return { status: response.status, body: await response.json() };
			} catch (error) {
				return failureOf(error);
			}
		};

		const recurring = (overrides: Body): Body => ({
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

		const productBody = (priceData: Body): Body => {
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
					const result = await send(createPrice(rateLimiters), {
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
					const result = await send(createPrice(rateLimiters), {
						body: buildBody(largestAccepted(field)),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "price" });
				},
			);

			test.each(Object.entries(priceBigintBodies))(
				"%s above 2^31-1 creates the price",
				async (_field, buildBody) => {
					const result = await send(createPrice(rateLimiters), {
						body: buildBody(INT32_MAX + 1),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "price" });
				},
			);

			test("transform_quantity.divide_by 2.5 is a 400", async () => {
				const result = await send(createPrice(rateLimiters), {
					body: priceInt32Bodies["transform_quantity.divide_by"](2.5),
				});

				expect(result.status).toBe(400);
			});
		});

		describe("POST /products default_price_data", () => {
			test.each(Object.entries(productInt32Bodies))(
				"%s at 2^31 is a 400",
				async (_field, buildBody) => {
					const result = await send(createProduct(rateLimiters), {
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
					const result = await send(createProduct(rateLimiters), {
						body: productBody(buildBody(largestAccepted(field))),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "product" });
				},
			);

			test.each(Object.entries(productBigintBodies))(
				"%s above 2^31-1 creates the product",
				async (_field, buildBody) => {
					const result = await send(createProduct(rateLimiters), {
						body: productBody(buildBody(INT32_MAX + 1)),
					});

					expect(result.status).toBe(201);
					expect(result.body).toMatchObject({ object: "product" });
				},
			);

			test("transform_quantity.divide_by 2.5 is a 400", async () => {
				const result = await send(createProduct(rateLimiters), {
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
				{ name: "POST", endpoint: createPriceTiers, seeded: false },
				{ name: "PUT", endpoint: replacePriceTiers, seeded: true },
			] as const;

			describe.each(routes)("$name", ({ endpoint, seeded }) => {
				test("up_to at 2^31 is a 400", async () => {
					const priceId = await seedTieredPrice(seeded);

					const result = await send(endpoint(rateLimiters), {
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

						const result = await send(endpoint(rateLimiters), {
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

				test.each(["up_to", "unit_amount", "flat_amount"])(
					"%s at 2^31-1 is stored",
					async (field) => {
						const priceId = await seedTieredPrice(seeded);

						const result = await send(endpoint(rateLimiters), {
							params: { price_id: priceId },
							body: { tiers: tiersWith(field, INT32_MAX) },
						});

						expect(result.status).toBeLessThan(300);
						const stored = (
							await kit.internalAdapter.findPriceTiersByPrice(priceId)
						).data;
						expect(stored[0]?.[field as "up_to"]).toBe(INT32_MAX);
					},
				);
			});
		});
	},
);
