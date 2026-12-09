import { CollectionMethod, Currency, Price, Product } from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type JsonObject,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();

type Subscription = { id: string; status: string };

describe.skipIf(unavailable !== null)(
	"subscription pause and cancel on a period end stored with microseconds (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const subscribe = async (customerId: string) => {
			seq += 1;
			const product = await created<{ id: string }>("/products", {
				name: `Microsecond plan ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: "MONTH",
				billing_interval_count: 1,
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
			});
			expect(subscription.status).toBe("ACTIVE");
			return subscription;
		};

		it("pauses an ACTIVE subscription whose current_period_end was written by SQL with microseconds", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `microsecond-pause-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Wanjiku",
				phone_number: "+254708000071",
			});
			const subscription = await subscribe(customer.id);
			await app.database.pool.query(
				`update subscriptions
				    set current_period_end = date_trunc('milliseconds', now())
				        + interval '20 days' + interval '123 microseconds'
				  where id = $1`,
				[stripPrefix(subscription.id)],
			);

			const paused = await app.request<Subscription>(
				"POST",
				`/subscriptions/${subscription.id}/pause`,
				{ pause_behavior: "KEEP_AS_DRAFT" },
			);

			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			expect(paused.json.status).toBe("PAUSED");
		}, 120_000);

		it("renews an ACTIVE subscription whose current_period_end was written by SQL with microseconds", async () => {
			const customer = await created<{ id: string }>("/customers", {
				email: `microsecond-renew-${crypto.randomUUID().slice(0, 8)}@example.com`,
				first_name: "Achieng",
				phone_number: "+254708000073",
			});
			const subscription = await subscribe(customer.id);
			await app.database.pool.query(
				`update subscriptions
				    set current_period_end = date_trunc('milliseconds', now())
				        + interval '20 days' + interval '123 microseconds'
				  where id = $1`,
				[stripPrefix(subscription.id)],
			);

			const advanced =
				await app.database.internalAdapter.advanceSubscriptionPeriod(
					stripPrefix(subscription.id),
				);

			expect(advanced).not.toBeNull();
		}, 120_000);

		it("cancels an ACTIVE subscription immediately inside the finalization grace when its period end carries microseconds", async () => {
			const clock = await app.clock(
				"microsecond cancel",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000072");
			const subscription = await subscribe(customer.id);
			await app.database.pool.query(
				`update subscriptions
				    set current_period_start = timestamptz '2029-12-01T00:00:00Z',
				        current_period_end = timestamptz '2029-12-31T23:50:00.000123Z'
				  where id = $1`,
				[stripPrefix(subscription.id)],
			);

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);

			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);
			expect(canceled.json.status).toBe("CANCELED");
		}, 120_000);
	},
);
