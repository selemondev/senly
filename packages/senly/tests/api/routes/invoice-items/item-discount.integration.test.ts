import { randomUUID } from "node:crypto";

import { EndpointError } from "@senly/errors";
import { CollectionMethod, Currency, Price } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { createPaymentMiddleware } from "@/core/api/middlewares/middleware";
import { createDiscount } from "@/core/api/routes/discounts/index";
import {
	createInvoiceItem,
	updateInvoiceItem,
} from "@/core/api/routes/invoice-items/index";
import { createProduct } from "@/core/api/routes/products/index";
import type {
	DiscountResponse,
	InvoiceItemsResponse,
	ProductResponse,
} from "@/core/schemas";
import { priceCreateSchema } from "@/core/schemas";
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
	"a discount on one invoice item (real PostgreSQL)",
	() => {
		let kit: TestDatabase;
		let context: PaymentContext;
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
				runtimeEvents: { emit: <T>(value: T) => value },
				requestId: "item-discount-test",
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

		const call = async <T>(
			endpoint: unknown,
			input: Record<string, unknown>,
		): Promise<T> => {
			const response = (await (endpoint as DirectEndpoint)({
				method: "POST",
				context,
				request: new Request("https://merchant.example.com", {
					method: "POST",
				}),
				asResponse: true,
				...input,
			})) as Response;
			return (await response.json()) as T;
		};

		const draftInvoice = async () => {
			seq += 1;
			const customer = await kit.internalAdapter.createCustomer({
				email: `item-discount-${Date.now()}-${seq}@example.com`,
				first_name: "Amina",
				phone_number: `+2547${String(seq).padStart(8, "0")}`,
			});
			return kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
		};

		const priceFor = async (tax: number, unitAmount: number) => {
			const product = await call<ProductResponse>(createProduct(rateLimiters), {
				body: { name: `Item discount ${randomUUID()}`, tax },
			});
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);
		};

		const percentOff = (value: number) => {
			seq += 1;
			return call<DiscountResponse>(createDiscount(rateLimiters), {
				body: {
					code: `ITEMOFF${seq}${Date.now()}`,
					type: "PERCENTAGE",
					percent_off: value,
					minimum_amount: 0,
					maximum_discount_amount: 0,
				},
			});
		};

		const addItem = (
			invoiceId: string,
			priceId: string,
			unitAmount: number,
			discountId?: string,
		) =>
			call<InvoiceItemsResponse>(createInvoiceItem(rateLimiters), {
				body: {
					invoice_id: invoiceId,
					price_id: priceId,
					description: "Line",
					quantity: 1,
					unit_amount: unitAmount,
					currency: Currency.KES,
					...(discountId && { discount_id: discountId }),
				},
			});

		test("100% off the setup fee leaves the plan at full price and the invoice at the plan total", async () => {
			const invoice = await draftInvoice();
			const setupPrice = await priceFor(0, 200_000);
			const planPrice = await priceFor(0, 1_000_000);
			const waiver = await percentOff(100);

			const setup = await addItem(
				invoice.id,
				setupPrice.id,
				200_000,
				waiver.id,
			);
			const plan = await addItem(invoice.id, planPrice.id, 1_000_000);

			expect(setup).toMatchObject({
				discount_id: waiver.id,
				amount: 200_000,
				discount_amount: 200_000,
				tax_amount: 0,
			});
			expect(plan).toMatchObject({
				discount_id: null,
				amount: 1_000_000,
				discount_amount: 0,
			});
			expect(
				await kit.internalAdapter.findInvoiceById(invoice.id),
			).toMatchObject({
				subtotal: 1_200_000,
				discount: 200_000,
				tax: 0,
				total: 1_000_000,
			});
		});

		test("VAT is computed on the item after its discount", async () => {
			const invoice = await draftInvoice();
			const setupPrice = await priceFor(16, 200_000);
			const planPrice = await priceFor(16, 1_000_000);
			const half = await percentOff(50);

			const setup = await addItem(invoice.id, setupPrice.id, 200_000, half.id);
			const plan = await addItem(invoice.id, planPrice.id, 1_000_000);

			expect(setup).toMatchObject({
				amount: 200_000,
				discount_amount: 100_000,
				tax_amount: 16_000,
			});
			expect(plan).toMatchObject({ discount_amount: 0, tax_amount: 160_000 });
			expect(
				await kit.internalAdapter.findInvoiceById(invoice.id),
			).toMatchObject({
				subtotal: 1_200_000,
				discount: 100_000,
				tax: 176_000,
				total: 1_276_000,
			});
		});

		test("removing the discount restores the item's full tax and the invoice total", async () => {
			const invoice = await draftInvoice();
			const setupPrice = await priceFor(16, 200_000);
			const half = await percentOff(50);
			const setup = await addItem(invoice.id, setupPrice.id, 200_000, half.id);

			const updated = await call<InvoiceItemsResponse>(
				updateInvoiceItem(rateLimiters),
				{
					params: { id: setup.id },
					body: { discount_id: null },
				},
			);

			expect(updated).toMatchObject({
				discount_id: null,
				discount_amount: 0,
				tax_amount: 32_000,
			});
			expect(
				await kit.internalAdapter.findInvoiceById(invoice.id),
			).toMatchObject({
				subtotal: 200_000,
				discount: 0,
				tax: 32_000,
				total: 232_000,
			});
		});

		test("an unknown discount is refused with DISCOUNT_NOT_FOUND", async () => {
			const invoice = await draftInvoice();
			const price = await priceFor(0, 100_000);

			const failure = await addItem(
				invoice.id,
				price.id,
				100_000,
				`di_${randomUUID()}`,
			).then(
				() => null,
				(error: unknown) => {
					const cause = error instanceof EndpointError ? error.cause : error;
					// SAFETY: both APIError classes expose a code.
					return cause as { errorCode?: string; body?: { code?: string } };
				},
			);

			expect(failure?.errorCode ?? failure?.body?.code).toBe(
				"DISCOUNT_NOT_FOUND",
			);
		});
	},
);
