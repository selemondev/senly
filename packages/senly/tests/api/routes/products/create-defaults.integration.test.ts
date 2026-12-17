import { randomUUID } from "node:crypto";

import { ApiError } from "@senly/errors";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { toCallError } from "@/core/api";
import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import type { RateLimitResult } from "@/core/api/middlewares/rate-limit";
import { createPrice } from "@/core/api/routes/prices/index";
import { createProduct, updateProduct } from "@/core/api/routes/products/index";
import type { UnknownRecord } from "@/core/db/adapters/internal/adapter-types";
import { stripPrefix } from "@/core/db/utils";
import type { PriceResponse, ProductResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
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

import { createMeteringKit } from "../../../metering/kit";

const skip = integrationUnavailableReason();
const passthrough = createPaymentMiddleware(
	async (): Promise<RateLimitResult> => ({}),
);
const rateLimiters: RateLimiters = {
	read: passthrough,
	create: passthrough,
	update: passthrough,
	delete: passthrough,
	validate: passthrough,
};

describe.skipIf(skip !== null)(
	"product and price create defaults (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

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
				requestId: "create-defaults-test",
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

		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createProductRoute = createProduct(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const createPriceRoute = createPrice(rateLimiters) as DirectEndpoint;
		// SAFETY: createPaymentEndpoint returns a callable endpoint matching DirectEndpoint.
		const updateProductRoute = updateProduct(rateLimiters) as DirectEndpoint;

		const post = async <T>(
			endpoint: DirectEndpoint,
			body: UnknownRecord,
		): Promise<T> => {
			const response = await endpoint({
				body,
				context,
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new Error("Expected Response from endpoint");
			}
			// SAFETY: callers specify the route's JSON response type.
			return (await response.json()) as T;
		};

		test("a product without a type is a service, and its price rounds usage up", async () => {
			const product = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
				default_price_data: {
					unit_amount: 100,
					currency: "KES",
					pricing_model: "PACKAGE",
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
			const product = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
			});

			const price = await post<PriceResponse>(createPriceRoute, {
				product_id: product.id,
				unit_amount: 100,
				currency: "KES",
				pricing_model: "PACKAGE",
				transform_quantity: { divide_by: 10 },
			});

			expect(price.transform_quantity).toEqual({ divide_by: 10, round: "UP" });
		});

		test("a product returns its tax rate, and 0 when created without one", async () => {
			const taxed = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
				tax: 16,
			});
			const untaxed = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
			});

			expect(taxed.tax).toBe(16);
			expect(untaxed.tax).toBe(0);
			expect(
				(await context.internalAdapter.findProductById(taxed.id))?.tax,
			).toBe(16);
		});

		test("a product keeps a fractional tax rate exactly and stores it as basis points", async () => {
			const nigeria = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
				tax: 7.5,
			});
			const finer = await post<ProductResponse>(createProductRoute, {
				name: `Plan ${randomUUID()}`,
				tax: 16.25,
			});
			const whole = await post<ProductResponse>(createProductRoute, {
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
				let status: number | undefined;
				try {
					const response = await createProductRoute({
						body: { name: `Plan ${randomUUID()}`, tax },
						context,
						asResponse: true,
					});
					if (response instanceof Response) {
						status = response.status;
					}
				} catch (error) {
					// SAFETY: validation rejections from the endpoint expose a numeric statusCode.
					status = (error as { statusCode?: number }).statusCode;
				}
				expect(status).toBe(400);
			}
		});

		describe("default price settings", () => {
			type ResultJson = Pick<Partial<ProductResponse>, "default_price"> & {
				error?: { code: string };
			};
			const send = async (
				endpoint: DirectEndpoint,
				input: DirectEndpointInput,
			): Promise<{
				status: number;
				json: ResultJson;
			}> => {
				try {
					const response = await endpoint({
						...input,
						context,
						asResponse: true,
					});
					if (response instanceof Response) {
						// SAFETY: Only the optional default price and error envelope are read.
						const json = (await response.json()) as ResultJson;
						return { status: response.status, json };
					}
					throw new Error("Expected Response from endpoint");
				} catch (error) {
					const cause = toCallError(error);
					if (!(cause instanceof ApiError)) throw error;
					return {
						status: Number(cause.statusCode),
						json: { error: { code: cause.errorCode } },
					};
				}
			};

			test.each(["FLAT", "PER_UNIT", "TIERED", "VOLUME", "PACKAGE"])(
				"%s rejects an incompatible package size on prices and product defaults",
				async (model) => {
					const product = await post<ProductResponse>(createProductRoute, {
						name: `Plan ${randomUUID()}`,
					});
					const price: UnknownRecord = {
						currency: "KES",
						unit_amount: model === "TIERED" || model === "VOLUME" ? 0 : 100,
						pricing_model: model,
						usage_aggregation: "SUM",
					};
					if (model !== "PACKAGE") price.transform_quantity = { divide_by: 10 };
					const refused = {
						status: 400,
						json: { error: { code: "VALIDATION_ERROR" } },
					};
					expect(
						await send(createPriceRoute, {
							body: { product_id: product.id, ...price },
						}),
					).toMatchObject(refused);
					expect(
						await send(createProductRoute, {
							body: { name: `Plan ${randomUUID()}`, default_price_data: price },
						}),
					).toMatchObject(refused);
					expect(
						await send(updateProductRoute, {
							params: { id: product.id },
							body: { default_price_data: price },
						}),
					).toMatchObject(refused);
				},
			);

			test("a new default package price keeps the chosen rounding", async () => {
				const product = await post<ProductResponse>(createProductRoute, {
					name: `Plan ${randomUUID()}`,
				});
				const updated = await send(updateProductRoute, {
					params: { id: product.id },
					body: {
						default_price_data: {
							unit_amount: 100,
							currency: "KES",
							pricing_model: "PACKAGE",
							transform_quantity: { divide_by: 10, round: "NEAREST" },
						},
					},
				});
				expect(updated.status).toBe(200);
				expect(updated.json.default_price?.transform_quantity).toEqual({
					divide_by: 10,
					round: "NEAREST",
				});
			});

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
				const created = await send(createProductRoute, {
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
				const product = await post<ProductResponse>(createProductRoute, {
					name: `Calls ${randomUUID()}`,
				});

				const updated = await send(updateProductRoute, {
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
				const refused = await send(createProductRoute, {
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
