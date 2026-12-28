import { daraja } from "@senly/provider/daraja";
import { simulator } from "@senly/provider/testing";
import {
	BillingInterval,
	CheckoutSessionStatus,
	Currency,
	InvoiceStatus,
	PaymentIntentStatus,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const SUCCESS_PHONE = "254708000001";
const DAY = 86_400;
const PLAN_AMOUNT = 150_000;
const ADDON_AMOUNT = 50_000;

type Session = {
	id: string;
	status: string;
	public_token: string;
	payment_intent_id: string | null;
	subscription_id: string | null;
};
type Subscription = {
	status: string;
	trial_start: number | null;
	trial_end: number | null;
};
type Invoice = {
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
};

describe.skipIf(skip !== null)(
	"SUBSCRIPTION checkout trial taken from any of its prices (real PostgreSQL + Redis)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp({
				providers: { mobile: simulator(daraja()) },
			});
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// STRUCTURAL: test helper forwards arbitrary JSON route request payloads to app.request.
		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		const monthlyPrice = async (
			name: string,
			unitAmount: number,
			trialDays: number | null,
		) => {
			const product = await created<{ id: string }>("/products", {
				name: `${name} ${seq}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
				trial_period_days: trialDays ?? undefined,
			});
		};

		const openCheckout = async (
			planTrial: number | null,
			addonTrial: number | null,
			clocked = true,
		) => {
			seq += 1;
			const phone = `25471300${String(seq).padStart(4, "0")}`;
			const customer = clocked
				? await app.customer(
						(await app.clock(`trial across prices ${seq}`, START)).id,
						phone,
					)
				: await created<{ id: string }>("/customers", {
						email: `trial-${seq}@example.com`,
						first_name: "Wanjiku",
						phone_number: `+${phone}`,
					});
			const plan = await monthlyPrice("Pro plan", PLAN_AMOUNT, planTrial);
			const addon = await monthlyPrice(
				"Reports add-on",
				ADDON_AMOUNT,
				addonTrial,
			);
			return created<Session>("/checkout/sessions", {
				mode: "SUBSCRIPTION",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [
					{ price_id: plan.id, quantity: 1 },
					{ price_id: addon.id, quantity: 1 },
				],
				checkout: { base_url: "https://duka.example.co.ke" },
			});
		};

		const quotedTotal = async (session: Session) =>
			(
				await app.request<{ amount_total: number }>(
					"GET",
					`/checkout/sessions/public/${session.public_token}`,
				)
			).json.amount_total;

		const pay = (session: Session) =>
			app.request<{ status?: string; error?: { code: string } }>(
				"POST",
				`/checkout/sessions/public/${session.public_token}/pay`,
				{ phone_number: SUCCESS_PHONE },
			);

		const outcome = async (session: Session) => {
			const current = (
				await app.request<Session>("GET", `/checkout/sessions/${session.id}`)
			).json;
			const subscription = (
				await app.request<Subscription>(
					"GET",
					`/subscriptions/${current.subscription_id}`,
				)
			).json;
			const invoices = (
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${current.subscription_id}&limit=100`,
				)
			).json.data;
			return {
				session: current.status,
				payment_intent_id: current.payment_intent_id,
				subscription: subscription.status,
				trial_days:
					subscription.trial_start === null || subscription.trial_end === null
						? null
						: (subscription.trial_end - subscription.trial_start) / DAY,
				invoices: invoices.map((invoice) => ({
					status: invoice.status,
					total: invoice.total,
					amount_paid: invoice.amount_paid,
				})),
			};
		};

		test.each([
			{ name: "the first price", planTrial: 14, addonTrial: null, days: 14 },
			{ name: "the second price", planTrial: null, addonTrial: 14, days: 14 },
			{
				name: "both prices, the longer",
				planTrial: 7,
				addonTrial: 30,
				days: 30,
			},
		])(
			"a trial on $name quotes KES 0, completes without a payment and starts a $days-day trial with no invoice",
			async ({ planTrial, addonTrial, days }) => {
				const session = await openCheckout(planTrial, addonTrial);

				expect(await quotedTotal(session)).toBe(0);
				const paid = await pay(session);
				expect(paid.status, JSON.stringify(paid.json)).toBe(200);
				expect(paid.json.status).toBe("not_required");

				expect(await outcome(session)).toEqual({
					session: CheckoutSessionStatus.COMPLETE,
					payment_intent_id: null,
					subscription: SubscriptionStatus.TRIALING,
					trial_days: days,
					invoices: [],
				});
			},
			120_000,
		);

		test("no trial on any price charges the quoted total, pays the first invoice with it and starts the subscription ACTIVE", async () => {
			const session = await openCheckout(null, null);

			expect(await quotedTotal(session)).toBe(PLAN_AMOUNT + ADDON_AMOUNT);
			const paid = await pay(session);
			expect(paid.status, JSON.stringify(paid.json)).toBe(202);
			const result = await app.waitFor(
				() => outcome(session),
				(current) =>
					current.session === CheckoutSessionStatus.COMPLETE &&
					current.invoices.every(
						(invoice) => invoice.status === InvoiceStatus.PAID,
					),
			);
			expect(result).toEqual({
				session: CheckoutSessionStatus.COMPLETE,
				payment_intent_id: expect.any(String),
				subscription: SubscriptionStatus.ACTIVE,
				trial_days: null,
				invoices: [
					{
						status: InvoiceStatus.PAID,
						total: PLAN_AMOUNT + ADDON_AMOUNT,
						amount_paid: PLAN_AMOUNT + ADDON_AMOUNT,
					},
				],
			});
			const intent = await app.request<{ status: string; amount: number }>(
				"GET",
				`/payment_intents/${result.payment_intent_id}`,
			);
			expect(intent.json).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				amount: PLAN_AMOUNT + ADDON_AMOUNT,
			});
		}, 120_000);

		test("with M-PESA inactive, a trial on the second price still completes and a checkout with no trial is refused", async () => {
			const trial = await openCheckout(null, 14, false);
			const charged = await openCheckout(null, null, false);
			const trialPaid = await pay(trial);
			expect(trialPaid.status, JSON.stringify(trialPaid.json)).toBe(200);
			expect(trialPaid.json.status).toBe("not_required");

			const chargedPaid = await pay(charged);
			expect(chargedPaid.status, JSON.stringify(chargedPaid.json)).toBe(400);
			expect(chargedPaid.json.error?.code).toBe("PAYMENT_METHOD_INACTIVE");
			expect(app.safaricomCalls()).toEqual([]);

			expect(await outcome(trial)).toMatchObject({
				session: CheckoutSessionStatus.COMPLETE,
				subscription: SubscriptionStatus.TRIALING,
				trial_days: 14,
				invoices: [],
			});
		}, 120_000);
	},
);
