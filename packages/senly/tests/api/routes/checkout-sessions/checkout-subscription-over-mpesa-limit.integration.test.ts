import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const PHONE = "+254711000901";

describe.skipIf(skip !== null)(
	"SUBSCRIPTION checkout above the M-PESA per-payment limit (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const state = async (customerId: string, sessionId: string) => {
			const { rows: subscriptions } = await app.database.pool.query<{
				status: string;
			}>(
				"select s.status from subscriptions s join customers c on c.id = s.customer_id where c.email = (select email from customers where id = $1)",
				[customerId.replace(/^cus_/, "")],
			);
			const { rows: openInvoices } = await app.database.pool.query<{
				amount_due: number;
			}>(
				"select amount_due from invoices where customer_id = $1 and status = 'OPEN'",
				[customerId.replace(/^cus_/, "")],
			);
			const { rows: sessions } = await app.database.pool.query<{
				status: string;
				has_subscription: boolean;
			}>(
				"select status, subscription_id is not null as has_subscription from checkout_sessions where id = $1",
				[sessionId.replace(/^cs_/, "")],
			);
			return { subscriptions, openInvoices, session: sessions[0] };
		};

		test("a returning customer's refused KES 250,000.01 payment link SUBSCRIPTION checkout leaves no subscription and no open invoice behind", async () => {
			const customer = await created<{ id: string; email: string }>(
				"/customers",
				{
					email: `wambui-${crypto.randomUUID().slice(0, 8)}@example.co.ke`,
					first_name: "Wambui",
					phone_number: PHONE,
				},
			);
			const product = await created<{ id: string }>("/products", {
				name: `Enterprise plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 25_000_001,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const link = await created<{ token: string }>("/payment_links", {
				line_items: [{ price_id: price.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/shop",
				checkout: { base_url: "https://duka.example.co.ke" },
			});
			const session = await created<{ id: string; public_token: string }>(
				`/payment_links/public/${link.token}/sessions`,
				{ email: customer.email, name: "Wambui Kariuki" },
			);

			const pay = () =>
				app.request<{ error?: { code: string } }>(
					"POST",
					`/checkout/sessions/public/${session.public_token}/pay`,
					{ phone_number: PHONE },
				);
			const first = await pay();
			const second = await pay();

			expect({
				first: [first.status, first.json.error?.code],
				second: [second.status, second.json.error?.code],
			}).toEqual({
				first: [400, "PAYMENT_AMOUNT_EXCEEDS_LIMIT"],
				second: [400, "PAYMENT_AMOUNT_EXCEEDS_LIMIT"],
			});
			expect(await state(customer.id, session.id)).toEqual({
				subscriptions: [],
				openInvoices: [],
				session: { status: "OPEN", has_subscription: false },
			});
		}, 120_000);
	},
);
