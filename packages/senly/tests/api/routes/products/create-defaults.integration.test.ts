import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createPrice } from "@/core/api/routes/prices/index";
import { createProduct, updateProduct } from "@/core/api/routes/products/index";
import { stripPrefix } from "@/core/db/utils";
import type { PriceResponse, ProductResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
import { createTestPaymentRegistry } from "@/test-support/payment-registry";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit } from "../../../metering/kit";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(async () => ({}));
const rateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
} as unknown as RateLimiters;

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"product and price create defaults (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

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
				requestId: "create-defaults-test",
				plugins: [],
				pluginEvents: {},
				logger: {
					debug: () => {},
					info: () => {},
					warn: () => {},
					error: () => {},
				},
			} as unknown as PaymentContext;
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const post = async <T>(
			endpoint: unknown,
			body: Record<string, unknown>,
		) => {
			const response = (await (endpoint as DirectEndpoint)({
				body,
				context,
				asResponse: true,
			})) as Response;
			return (await response.json()) as T;
		};

		test("a product without a type is a service, and its price rounds usage up", async () => {
			const product = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
				default_price_data: {
					unit_amount: 100,
					currency: "KES",
					transform_quantity: { divide_by: 10 },
				},
			});

			expect(product.type).toBe("service");
			expect(product.default_price?.transform_quantity).toEqual({
				divide_by: 10,
				round: "UP",
			});
		});

		test("a price with transform_quantity but no round rounds up", async () => {
			const product = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
			});

			const price = await post<PriceResponse>(createPrice(rateLimiters), {
				product_id: product.id,
				unit_amount: 100,
				currency: "KES",
				transform_quantity: { divide_by: 10 },
			});

			expect(price.transform_quantity).toEqual({ divide_by: 10, round: "UP" });
		});

		test("a product returns its tax rate, and 0 when created without one", async () => {
			const taxed = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
				tax: 16,
			});
			const untaxed = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
			});

			expect(taxed.tax).toBe(16);
			expect(untaxed.tax).toBe(0);
			expect(
				(await context.internalAdapter.findProductById(taxed.id))?.tax,
			).toBe(16);
		});

		test("a product keeps a fractional tax rate exactly and stores it as basis points", async () => {
			const nigeria = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
				tax: 7.5,
			});
			const finer = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
				tax: 16.25,
			});
			const whole = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Plan ${randomUUID()}`,
				tax: 16,
			});

			expect(nigeria.tax).toBe(7.5);
			expect(finer.tax).toBe(16.25);
			expect(whole.tax).toBe(16);
			expect(
				(await context.internalAdapter.findProductById(nigeria.id))?.tax,
			).toBe(7.5);
			const stored = await kit.pool.query<{ tax_basis_points: number }>(
				"select tax_basis_points from products where id = any($1::uuid[]) order by tax_basis_points",
				[
					[nigeria.id, finer.id, whole.id].map((id) =>
						id.replace(/^prod_/, ""),
					),
				],
			);
			expect(stored.rows.map((row) => row.tax_basis_points)).toEqual([
				750, 1_600, 1_625,
			]);
		});

		test("a tax rate with more than two decimals or above 100 is rejected", async () => {
			for (const tax of [7.555, 100.01, -1]) {
				const response = (await (
					createProduct(rateLimiters) as unknown as DirectEndpoint
				)({
					body: { name: `Plan ${randomUUID()}`, tax },
					context,
					asResponse: true,
				}).catch((error: unknown) => error)) as
					| Response
					| { statusCode?: number };
				const status =
					response instanceof Response ? response.status : response.statusCode;
				expect(status).toBe(400);
			}
		});

		describe("default_price_data.billing_thresholds", () => {
			const send = async (
				endpoint: unknown,
				input: Record<string, unknown>,
			): Promise<{
				status: number | undefined;
				json: ProductResponse & { error?: { code: string } };
			}> => {
				const response = (await (endpoint as DirectEndpoint)({
					...input,
					context,
					asResponse: true,
				}).catch((error: unknown) => error)) as
					| Response
					| { cause?: { statusCode?: number; errorCode?: string } };
				return response instanceof Response
					? { status: response.status, json: await response.json() }
					: {
							status: response.cause?.statusCode,
							json: {
								error: { code: response.cause?.errorCode ?? "" },
							} as ProductResponse & { error: { code: string } },
						};
			};

			const meteredPriceData = async (pricingModel: string) => {
				const meter = await createMeteringKit(kit).seedMeter();
				return {
					unit_amount: 5,
					currency: "KES",
					type: "METERED",
					pricing_model: pricingModel,
					meter_id: meter.id,
					usage_aggregation: "SUM",
					billing_interval: "MONTH",
					billing_interval_count: 1,
					billing_thresholds: { amount_gte: 500 },
				};
			};

			const storedThreshold = async (priceId: string | undefined) => {
				const { rows } = await kit.pool.query<{ amount_gte: number | null }>(
					"select billing_threshold_amount_gte as amount_gte from prices where id = $1",
					[stripPrefix(priceId ?? "")],
				);
				return rows[0]?.amount_gte;
			};

			test("a product created with a KES 500 threshold on its default price stores and returns it", async () => {
				const created = await send(createProduct(rateLimiters), {
					body: {
						name: `Calls ${randomUUID()}`,
						default_price_data: await meteredPriceData("PER_UNIT"),
					},
				});

				expect(created.status, JSON.stringify(created.json)).toBe(201);
				expect(created.json.default_price?.billing_thresholds).toEqual({
					amount_gte: 500,
				});
				expect(await storedThreshold(created.json.default_price?.id)).toBe(500);
			});

			test("a product updated with a KES 500 threshold on a new default price stores and returns it", async () => {
				const product = await post<ProductResponse>(
					createProduct(rateLimiters),
					{
						name: `Calls ${randomUUID()}`,
					},
				);

				const updated = await send(updateProduct(rateLimiters), {
					params: { id: product.id },
					body: { default_price_data: await meteredPriceData("PER_UNIT") },
				});

				expect(updated.status, JSON.stringify(updated.json)).toBe(200);
				expect(updated.json.default_price?.billing_thresholds).toEqual({
					amount_gte: 500,
				});
				expect(await storedThreshold(updated.json.default_price?.id)).toBe(500);
			});

			test("a threshold on a VOLUME default price is refused with 400 BILLING_THRESHOLDS_NOT_SUPPORTED", async () => {
				const refused = await send(createProduct(rateLimiters), {
					body: {
						name: `Calls ${randomUUID()}`,
						default_price_data: await meteredPriceData("VOLUME"),
					},
				});

				expect(refused.status, JSON.stringify(refused.json)).toBe(400);
				expect(refused.json.error?.code).toBe(
					"BILLING_THRESHOLDS_NOT_SUPPORTED",
				);
			});
		});
	},
);
