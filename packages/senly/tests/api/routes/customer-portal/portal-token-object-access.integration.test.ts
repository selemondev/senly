import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type Portal = { id: string; token: string };
type ErrorBody = { error: { code: string } };

describe.skipIf(unavailable !== null)(
	"customer portal tokens reach only their own customer's objects (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is serialized to JSON by app.request for any POST endpoint.
		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const customer = () => {
			seq += 1;
			return created<{ id: string }>("/customers", {
				email: `portal-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Akinyi",
				phone_number: `+25471300${String(seq).padStart(4, "0")}`,
			});
		};

		const subscribed = async (customerId: string) => {
			const product = await created<{ id: string }>("/products", {
				name: `Portal plan ${seq} ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			return created<{ id: string; latest_invoice_id?: string | null }>(
				"/subscriptions",
				{
					customer_id: customerId,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: "SEND_INVOICE",
					days_until_due: 30,
				},
			);
		};

		const portalFor = (customerId: string) =>
			created<Portal>("/customer_portal/sessions", {
				customer_id: customerId,
				expires_in: 3600,
			});

		it("customer A's portal token cannot cancel, pay or set defaults on customer B's objects, and a changed or revoked token is refused", async () => {
			const a = await customer();
			const b = await customer();
			const bSubscription = await subscribed(b.id);
			const bMethod = await created<{ id: string }>("/payment_methods", {
				customer_id: b.id,
				phone_number: "+254713009999",
				provider: "DARAJA",
			});
			const bInvoices = await app.request<{ data: { id: string }[] }>(
				"GET",
				`/invoices?customer_id=${b.id}`,
			);
			const portal = await portalFor(a.id);
			const base = `/customer_portal/${portal.token}`;

			const cancel = await app.request<ErrorBody>(
				"POST",
				`${base}/subscriptions/${bSubscription.id}/cancel`,
				{},
			);
			const setDefault = await app.request<ErrorBody>(
				"POST",
				`${base}/payment_methods/${bMethod.id}/default`,
				{},
			);
			const invoiceId = bInvoices.json.data[0]?.id ?? "in_missing";
			const pay = await app.request<ErrorBody>(
				"POST",
				`${base}/invoices/${invoiceId}/pay`,
				{ phone_number: "+254713008888" },
			);
			const last = portal.token.slice(-1);
			const tampered = await app.request<ErrorBody>(
				"GET",
				`/customer_portal/${portal.token.slice(0, -1)}${last === "A" ? "B" : "A"}`,
			);
			const swapped = await app.request<ErrorBody>(
				"GET",
				`/customer_portal/${portal.token.replace(a.id, b.id)}`,
			);
			await created(`/customer_portal/sessions/${portal.id}/revoke`, {});
			const revoked = await app.request<ErrorBody>("GET", base);

			expect({
				cancel: cancel.status,
				setDefault: setDefault.status,
				pay: pay.status,
				tampered: tampered.status,
				swapped: swapped.status,
				revoked: revoked.status,
				invoices: bInvoices.json.data.length > 0,
			}).toEqual({
				cancel: 404,
				setDefault: 404,
				pay: 404,
				tampered: 404,
				swapped: 404,
				revoked: 401,
				invoices: true,
			});
		}, 120_000);
	},
);
