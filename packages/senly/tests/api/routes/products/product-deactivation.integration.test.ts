import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type ErrorBody = { error: { code: string } };

describe.skipIf(unavailable !== null)(
	"product deactivation (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const catalog = async () => {
			const product = await app.request<{ id: string }>("POST", "/products", {
				name: `Msimu plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			expect([200, 201], JSON.stringify(product.json)).toContain(
				product.status,
			);
			const price = await app.request<{ id: string }>("POST", "/prices", {
				product_id: product.json.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			expect([200, 201], JSON.stringify(price.json)).toContain(price.status);
			return { productId: product.json.id, priceId: price.json.id };
		};

		const setProductActive = async (productId: string, active: boolean) => {
			const result = await app.request("PUT", `/products/${productId}`, {
				active,
			});
			expect(result.status, JSON.stringify(result.json)).toBe(200);
		};

		const priceActive = async (priceId: string) =>
			(await app.request<{ active: boolean }>("GET", `/prices/${priceId}`)).json
				.active;

		it("leaves the product's prices active through deactivation and reactivation", async () => {
			const { productId, priceId } = await catalog();

			await setProductActive(productId, false);
			expect(await priceActive(priceId)).toBe(true);

			await setProductActive(productId, true);
			expect(await priceActive(priceId)).toBe(true);
		}, 60_000);

		it("sells the default price of a product created inactive once the product is active", async () => {
			const clock = await app.clock(
				"inactive default price",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000031");
			const product = await app.request<{
				id: string;
				active: boolean;
				default_price: { id: string; active: boolean } | null;
			}>("POST", "/products", {
				name: `Kilimo plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				active: false,
				default_price_data: { unit_amount: 5_000, currency: Currency.KES },
			});
			expect([200, 201], JSON.stringify(product.json)).toContain(
				product.status,
			);
			expect(product.json.active).toBe(false);
			const priceId = product.json.default_price?.id;
			if (priceId === undefined) throw new Error("Expected a default price");
			expect(product.json.default_price?.active).toBe(true);
			const checkout = {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/shop",
				line_items: [{ price_id: priceId, quantity: 1 }],
			};

			const refused = await app.request<ErrorBody>(
				"POST",
				"/checkout/sessions",
				checkout,
			);
			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error.code).toBe("PRODUCT_NOT_ACTIVE");

			await setProductActive(product.json.id, true);
			const sold = await app.request("POST", "/checkout/sessions", checkout);
			expect([200, 201], JSON.stringify(sold.json)).toContain(sold.status);
		}, 60_000);

		it("refuses to delete an active product, then deletes it once inactive and deactivates its prices", async () => {
			const { productId, priceId } = await catalog();

			const refused = await app.request<ErrorBody>(
				"DELETE",
				`/products/${productId}`,
			);
			expect(refused.status, JSON.stringify(refused.json)).toBe(409);
			expect(refused.json.error.code).toBe("PRODUCT_HAS_ACTIVE_PRICES");

			await setProductActive(productId, false);
			const deleted = await app.request<{ deleted: boolean }>(
				"DELETE",
				`/products/${productId}`,
			);
			expect(deleted.status, JSON.stringify(deleted.json)).toBe(200);
			expect(deleted.json.deleted).toBe(true);
			expect(await priceActive(priceId)).toBe(false);
			const listed = await app.request<{ data: { id: string }[] }>(
				"GET",
				`/prices?active=true&product_id=${productId}`,
			);
			expect(listed.status, JSON.stringify(listed.json)).toBe(200);
			expect(listed.json.data).toEqual([]);
		}, 60_000);
	},
);
