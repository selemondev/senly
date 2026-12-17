import { Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema } from "@/core/schemas";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

type PublicSession = {
	amount_subtotal: number;
	amount_tax: number;
	amount_total: number;
};

describe.skipIf(skip !== null)(
	"checkout VAT rounding against invoice VAT rounding (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T extends { id: string }>(
			path: string,
			body: JsonObject,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("a PAYMENT checkout for 3 × KES 9.99 at 16% VAT charges the same VAT as an invoice for the same line", async () => {
			const customer = await created<{ id: string; email: string }>(
				"/customers",
				{
					email: `vat-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Achieng",
					phone_number: "+254712000777",
				},
			);
			const product = await created<{ id: string }>("/products", {
				name: "Field notebook",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await app.context.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 999,
					currency: Currency.KES,
					type: Price.ONE_TIME,
				}),
			);

			const invoice = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: "SEND_INVOICE",
				days_until_due: 7,
			});
			await created("/invoice_line_items", {
				invoice_id: invoice.id,
				price_id: price.id,
				description: "Field notebook",
				quantity: 3,
				unit_amount: 999,
				currency: Currency.KES,
			});
			const invoiceTotals = (
				await app.request<{ tax: number; total: number }>(
					"GET",
					`/invoices/${invoice.id}`,
				)
			).json;

			const session = await app.context.internalAdapter.createCheckoutSession({
				mode: "PAYMENT",
				currency: Currency.KES,
				customer_id: stripPrefix(customer.id),
				customer_email: customer.email,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: stripPrefix(price.id), quantity: 3 }],
				checkout: { base_url: "https://shop.example.co.ke" },
			});
			const view = (
				await app.request<PublicSession>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json;

			expect(invoiceTotals).toMatchObject({ tax: 480, total: 3_477 });
			expect({ tax: view.amount_tax, total: view.amount_total }).toEqual({
				tax: invoiceTotals.tax,
				total: invoiceTotals.total,
			});
		}, 120_000);
	},
);
