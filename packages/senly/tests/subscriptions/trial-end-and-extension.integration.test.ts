import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleSubscriptionTrialEnd } from "@/core/queue/workers/subscriptions";
import type { SubscriptionJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type {
	JsonObject,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const PRICE = 150_000;
const never = (): never => {
	throw new Error("the first paid invoice is missing");
};
const unix = (iso: string) => Date.parse(iso) / 1000;
const at = (iso: string) => new Date(iso);
const START = at("2030-01-01T10:00:00Z");

type Subscription = {
	id: string;
	status: string;
	trial_end: number | null;
	current_period_start: number;
	current_period_end: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	period: { start: number | null; end: number | null };
	lines: { period: { start: number | null; end: number | null } }[];
};
type Failure = { error?: { code: string } };

describe.skipIf(unavailable !== null)(
	"trial end, trial extension and the first paid invoice (real PostgreSQL + Redis + worker)",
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
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const phoneFor = () => `25471400${String(seq).padStart(4, "0")}`;

		const seedPlan = async (withBenefit = false) => {
			seq += 1;
			const product = await created<{ id: string }>("/products", {
				name: `Pro ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			let benefitId: string | null = null;
			if (withBenefit) {
				const benefit = await created<{ id: string }>("/benefits", {
					type: "FEATURE_FLAG",
					name: `Pro access ${seq}`,
					slug: `pro-access-${seq}-${crypto.randomUUID().slice(0, 8)}`,
					properties: { flag: `pro-${seq}` },
				});
				await created(`/products/${product.id}/benefits`, {
					benefit_id: benefit.id,
				});
				benefitId = benefit.id;
			}
			return { product, price, benefitId };
		};

		const startTrial = async ({
			withPhone = true,
			cancelWithoutPaymentMethod = false,
			withBenefit = false,
			phone: fixedPhone,
		}: {
			phone?: string;
			withPhone?: boolean;
			cancelWithoutPaymentMethod?: boolean;
			withBenefit?: boolean;
		} = {}) => {
			const { price, benefitId } = await seedPlan(withBenefit);
			const phone = fixedPhone ?? phoneFor();
			const clock = await app.clock(`trial ${seq}`, START);
			const customer = withPhone
				? await app.customer(clock.id, phone)
				: await created<{ id: string }>("/customers", {
						email: `trial-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
						first_name: "Achieng",
						test_clock_id: clock.id,
					});
			const method = withPhone
				? await created<{ id: string }>("/payment_methods", {
						customer_id: customer.id,
						phone_number: `+${phone}`,
					})
				: null;
			const subscriptionBody: JsonObject = {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				trial_period_days: 14,
			};
			if (method) {
				subscriptionBody.payment_method_id = method.id;
			}
			if (cancelWithoutPaymentMethod) {
				subscriptionBody.trial_settings = {
					end_behavior: { missing_payment_method: "CANCEL" },
				};
			}
			const subscription = await created<Subscription>(
				"/subscriptions",
				subscriptionBody,
			);
			expect(subscription).toMatchObject({
				status: "TRIALING",
				trial_end: unix("2030-01-15T10:00:00Z"),
			});
			return { clock, customer, subscription, benefitId, phone, method };
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesOf = async (subscriptionId: string) =>
			(
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscriptionId}&limit=100`,
				)
			).json.data;

		const setTrialEnd = (id: string, trialEnd: number | "now") =>
			app.request<Subscription & Failure>("PUT", `/subscriptions/${id}`, {
				trial_end: trialEnd,
			});

		const invoicePeriod = (invoice: Invoice) =>
			invoice.period.start === null ? invoice.lines[0]?.period : invoice.period;

		it("moves the trial end to 22 Jan: no invoice on 15 Jan, one KES 1,500 invoice on 22 Jan for 22 Jan to 22 Feb, later periods end on the 22nd", async () => {
			const { clock, subscription, method } = await startTrial();

			const moved = await setTrialEnd(
				subscription.id,
				unix("2030-01-22T10:00:00Z"),
			);
			expect(moved.status, JSON.stringify(moved.json)).toBe(200);

			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "TRIALING",
				trial_end: unix("2030-01-22T10:00:00Z"),
			});
			expect(await invoicesOf(subscription.id)).toEqual([]);

			await app.advance(clock.id, at("2030-01-22T11:00:00Z"));
			await payOpenSubscriptionInvoice(
				app,
				subscription.id,
				(method ?? never()).id,
			);
			const first = await app.waitFor(
				() => invoicesOf(subscription.id),
				(rows) => rows.length === 1 && rows[0]?.status === "PAID",
			);
			expect(first[0]?.total).toBe(PRICE);
			expect(invoicePeriod(first[0] ?? never())).toEqual({
				start: unix("2030-01-22T10:00:00Z"),
				end: unix("2030-02-22T10:00:00Z"),
			});
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-01-22T10:00:00Z"),
				current_period_end: unix("2030-02-22T10:00:00Z"),
			});

			await app.advance(clock.id, at("2030-02-22T11:00:00Z"));
			await payOpenSubscriptionInvoice(
				app,
				subscription.id,
				(method ?? never()).id,
			);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-22T10:00:00Z"),
				current_period_end: unix("2030-03-22T10:00:00Z"),
			});
			expect(await invoicesOf(subscription.id)).toHaveLength(2);
		}, 300_000);

		it("answers ending the trial now on 5 Jan with the subscription ACTIVE and one KES 1,500 invoice already created, with no wait for a job", async () => {
			const { clock, subscription } = await startTrial();
			await app.advance(clock.id, at("2030-01-05T10:00:00Z"));

			const ended = await setTrialEnd(subscription.id, "now");

			expect(ended.status, JSON.stringify(ended.json)).toBe(200);
			expect(ended.json.status).toBe("ACTIVE");
			const invoices = await invoicesOf(subscription.id);
			expect(invoices.map((invoice) => invoice.total)).toEqual([PRICE]);
		}, 240_000);

		it("makes no second invoice when the trial job runs twice at once and the clock passes the old trial end after ending the trial now", async () => {
			const { clock, subscription } = await startTrial();
			await app.advance(clock.id, at("2030-01-05T10:00:00Z"));
			expect((await setTrialEnd(subscription.id, "now")).status).toBe(200);
			const queues = await app.senly.$queues;
			if (!queues) throw new Error("the worker queues are not configured");

			await Promise.all(
				["first", "second"].map((run) =>
					handleSubscriptionTrialEnd(
						app.context,
						// SAFETY: the handler reads only `id` and `data` from the job.
						{
							id: `trial-end-rerun-${run}`,
							data: {
								type: "trial_end",
								data: { subscription_id: subscription.id },
							},
						} as Job<SubscriptionJobData>,
						app.context.internalAdapter,
						queues,
						app.context.adapter,
						DEFAULT_VERSION,
					),
				),
			);
			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));

			expect(
				(await invoicesOf(subscription.id)).map((invoice) => invoice.total),
			).toEqual([PRICE]);
		}, 240_000);

		it("gives one result when an update races the trial-end job: TRIALING with no invoice, or PAST_DUE with one invoice and the update refused with 409", async () => {
			for (let round = 0; round < 3; round += 1) {
				const { clock, subscription } = await startTrial();

				const [update] = await Promise.all([
					setTrialEnd(subscription.id, unix("2030-01-22T10:00:00Z")),
					app.advance(clock.id, at("2030-01-15T11:00:00Z")),
				]);

				const current = await getSubscription(subscription.id);
				const invoices = await invoicesOf(subscription.id);
				const stayedTrialing =
					update.status === 200 &&
					current.status === "TRIALING" &&
					invoices.length === 0;
				const converted =
					update.status === 409 &&
					current.status === "PAST_DUE" &&
					invoices.length === 1;
				expect(
					stayedTrialing || converted,
					`round ${round}: update ${update.status}, status ${current.status}, invoices ${invoices.length}`,
				).toBe(true);
			}
		}, 600_000);

		it("answers 409 SUBSCRIPTION_NOT_TRIALING when the trial end changes on an ACTIVE subscription", async () => {
			const { clock, subscription, method } = await startTrial();
			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));
			await payOpenSubscriptionInvoice(
				app,
				subscription.id,
				(method ?? never()).id,
			);
			expect((await getSubscription(subscription.id)).status).toBe("ACTIVE");

			const refused = await setTrialEnd(
				subscription.id,
				unix("2030-03-01T10:00:00Z"),
			);

			expect([refused.status, refused.json.error?.code]).toEqual([
				409,
				"SUBSCRIPTION_NOT_TRIALING",
			]);
		}, 240_000);

		it("cancels a trial with no phone and no invoice under the cancel setting", async () => {
			const { clock, subscription } = await startTrial({
				withPhone: false,
				cancelWithoutPaymentMethod: true,
			});

			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "CANCELED",
			});
			expect(await invoicesOf(subscription.id)).toEqual([]);
		}, 240_000);

		it("lets the customer pay KES 1,500 at trial end under the cancel setting when a phone is added on 10 Jan", async () => {
			const { clock, customer, subscription, phone } = await startTrial({
				withPhone: false,
				cancelWithoutPaymentMethod: true,
			});
			await app.advance(clock.id, at("2030-01-10T10:00:00Z"));
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});

			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));
			await payOpenSubscriptionInvoice(app, subscription.id, method.id);

			const invoices = await app.waitFor(
				() => invoicesOf(subscription.id),
				(rows) => rows.length === 1 && rows[0]?.status === "PAID",
				15_000,
			);
			expect(invoices[0]?.total).toBe(PRICE);
			expect((await getSubscription(subscription.id)).status).toBe("ACTIVE");
			const prompts = (
				await app.request<{ data: { amount: number }[] }>(
					"GET",
					`/payment_intents?customer_id=${customer.id}&limit=100`,
				)
			).json.data;
			expect(prompts.map((intent) => intent.amount)).toEqual([PRICE]);
		}, 240_000);

		const benefitsOf = async (customerId: string, benefitId: string | null) =>
			(
				await app.request<{ benefits: { benefit_id: string }[] }>(
					"GET",
					`/customers/${customerId}/state`,
				)
			).json.benefits.filter((entry) => entry.benefit_id === benefitId);

		it("keeps the paid plan's benefits while a trial that ends on 15 Jan with no way to pay is PAST_DUE and loses them when it becomes UNPAID", async () => {
			const { clock, customer, subscription, benefitId } = await startTrial({
				phone: "254708000002",
				withBenefit: true,
			});

			await app.advance(clock.id, at("2030-01-16T10:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe("PAST_DUE");
			expect(await benefitsOf(customer.id, benefitId)).toHaveLength(1);

			await app.advance(clock.id, at("2030-02-03T10:00:00Z"));
			expect((await getSubscription(subscription.id)).status).toBe("UNPAID");
			expect(await benefitsOf(customer.id, benefitId)).toEqual([]);
		}, 600_000);

		it("ends the benefits on 15 Jan for a trial with no way to pay under the cancel setting", async () => {
			const { clock, customer, subscription, benefitId } = await startTrial({
				withPhone: false,
				cancelWithoutPaymentMethod: true,
				withBenefit: true,
			});

			await app.advance(clock.id, at("2030-01-15T11:00:00Z"));

			expect((await getSubscription(subscription.id)).status).toBe("CANCELED");
			expect(await benefitsOf(customer.id, benefitId)).toEqual([]);
		}, 300_000);

		it("sends exactly one trial-ending reminder, for the new date, after the trial end moves to 22 Jan", async () => {
			const { clock, subscription } = await startTrial();
			await app.advance(clock.id, at("2030-01-05T10:00:00Z"));
			const moved = await setTrialEnd(
				subscription.id,
				unix("2030-01-22T10:00:00Z"),
			);
			expect(moved.status, JSON.stringify(moved.json)).toBe(200);

			await app.advance(clock.id, at("2030-01-21T12:00:00Z"));

			const reminders = (
				await app.events("subscription.trial_will_end")
			).filter((event) => event.object_id === stripPrefix(subscription.id));
			expect(reminders.map((event) => event.data.renews_at)).toEqual([
				unix("2030-01-22T10:00:00Z"),
			]);
		}, 300_000);
	},
);
