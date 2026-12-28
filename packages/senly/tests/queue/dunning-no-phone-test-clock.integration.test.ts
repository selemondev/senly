import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";

import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "../support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");

type Subscription = { id: string; status: string };

describe.skipIf(skip !== null)(
	"a subscription whose payment method is removed on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		it("sends no STK push and reaches UNPAID after the reminder schedule", async () => {
			const internalAdapter = app.context.internalAdapter;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "No-phone dunning plan",
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: 25_000,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const benefit = await internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: "No-phone dunning benefit",
				slug: `no-phone-dunning-${crypto.randomUUID().slice(0, 8)}`,
				properties: {},
			});
			await internalAdapter.attachProductBenefit(product.id, benefit.id);

			const clock = await app.clock("no phone dunning", START);
			await app.request("POST", `/test_clocks/${clock.id}/outcomes`, {
				outcomes: [{ kind: "payment", outcome: "success" }],
			});
			const customer = await app.customer(clock.id, "254708000071");
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "mobile",
				},
			);
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.json.id,
					items: [{ price_id: price.id, quantity: 1 }],
					collection_method: CollectionMethod.SEND_INVOICE,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			const { rows: intents } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${addPrefix("payment_intents", intents[0]!.id)}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
			await app.waitFor(
				() => getSubscription(created.json.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
			const callsBefore = app.safaricomCalls().length;

			await app.database.pool.query(
				`update payment_methods
				    set deleted = true, deleted_at = now(), customer_id = null, is_default = false
				  where id = $1`,
				[stripPrefix(method.json.id)],
			);
			await app.database.pool.query(
				"update customers set payment_method_id = null where id = $1",
				[stripPrefix(customer.id)],
			);

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(created.json.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const { rows: renewals } = await app.database.pool.query<{
				id: string;
			}>(
				`select id from invoices
				  where subscription_id = $1 and period_start = $2`,
				[stripPrefix(created.json.id), FEB_1],
			);
			expect(renewals).toHaveLength(1);
			const renewal = renewals[0]!;
			expect(
				await app.context.internalAdapter.findInvoiceById(renewal.id),
			).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: 0,
				next_payment_attempt: null,
			});
			const failures = (await app.events("invoice.payment_failed")).filter(
				(event) => stripPrefix(event.object_id ?? "") === renewal.id,
			);
			expect(failures).toHaveLength(0);

			await app.advance(clock.id, new Date("2030-02-18T00:00:00Z"));

			expect((await getSubscription(created.json.id)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
			const { rows: ended } = await app.database.pool.query<{
				status: string;
			}>("select status from invoices where id = $1", [renewal.id]);
			expect(ended[0]?.status).toBe(InvoiceStatus.UNCOLLECTIBLE);
			const { rows: renewalIntents } = await app.database.pool.query(
				"select 1 from payment_intents where invoice_id = $1",
				[renewal.id],
			);
			expect(renewalIntents).toHaveLength(0);
			expect(app.safaricomCalls().length).toBe(callsBefore);
			await app.waitFor(
				async () =>
					(
						await app.database.pool.query<{ status: string }>(
							"select status from benefit_grants where subscription_id = $1",
							[stripPrefix(created.json.id)],
						)
					).rows.map((row) => row.status),
				(statuses) =>
					statuses.length === 1 && statuses[0] === BenefitGrantStatus.REVOKED,
			);
		}, 180_000);
	},
);
