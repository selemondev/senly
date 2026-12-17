import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;

type ErrorBody = { error: { code: string; message: string } };
type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	items: { id: string; quantity: number; price: { id: string } }[];
};
type Invoice = { id: string; period: { start: number | null } };

describe.skipIf(unavailable !== null)(
	"inactive products are not for sale (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is forwarded to TestClockApp.request for any route payload.
		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const product = () =>
			created<{ id: string }>("/products", {
				name: `Sauti plan ${++seq} ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});

		const monthlyPrice = (productId: string) =>
			created<{ id: string }>("/prices", {
				product_id: productId,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});

		const setProductActive = async (productId: string, active: boolean) => {
			const result = await app.request<{ active: boolean }>(
				"PUT",
				`/products/${productId}`,
				{ active },
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
			expect(result.json.active).toBe(active);
		};

		const expectProductRefusal = (
			result: { status: number; json: unknown },
			productId: string,
		) => {
			expect(result.status, JSON.stringify(result.json)).toBe(400);
			// SAFETY: 400 error responses from TestClockApp.request follow ErrorBody.
			const body = result.json as ErrorBody;
			expect(body.error).toMatchObject({
				code: "PRODUCT_NOT_ACTIVE",
				message: `Product '${productId}' is not active`,
			});
		};

		const subscribe = (customerId: string, priceId: string) =>
			app.request<Subscription>("POST", "/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});

		it("refuses new checkouts, subscriptions and payment links for an inactive product and sells it again once active", async () => {
			const clock = await app.clock(
				"inactive product sales",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000021");
			const plan = await product();
			const monthly = await monthlyPrice(plan.id);
			const oneTime = await created<{ id: string }>("/prices", {
				product_id: plan.id,
				unit_amount: 15_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const linkBody = {
				mode: "PAYMENT",
				line_items: [{ price_id: oneTime.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
			};
			const link = await created<{ token: string }>("/payment_links", linkBody);
			const checkoutBody = {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/shop",
				line_items: [{ price_id: oneTime.id, quantity: 1 }],
			};
			const openFromLink = () =>
				app.request("POST", `/payment_links/public/${link.token}/sessions`, {
					email: `buyer-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
					name: "Achieng Otieno",
				});

			await setProductActive(plan.id, false);

			expectProductRefusal(
				await app.request("POST", "/checkout/sessions", checkoutBody),
				plan.id,
			);
			expectProductRefusal(await subscribe(customer.id, monthly.id), plan.id);
			expectProductRefusal(
				await app.request("POST", "/payment_links", linkBody),
				plan.id,
			);
			expectProductRefusal(await openFromLink(), plan.id);

			const price = await app.request<{ active: boolean }>(
				"GET",
				`/prices/${oneTime.id}`,
			);
			expect(price.json.active).toBe(true);

			await setProductActive(plan.id, true);

			const sold = [
				await app.request("POST", "/checkout/sessions", checkoutBody),
				await openFromLink(),
				await subscribe(customer.id, monthly.id),
				await app.request("POST", "/payment_links", linkBody),
			];
			for (const result of sold) {
				expect([200, 201], JSON.stringify(result.json)).toContain(
					result.status,
				);
			}
		}, 120_000);

		it("keeps billing existing subscriptions of an inactive product and refuses adding its prices to others", async () => {
			const clock = await app.clock(
				"inactive product renewals",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000022");
			const retired = await product();
			const retiredMonthly = await monthlyPrice(retired.id);
			const retiredUpgrade = await monthlyPrice(retired.id);
			const current = await product();
			const currentMonthly = await monthlyPrice(current.id);

			const existing = await subscribe(customer.id, retiredMonthly.id);
			expect(existing.status, JSON.stringify(existing.json)).toBe(201);
			const other = await subscribe(customer.id, currentMonthly.id);
			expect(other.status, JSON.stringify(other.json)).toBe(201);
			const otherItem = other.json.items[0];
			if (!otherItem) throw new Error("Expected a subscription item");

			await setProductActive(retired.id, false);

			const quantityChange = await app.request<Subscription>(
				"PUT",
				`/subscriptions/${existing.json.id}`,
				{
					items: [{ price_id: retiredMonthly.id, quantity: 2 }],
					proration_behavior: "NONE",
				},
			);
			expect(quantityChange.status, JSON.stringify(quantityChange.json)).toBe(
				200,
			);
			expect(quantityChange.json.items[0]?.quantity).toBe(2);
			const billedItem = quantityChange.json.items[0];
			if (!billedItem) throw new Error("Expected a billed item");

			const itemQuantity = await app.request<{ quantity: number }>(
				"PUT",
				`/subscription_items/${billedItem.id}`,
				{ quantity: 4, proration_behavior: "NONE" },
			);
			expect(itemQuantity.status, JSON.stringify(itemQuantity.json)).toBe(200);
			expect(itemQuantity.json.quantity).toBe(4);

			const keptAtPeriodEnd = await app.request<{
				schedule: { phases: unknown[] } | null;
			}>("PUT", `/subscriptions/${existing.json.id}`, {
				items: [{ price_id: retiredMonthly.id, quantity: 3 }],
				apply_at: "period_end",
			});
			expect(keptAtPeriodEnd.status, JSON.stringify(keptAtPeriodEnd.json)).toBe(
				200,
			);
			expect(keptAtPeriodEnd.json.schedule).not.toBeNull();

			expectProductRefusal(
				await app.request("PUT", `/subscriptions/${other.json.id}`, {
					items: [{ price_id: retiredUpgrade.id, quantity: 1 }],
					proration_behavior: "NONE",
				}),
				retired.id,
			);
			expectProductRefusal(
				await app.request("PUT", `/subscriptions/${other.json.id}`, {
					items: [{ price_id: retiredUpgrade.id, quantity: 1 }],
					apply_at: "period_end",
				}),
				retired.id,
			);
			expectProductRefusal(
				await app.request("POST", "/subscription_items", {
					subscription_id: other.json.id,
					price_id: retiredUpgrade.id,
					quantity: 1,
				}),
				retired.id,
			);
			expectProductRefusal(
				await app.request("PUT", `/subscription_items/${otherItem.id}`, {
					price_id: retiredUpgrade.id,
					proration_behavior: "NONE",
				}),
				retired.id,
			);
			expectProductRefusal(
				await app.request("POST", "/subscription_schedules", {
					subscription_id: other.json.id,
					phases: [{ items: [{ price_id: retiredUpgrade.id, quantity: 1 }] }],
				}),
				retired.id,
			);

			await app.advance(clock.id, new Date("2030-02-01T02:00:00Z"));
			const renewed = await app.request<Subscription>(
				"GET",
				`/subscriptions/${existing.json.id}`,
			);
			expect(renewed.json).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-01T00:00:00Z"),
				current_period_end: unix("2030-03-01T00:00:00Z"),
			});
			expect(renewed.json.items.map((item) => item.quantity)).toEqual([3]);
			const invoices = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${existing.json.id}&limit=100`,
			);
			expect(
				invoices.json.data.map((invoice) => invoice.period.start),
			).toContain(unix("2030-02-01T00:00:00Z"));
		}, 240_000);

		it("refuses invoice items priced from an inactive product or an archived price and keeps editing a line already priced", async () => {
			const clock = await app.clock(
				"inactive product invoice items",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000023");
			const plan = await product();
			const setup = await created<{ id: string }>("/prices", {
				product_id: plan.id,
				unit_amount: 15_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const other = await product();
			const retired = await created<{ id: string }>("/prices", {
				product_id: other.id,
				unit_amount: 5_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const draft = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
			const priced = await created<{ id: string }>("/invoice_line_items", {
				invoice_id: draft.id,
				price_id: setup.id,
				description: "Setup",
				unit_amount: 15_000,
				currency: Currency.KES,
			});
			const unpriced = await created<{ id: string }>("/invoice_line_items", {
				invoice_id: draft.id,
				description: "Travel",
				unit_amount: 2_000,
				currency: Currency.KES,
			});

			await setProductActive(plan.id, false);

			expectProductRefusal(
				await app.request("POST", "/invoice_line_items", {
					invoice_id: draft.id,
					price_id: setup.id,
					description: "Setup",
					unit_amount: 15_000,
					currency: Currency.KES,
				}),
				plan.id,
			);
			expectProductRefusal(
				await app.request("PUT", `/invoice_line_items/${unpriced.id}`, {
					price_id: setup.id,
				}),
				plan.id,
			);
			const edited = await app.request<{ quantity: number }>(
				"PUT",
				`/invoice_line_items/${priced.id}`,
				{ price_id: setup.id, quantity: 2 },
			);
			expect(edited.status, JSON.stringify(edited.json)).toBe(200);
			expect(edited.json.quantity).toBe(2);

			const archived = await app.request("DELETE", `/prices/${retired.id}`);
			expect(archived.status, JSON.stringify(archived.json)).toBe(200);
			const refused = await app.request<ErrorBody>(
				"POST",
				"/invoice_line_items",
				{
					invoice_id: draft.id,
					price_id: retired.id,
					description: "Add-on",
					unit_amount: 5_000,
					currency: Currency.KES,
				},
			);
			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error).toMatchObject({
				code: "PRICE_NOT_ACTIVE",
				message: `Price '${retired.id}' is not active`,
			});
		}, 120_000);
	},
);
