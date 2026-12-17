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
	BASE_URL,
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const AMOUNT = 25_000;
const START = new Date("2030-01-01T00:00:00Z");
const FEB_1 = new Date("2030-02-01T00:00:00Z");

type Subscription = { id: string; status: string };
type Outcome = { kind: "payment"; network?: string; outcome: string };

describe.skipIf(skip !== null)(
	"dunning on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		const sent: { subject: string; text: string }[] = [];

		beforeAll(async () => {
			app = await createTestClockApp({
				email: {
					provider: "test",
					async send(message) {
						sent.push({ subject: message.subject, text: message.text });
						return { provider: "test", accepted: [String(message.to)] };
					},
				},
			});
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
				{
					outcomes: outcomes.map((entry) => ({
						network: "mpesa",
						...entry,
					})),
				},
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

		const subscribeAndPay = async (clockId: string, phone: string) => {
			const priceId = await seedPlanWithBenefit();
			const customer = await app.customer(clockId, phone);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "DARAJA",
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
					collection_method: CollectionMethod.SEND_INVOICE,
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

		const attemptStatuses = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<{ status: string }>(
				`select pa.status
				   from payment_attempts pa
				   join payment_intents pi on pi.id = pa.payment_intent_id
				  where pi.invoice_id = $1
				  order by pa.created_at, pa.id`,
				[invoiceId],
			);
			return rows.map((row) => row.status);
		};

		const failureEvents = async (invoiceId: string) =>
			(await app.events("invoice.payment_failed")).filter(
				(event) => stripPrefix(event.object_id ?? "") === invoiceId,
			);

		const openRenewal = async (clockId: string, subscriptionId: string) => {
			await app.advance(clockId, new Date("2030-02-01T00:00:01Z"));
			expect((await getSubscription(subscriptionId)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			const invoice = await renewalInvoice(subscriptionId);
			expect(invoice).toMatchObject({
				status: InvoiceStatus.OPEN,
				attempt_count: 0,
				next_payment_attempt: expect.any(Date),
			});
			const token = await app.context.internalAdapter.findInvoicePaymentToken(
				invoice.id,
			);
			expect(token).toMatch(/^pay_/);
			const path = `/pay/${token}`;
			const emails = () =>
				sent.filter(({ text }) => text.includes(BASE_URL + path));
			await app.waitFor(
				async () => emails(),
				(messages) => messages.length > 0,
			);
			const opened = await app.request("GET", path);
			expect(opened.status, JSON.stringify(opened.json)).toBe(200);
			expect(opened.json).toMatchObject({
				amount_due: AMOUNT,
				currency: "KES",
			});
			const options = await app.request<{
				prefill: {
					contact: string;
					saved_method: { id: string; detail: string };
				};
			}>("GET", path + "/payment_options");
			expect(options.status).toBe(200);
			const saved = options.json.prefill.saved_method;
			expect(saved.id).toMatch(/^invoice_phone_/);
			expect(saved.detail).toMatch(/^07••••[0-9]{4}$/);
			expect(JSON.stringify(options.json)).not.toContain("70800000");
			expect(options.json.prefill.contact).toContain("•••@•••");
			expect(await intentStatuses(invoice.id)).toEqual([]);
			expect(await attemptStatuses(invoice.id)).toEqual([]);
			const waitForReminder = () =>
				app.waitFor(
					async () => emails(),
					(messages) =>
						messages.some(({ subject }) =>
							subject.startsWith("Payment reminder"),
						),
				);
			return { invoice, path, waitForReminder, saved };
		};

		it("a failed customer payment leaves the renewal open until the customer pays through the emailed link", async () => {
			const clock = await app.clock("dunning recovers", START);
			const subscription = await subscribeAndPay(clock.id, "254708000001");
			const { invoice, path, waitForReminder, saved } = await openRenewal(
				clock.id,
				subscription.id,
			);
			await queueOutcomes(clock.id, [
				{ kind: "payment", outcome: "insufficient_funds" },
			]);
			const refused = await app.request("POST", path, {
				payment_method: { id: saved.id + "invalid" },
			});
			expect(refused.status).toBe(404);
			expect(await attemptStatuses(invoice.id)).toEqual([]);
			const pay = async () => {
				const response = await app.request("POST", path, {
					payment_method: { id: saved.id },
				});
				expect(response.status, JSON.stringify(response.json)).toBe(202);
			};
			await pay();
			await app.waitFor(
				() => attemptStatuses(invoice.id),
				(statuses) => statuses.includes("FAILED"),
			);
			await app.advance(clock.id, new Date("2030-02-06T12:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			await waitForReminder();
			expect(await attemptStatuses(invoice.id)).toEqual(["FAILED"]);
			await pay();
			await app.waitFor(
				() => getSubscription(subscription.id),
				(sub) => sub.status === SubscriptionStatus.ACTIVE,
			);
			expect((await renewalInvoice(subscription.id)).status).toBe(
				InvoiceStatus.PAID,
			);
			expect(await attemptStatuses(invoice.id)).toEqual([
				"FAILED",
				"SUCCEEDED",
			]);
			expect(await failureEvents(invoice.id)).toHaveLength(1);
			await app.advance(clock.id, new Date("2030-02-18T00:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.ACTIVE,
			);
			expect(await grantStatuses(subscription.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
			expect(await app.ledgerViolations()).toEqual([]);
			expect(app.safaricomCalls()).toEqual([]);
		}, 180_000);

		it("an ignored renewal sends email reminders and ends UNPAID without a single payment attempt", async () => {
			const clock = await app.clock("dunning exhausted", START);
			await queueOutcomes(clock.id, [{ kind: "payment", outcome: "success" }]);
			const subscription = await subscribeAndPay(clock.id, "254708000002");
			const { invoice, waitForReminder } = await openRenewal(
				clock.id,
				subscription.id,
			);
			await app.advance(clock.id, new Date("2030-02-10T12:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.PAST_DUE,
			);
			await waitForReminder();
			expect(await grantStatuses(subscription.id)).toEqual([
				BenefitGrantStatus.GRANTED,
			]);
			await app.advance(clock.id, new Date("2030-02-18T00:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe(
				SubscriptionStatus.UNPAID,
			);
			expect((await renewalInvoice(subscription.id)).status).toBe(
				InvoiceStatus.UNCOLLECTIBLE,
			);
			expect(await intentStatuses(invoice.id)).toEqual([]);
			expect(await attemptStatuses(invoice.id)).toEqual([]);
			expect(await failureEvents(invoice.id)).toEqual([]);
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
