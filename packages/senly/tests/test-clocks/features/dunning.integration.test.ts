// Dunning on a test clock: renewal charges fail through the M-PESA simulator and retries run as clock events.
import {
	BenefitGrantStatus,
	BenefitType,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	PaymentProviders,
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
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const AMOUNT = 25_000;
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");

type Subscription = { id: string; status: string };
type Outcome = { kind: "payment"; outcome: string };

describe.skipIf(skip !== null)(
	"dunning on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		let seq = 0;
		const seedPlanWithBenefit = async () => {
			seq += 1;
			const internalAdapter = app.context.internalAdapter;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Dunning plan ${seq}`,
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: AMOUNT,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const benefit = await internalAdapter.createBenefit({
				type: BenefitType.CUSTOM,
				name: `Dunning benefit ${seq}`,
				slug: `dunning-benefit-${seq}-${crypto.randomUUID().slice(0, 8)}`,
				properties: {},
			});
			await internalAdapter.attachProductBenefit(product.id, benefit.id);
			return price.id;
		};

		const queueOutcomes = async (clockId: string, outcomes: Outcome[]) => {
			const queued = await app.request(
				"POST",
				`/test_clocks/${clockId}/outcomes`,
				{ outcomes },
			);
			expect(queued.status, JSON.stringify(queued.json)).toBe(200);
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const grantStatuses = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{ status: string }>(
				"select status from benefit_grants where subscription_id = $1",
				[stripPrefix(subscriptionId)],
			);
			return rows.map((row) => row.status);
		};

		// Subscribes through the API and pays the first invoice by STK push, as a customer would.
		const subscribeAndPay = async (clockId: string, phone: string) => {
			const priceId = await seedPlanWithBenefit();
			const customer = await app.customer(clockId, phone);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: PaymentProviders.DARAJA,
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: method.json.id,
					items: [{ price_id: priceId, quantity: 1 }],
					collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
				},
			);
			expect(created.status, JSON.stringify(created.json)).toBeLessThan(300);
			expect(created.json.status).toBe(SubscriptionStatus.INCOMPLETE);

			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
			expect(rows).toHaveLength(1);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${addPrefix("payment_intents", rows[0]!.id)}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);

			await app.waitFor(
				() => getSubscription(created.json.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
			await app.waitFor(
				() => grantStatuses(created.json.id),
				(statuses) =>
					statuses.length === 1 && statuses[0] === BenefitGrantStatus.GRANTED,
			);
			return created.json;
		};

		const renewalInvoice = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				id: string;
				status: string;
				attempt_count: number;
				next_payment_attempt: Date | null;
			}>(
				`select id, status, attempt_count, next_payment_attempt from invoices
				  where subscription_id = $1 and period_start = $2`,
				[stripPrefix(subscriptionId), FEB_1],
			);
			expect(rows).toHaveLength(1);
			return rows[0]!;
		};

		const intentStatuses = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<{ status: string }>(
				"select status from payment_intents where invoice_id = $1 order by created_at, id",
				[invoiceId],
			);
			return rows.map((row) => row.status);
		};

		const failureEvents = async (invoiceId: string) =>
			(await app.events("invoice.payment_failed")).filter(
				(event) => stripPrefix(event.object_id ?? "") === invoiceId,
			);

		it("fails twice, then recovers from PAST_DUE to ACTIVE", async () => {
			const clock = await app.clock("dunning recovers", START);
			const subscription = await subscribeAndPay(clock.id, "254708000001");
			await queueOutcomes(clock.id, [
				{ kind: "payment", outcome: "insufficient_funds" },
				{ kind: "payment", outcome: "insufficient_funds" },
			]);

			// The renewal charge fails; the first retry is due a day later.
			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const invoice = await renewalInvoice(subscription.id);
			expect(invoice).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: 1,
				next_payment_attempt: new Date("2030-02-02T00:00:00Z"),
			});

			// Retry one fails; the next retry waits three days.
			await app.advance(clock.id, new Date("2030-02-02T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await renewalInvoice(subscription.id)).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: 2,
				next_payment_attempt: new Date("2030-02-05T00:00:00Z"),
			});

			// Retry two succeeds with the default outcome.
			await app.advance(clock.id, new Date("2030-02-05T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			expect((await renewalInvoice(subscription.id)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect(await intentStatuses(invoice.id)).toEqual([
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.SUCCEEDED,
			]);
			expect(await failureEvents(invoice.id)).toHaveLength(2);
			expect(await grantStatuses(subscription.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 180_000);

		it("ends UNPAID with benefits revoked when all four attempts fail", async () => {
			const clock = await app.clock("dunning exhausted", START);
			// 254708000002 always declines with insufficient funds; the first payment is queued to succeed.
			await queueOutcomes(clock.id, [{ kind: "payment", outcome: "success" }]);
			const subscription = await subscribeAndPay(clock.id, "254708000002");

			await app.advance(clock.id, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const invoice = await renewalInvoice(subscription.id);

			// Retries run on days 1, 4 and 9 after the renewal; day 16 finds them exhausted.
			await app.advance(clock.id, new Date("2030-02-16T00:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			expect(await renewalInvoice(subscription.id)).toMatchObject({
				attempt_count: 4,
				next_payment_attempt: new Date("2030-02-17T00:00:00Z"),
			});
			expect(await grantStatuses(subscription.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);

			await app.advance(clock.id, new Date("2030-02-17T00:00:01Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect((await renewalInvoice(subscription.id)).status).toBe(
				InvoiceStatus.OPEN,
			);
			expect(await intentStatuses(invoice.id)).toEqual([
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.FAILED,
				PaymentIntentStatus.FAILED,
			]);
			expect(await failureEvents(invoice.id)).toHaveLength(4);
			await app.waitFor(
				() => grantStatuses(subscription.id),
				(statuses) =>
					statuses.length === 1 && statuses[0] === BenefitGrantStatus.REVOKED,
			);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 180_000);
	},
);
