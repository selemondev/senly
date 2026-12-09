import { randomUUID } from "node:crypto";

import { CollectionMethod, Currency, Price } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createDiscount } from "@/core/api/routes/discounts/index";
import { createInvoiceItem } from "@/core/api/routes/invoice-items/index";
import { createProduct } from "@/core/api/routes/products/index";
import type { JsonRecordValue } from "@/core/db/adapters/internal/adapter-types";
import { addPrefix } from "@/core/db/utils";
import { calculateDiscountAmount } from "@/core/discounts/stack";
import type {
	DiscountResponse,
	InvoiceItemsResponse,
	ProductResponse,
} from "@/core/schemas";
import { priceCreateSchema } from "@/core/schemas";
import type {
	PaymentContext,
	PaymentRequestContext,
} from "@/core/types/context";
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

type RoutePayload = Record<string, JsonRecordValue>;
type PostEndpoint =
	| ReturnType<typeof createProduct>
	| ReturnType<typeof createInvoiceItem>
	| ReturnType<typeof createDiscount>;

describe.skipIf(skip !== null)(
	"fractional tax rates and percentage discounts (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
		let seq = 0;

		beforeAll(async () => {
			kit = await createTestDatabase();
			context = partialFake<PaymentRequestContext>({
				options: partialFake<PaymentContext["options"]>({
					version: "2026-11-26",
				}),
				version: "2026-11-26",
				appName: "test",
				baseURL: "https://merchant.example.com",
				tunnelURL: "",
				adapter: kit.adapter,
				internalAdapter: kit.internalAdapter,
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "fractional-rates-test",
				plugins: [],
				pluginEvents: {},
				logger: partialFake<PaymentContext["logger"]>({
					info: () => {},
					warn: () => {},
					error: () => {},
				}),
			});
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		const post = async <T>(
			endpoint: PostEndpoint,
			body: RoutePayload,
		): Promise<T> => {
			// SAFETY: direct-call test invocation of a better-call route endpoint.
			const call = endpoint as DirectEndpoint;
			const response = await call({
				method: "POST",
				body,
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
			});
			if (!(response instanceof Response)) {
				throw new Error("Expected Response");
			}
			const json: T = await response.json();
			return json;
		};

		const draftInvoice = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `fractional-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			return kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
		};

		const priceFor = (productId: string, unitAmount: number) =>
			kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: productId,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);

		const lineTaxFor = async (productId: string, unitAmount: number) => {
			const invoice = await draftInvoice();
			const price = await priceFor(productId, unitAmount);
			return post<InvoiceItemsResponse>(createInvoiceItem(rateLimiters), {
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Line",
				quantity: 1,
				unit_amount: unitAmount,
				currency: "KES",
			});
		};

		test("a 7.5% product taxes a 10,000 line at exactly 750 and stores 750 basis points", async () => {
			const product = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `Nigeria VAT ${randomUUID()}`,
				tax: 7.5,
			});

			const line = await lineTaxFor(product.id, 10_000);

			expect(line).toMatchObject({ amount: 10_000, tax_amount: 750 });
			const { rows } = await kit.pool.query<{ tax_basis_points: number }>(
				"select tax_basis_points from products where id = $1",
				[product.id.replace(/^prod_/, "")],
			);
			expect(rows[0]?.tax_basis_points).toBe(750);
		});

		test("a product row from before basis points still taxes at its whole percent after the upgrade", async () => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into products (id, name, normalized_name, type, tax, updated_at)
				 values ($1, $2, $2, 'service', 16, now())`,
				[id, `Legacy ${id}`],
			);
			const prefixed = addPrefix("products", id);

			const line = await lineTaxFor(prefixed, 999);
			const found = await kit.internalAdapter.findProductById(prefixed);

			expect(found?.tax).toBe(16);
			expect(line).toMatchObject({ amount: 999, tax_amount: 160 });
			const { rows } = await kit.pool.query<{
				tax_basis_points: number | null;
			}>("select tax_basis_points from products where id = $1", [id]);
			expect(rows[0]?.tax_basis_points).toBeNull();
		});

		test("a whole-rate product charges the same tax as before", async () => {
			const product = await post<ProductResponse>(createProduct(rateLimiters), {
				name: `VAT 16 ${randomUUID()}`,
				tax: 16,
			});

			const line = await lineTaxFor(product.id, 999);

			expect(product.tax).toBe(16);
			expect(line).toMatchObject({ amount: 999, tax_amount: 160 });
		});

		const discountBody = (extra: RoutePayload) => {
			seq += 1;
			return {
				code: `FRACTION${seq}${Date.now()}`,
				type: "PERCENTAGE",
				minimum_amount: 0,
				maximum_discount_amount: 0,
				...extra,
			};
		};

		test("a 12.5% discount keeps its value and takes exactly 1,000 from an 8,000 line", async () => {
			const discount = await post<DiscountResponse>(
				createDiscount(rateLimiters),
				discountBody({ percent_off: 12.5 }),
			);

			expect(discount.percent_off).toBe(12.5);
			const stored = await kit.pool.query<{
				value: number;
				percent_basis_points: number;
			}>("select value, percent_basis_points from discounts where id = $1", [
				discount.id.replace(/^di_/, ""),
			]);
			expect(stored.rows[0]).toEqual({
				value: 13,
				percent_basis_points: 1_250,
			});
			const found = await kit.internalAdapter.findDiscountById(discount.id);
			expect(found?.percent_off).toBe(12.5);
			expect(calculateDiscountAmount(discount, 8_000)).toBe(1_000);
		});

		test("a percentage discount row from before basis points still reads as its whole percent", async () => {
			const id = randomUUID();
			await kit.pool.query(
				`insert into discounts (id, code, normalized_code, type, value, percent_off,
				   minimum_amount, maximum_discount_amount, updated_at)
				 values ($1, $2, $2, 'PERCENTAGE', 10, 10, 0, 0, now())`,
				[id, `LEGACY${seq}`],
			);

			const found = await kit.internalAdapter.findDiscountById(
				addPrefix("discounts", id),
			);

			expect(found?.percent_off).toBe(10);
			expect(calculateDiscountAmount(found!, 8_000)).toBe(800);
		});

		test("a fixed amount discount keeps its whole value and leaves basis points empty", async () => {
			const discount = await post<DiscountResponse>(
				createDiscount(rateLimiters),
				discountBody({
					type: "FIXED_AMOUNT",
					amount_off: 500,
					currency: "KES",
				}),
			);

			expect(discount.amount_off).toBe(500);
			const stored = await kit.pool.query<{
				percent_basis_points: number | null;
			}>("select percent_basis_points from discounts where id = $1", [
				discount.id.replace(/^di_/, ""),
			]);
			expect(stored.rows[0]?.percent_basis_points).toBeNull();
		});

		test("a discount rejects a fractional fixed amount and a percentage with more than two decimals", async () => {
			for (const body of [
				{ type: "FIXED_AMOUNT", amount_off: 500.5, currency: "KES" },
				{ type: "PERCENTAGE", percent_off: 12.555 },
				{ type: "PERCENTAGE", percent_off: 100.01 },
				{ type: "PERCENTAGE", percent_off: 0.001 },
			]) {
				// SAFETY: direct-call test invocation of the discount creation endpoint.
				const endpoint = createDiscount(rateLimiters) as DirectEndpoint;
				const outcome = await endpoint({
					body: discountBody(body),
					context,
					asResponse: true,
				}).then(
					(response) => {
						if (!(response instanceof Response)) {
							throw new Error("Expected Response");
						}
						return response.status;
					},
					(error: { statusCode?: number; cause?: { statusCode?: number } }) =>
						error.statusCode ?? error.cause?.statusCode,
				);
				expect(outcome).toBe(400);
			}
		});
	},
);
