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
	"customer portal invoice PDF (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: body is forwarded to app.request and serialized as JSON for any route payload.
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
				email: `portal-routes-${seq}-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
				first_name: "Akinyi",
				last_name: "Odhiambo",
				phone_number: `+25471400${String(seq).padStart(4, "0")}`,
			});
		};

		const subscribed = async (customerId: string, unitAmount: number) => {
			const product = await created<{ id: string }>("/products", {
				name: `Portal routes plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			return created<{ id: string }>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
		};

		const portalFor = (customerId: string) =>
			created<Portal>("/customer_portal/sessions", {
				customer_id: customerId,
				expires_in: 3600,
			});

		const firstInvoiceId = async (token: string) => {
			const invoices = await app.request<{ data: { id: string }[] }>(
				"GET",
				`/customer_portal/${token}/invoices`,
			);
			return invoices.json.data[0]?.id ?? "in_missing";
		};

		it("a customer downloads the PDF of an own finalized invoice, and another customer's invoice answers 404", async () => {
			const a = await customer();
			const b = await customer();
			await subscribed(a.id, 10_000);
			await subscribed(b.id, 25_000);
			const portalA = await portalFor(a.id);
			const portalB = await portalFor(b.id);
			const ownId = await firstInvoiceId(portalA.token);
			const otherId = await firstInvoiceId(portalB.token);

			const own = await app.request<ErrorBody>(
				"GET",
				`/customer_portal/${portalA.token}/invoices/${ownId}/pdf`,
			);
			const foreign = await app.request<ErrorBody>(
				"GET",
				`/customer_portal/${portalA.token}/invoices/${otherId}/pdf`,
			);

			expect({
				own: [own.status, own.contentType],
				foreign: [foreign.status, foreign.json.error.code],
			}).toEqual({
				own: [200, "application/pdf"],
				foreign: [404, "INVOICE_NOT_FOUND"],
			});
		}, 120_000);
	},
);
