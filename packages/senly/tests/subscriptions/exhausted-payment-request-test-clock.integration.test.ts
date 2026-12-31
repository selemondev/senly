import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { addPrefix, stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import {
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

import { createClockBillingApp } from "./clock-prompts";

const skip = testClockUnavailable();
const PRO = 150_000;
const START = new Date("2030-01-01T07:00:00Z");
const PERIOD_END = new Date("2030-02-01T07:00:00Z");
const RENEWED_AT = new Date("2030-02-01T07:00:01Z");
const HOUR_MS = 60 * 60 * 1000;

type Subscription = { id: string; status: string };
type InvoiceRow = {
	id: string;
	status: string;
	dunning_started_at: Date | null;
	last_failure_code: string | null;
	next_payment_attempt: Date | null;
};

describe.skipIf(skip !== null)(
	"a renewal whose payment request runs out of attempts on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let refusePrompts = false;
		let refused = 0;
		const messages: string[] = [];

		beforeAll(async () => {
			app = await createClockBillingApp(
				undefined,
				() => {
					if (refusePrompts) refused += 1;
					return refusePrompts;
				},
				{
					smsWriters: {
						invoicePaymentFailed(_, { defaults }) {
							return defaults.text;
						},
						invoicePaymentRetryUpcoming(_, { defaults }) {
							return defaults.text;
						},
					},
					sms: {
						async send({ text }) {
							messages.push(text);
							return { type: "accepted" };
						},
					},
				},
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		afterEach(() => {
			refusePrompts = false;
		});

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const subscribe = async (clockId: string) => {
			const internalAdapter = app.context.internalAdapter;
			const product = await internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Pro",
					type: Product.SERVICE,
				}),
			);
			const price = await internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: PRO,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: "MONTH",
					billing_interval_count: 1,
				}),
			);
			const phone = "+254711200001";
			const customer = await app.customer(clockId, phone);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: phone,
					provider: "daraja",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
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
			const { rows } = await app.database.pool.query<{ id: string }>(
				"select id from payment_intents where subscription_id = $1",
				[stripPrefix(created.json.id)],
			);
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
			return { id: created.json.id, methodId: method.json.id };
		};

		const renewalInvoice = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<InvoiceRow>(
				`select id, status, dunning_started_at, next_payment_attempt, last_failure_code
				   from invoices where subscription_id = $1 and period_start = $2`,
				[stripPrefix(subscriptionId), PERIOD_END],
			);
			if (!rows[0]) throw new Error("The renewal has no invoice");
			return rows[0];
		};

		it("an explicit payment failure sets a reminder one hour later without sending a second phone prompt", async () => {
			const clock = await app.clock("exhausted payment request", START);
			const subscription = await subscribe(clock.id);
			refusePrompts = true;

			await app.advance(clock.id, RENEWED_AT);

			expect(refused).toBe(0);
			const renewal = await renewalInvoice(subscription.id);
			expect(renewal).toMatchObject({
				status: InvoiceStatus.OPEN,
				dunning_started_at: PERIOD_END,
				next_payment_attempt: new Date("2030-02-02T07:00:00Z"),
			});
			const pay = await app.request(
				"POST",
				`/invoices/${addPrefix("invoices", renewal.id)}/pay`,
				{ payment_method_id: subscription.methodId },
			);
			expect(pay.status, JSON.stringify(pay.json)).toBe(200);
			const failed = await app.waitFor(
				() => renewalInvoice(subscription.id),
				(invoice) => invoice.last_failure_code !== null,
			);
			expect(refused).toBeGreaterThan(0);
			await app.waitFor(
				async () => messages.slice(),
				(texts) =>
					texts.some((text) => text.startsWith("Payment failed for invoice ")),
				5000,
			);
			const refusedBefore = refused;
			const retryAt = new Date(RENEWED_AT.getTime() + HOUR_MS);
			expect(failed).toMatchObject({
				status: InvoiceStatus.OPEN,
				dunning_started_at: PERIOD_END,
				next_payment_attempt: retryAt,
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);

			await app.advance(clock.id, new Date(retryAt.getTime() + 1_000));

			const retried = await app.waitFor(
				() => renewalInvoice(subscription.id),
				(invoice) =>
					invoice.next_payment_attempt !== null &&
					invoice.next_payment_attempt.getTime() > retryAt.getTime(),
			);
			await app.waitFor(
				async () => messages.slice(),
				(texts) => texts.some((text) => text.includes("is unpaid.")),
				5000,
			);
			expect(messages).toHaveLength(2);
			expect(
				await app.context.internalQueues?.sms?.getJobs([
					"completed",
					"waiting",
					"active",
					"failed",
				]),
			).toHaveLength(2);
			expect(refused).toBe(refusedBefore);
			expect(retried).toMatchObject({
				status: InvoiceStatus.OPEN,
				dunning_started_at: PERIOD_END,
				next_payment_attempt: new Date(retryAt.getTime() + 24 * HOUR_MS),
			});
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
		}, 180_000);
	},
);
