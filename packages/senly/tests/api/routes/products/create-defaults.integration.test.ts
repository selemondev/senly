import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createPrice } from "@/core/api/routes/prices/index";
import { createProduct } from "@/core/api/routes/products/index";
import type { PriceResponse, ProductResponse } from "@/core/schemas";
import type { PaymentContext } from "@/core/types/context";
import type { RateLimiters } from "@/core/types/redis";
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

type DirectEndpoint = (input: Record<string, unknown>) => Promise<unknown>;

describe.skipIf(skip !== null)(
	"product and price create defaults (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = {
				options: { version: "2026-08-27" },
				version: "2026-08-27",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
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
	},
);
