import { Currency, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { defineSenlyPlugin } from "@/core/plugins/types";
import {
	createTestClockApp,
	type JsonObject,
	type TestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();

const vatInclusive = defineSenlyPlugin({
	id: "vat-inclusive",
	calculateLineTax: ({ amount, taxRate }) => {
		const taxAmount = Math.round((amount * taxRate) / (100 + taxRate));
		return { amount: amount - taxAmount, taxAmount };
	},
});

describe.skipIf(skip !== null)(
	"SUBSCRIPTION checkout total with a calculateLineTax plugin (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({ plugins: [vatInclusive] });
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		test("the public SUBSCRIPTION checkout shows the amount_total its pay call charges, with a VAT-inclusive plugin and a fixed discount", async () => {
			const clock = await created<{ id: string }>("/test_clocks", {
				name: "plugin checkout",
				frozen_time: Math.floor(Date.UTC(2030, 0, 1) / 1000),
			});
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Njeri",
				phone_number: "+254708000001",
				test_clock_id: clock.id,
			});
			const product = await created<{ id: string }>("/products", {
				name: "Studio plan",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const discount = await created<{ id: string }>("/discounts", {
				code: `TEN${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "FIXED_AMOUNT",
				amount_off: 1_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "SUBSCRIPTION",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					discounts: [{ discount_id: discount.id }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = await app.request<{ amount_total: number }>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);
			expect(view.status, JSON.stringify(view.json)).toBe(200);

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000001" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const { payment_intent_id: intentId } = (
				await app.request<{ payment_intent_id: string }>(
					"GET",
					`/checkout/sessions/${session.id}`,
				)
			).json;
			const intent = (
				await app.request<{ amount: number }>(
					"GET",
					`/payment_intents/${intentId}`,
				)
			).json;

			expect(view.json.amount_total).toBe(intent.amount);
		}, 120_000);

		test("a SUBSCRIPTION checkout with a VAT-inclusive plugin and no discount shows and charges the VAT-inclusive price", async () => {
			const clock = await created<{ id: string }>("/test_clocks", {
				name: "plugin checkout, no discount",
				frozen_time: Math.floor(Date.UTC(2030, 0, 1) / 1000),
			});
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Njeri",
				phone_number: "+254708000003",
				test_clock_id: clock.id,
			});
			const product = await created<{ id: string }>("/products", {
				name: "Studio plan, no discount",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "RECURRING",
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const session = await created<{ id: string; public_token: string }>(
				"/checkout/sessions",
				{
					mode: "SUBSCRIPTION",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = await app.request<{ amount_total: number }>(
				"GET",
				`/checkout/sessions/public/${session.public_token}`,
			);
			expect(view.status, JSON.stringify(view.json)).toBe(200);

			const paid = await app.request(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: "254708000003" },
			);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const { payment_intent_id: intentId } = (
				await app.request<{ payment_intent_id: string }>(
					"GET",
					`/checkout/sessions/${session.id}`,
				)
			).json;
			const intent = (
				await app.request<{ amount: number }>(
					"GET",
					`/payment_intents/${intentId}`,
				)
			).json;

			expect(view.json.amount_total).toBe(11_600);
			expect(intent.amount).toBe(11_600);
		}, 120_000);

		test("a PAYMENT checkout with a VAT-inclusive plugin and a fixed discount charges 16% VAT on the net amount it collects", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `plugin-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Kamau",
				phone_number: "+254708000002",
			});
			const product = await created<{ id: string }>("/products", {
				name: "Field kit",
				type: Product.SERVICE,
				tax: 16,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 11_600,
				currency: Currency.KES,
				type: "ONE_TIME",
			});
			const discount = await created<{ id: string }>("/discounts", {
				code: `KIT${crypto.randomUUID().slice(0, 6).toUpperCase()}`,
				type: "FIXED_AMOUNT",
				amount_off: 1_000,
				currency: Currency.KES,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
			});
			const session = await created<{ public_token: string }>(
				"/checkout/sessions",
				{
					mode: "PAYMENT",
					customer_id: customer.id,
					success_url: "/thanks",
					cancel_url: "/cancel",
					line_items: [{ price_id: price.id, quantity: 1 }],
					discounts: [{ discount_id: discount.id }],
					checkout: { base_url: "https://shop.example.co.ke" },
				},
			);

			const view = (
				await app.request<{ amount_tax: number; amount_total: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json;
			const net = view.amount_total - view.amount_tax;

			expect({ net, tax: view.amount_tax }).toEqual({
				net,
				tax: Math.round(net * 0.16),
			});
		}, 120_000);
	},
);
