// A one-time purchase on a test clock: checkout, a successful simulated STK payment, the invoice paid,
// the ledger posted, the product's benefit granted and the webhook delivered.
import {
	BenefitGrantStatus,
	CheckoutSessionStatus,
	CollectionMethod,
	EventsEnum,
	InvoiceStatus,
	PaymentIntentStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { DEFAULT_VERSION } from "@/core/utils/version";
import type { TestClockApp } from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
	WEBHOOK_URL,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const PRICE = 50_000;

type Resource = { id: string; status?: string };
type Invoice = Resource & {
	amount_due: number;
	amount_paid: number;
	payment_intent_id: string | null;
	paid_at: number | null;
};

describe.skipIf(skip !== null)(
	"one-time purchase on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		// Create routes answer 200 or 201 depending on the resource; the flow, not the code, is under test.
		const created = async <T extends Resource>(
			path: string,
			body: unknown,
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect(
				[200, 201],
				`${path}: ${result.status} ${JSON.stringify(result.json)}`,
			).toContain(result.status);
			return result.json;
		};

		it("pays the checkout, the invoice and the ledger, grants the benefit and sends the webhook", async () => {
			const clock = await app.clock("one-time", START);
			const customer = await app.customer(clock.id, "254708000001");
			await created("/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [
					EventsEnum.INVOICE_PAID,
					EventsEnum.CHECKOUT_SESSION_COMPLETED,
				],
				api_version: DEFAULT_VERSION,
			});

			const product = await created("/products", { name: "Lifetime pass" });
			const price = await created("/prices", {
				product_id: product.id,
				unit_amount: PRICE,
				type: "ONE_TIME",
			});
			const benefit = await created("/benefits", {
				type: "FEATURE_FLAG",
				name: "Pro features",
				slug: "pro-features",
				properties: { flag: "pro" },
			});
			await created(`/products/${product.id}/benefits`, {
				benefit_id: benefit.id,
			});

			const session = await created("/checkout/sessions", {
				mode: "PAYMENT",
				customer_id: customer.id,
				success_url: "/thanks",
				cancel_url: "/cancel",
				line_items: [{ price_id: price.id, quantity: 1 }],
			});
			const draft = await created<Invoice>("/invoices", {
				customer_id: customer.id,
				collection_method: CollectionMethod.CHARGE_AUTOMATICALLY,
			});
			await created("/invoice_line_items", {
				invoice_id: draft.id,
				price_id: price.id,
				description: "Lifetime pass",
				unit_amount: PRICE,
			});
			const open = await created<Invoice>(`/invoices/${draft.id}/finalize`, {
				auto_advance: false,
			});
			expect(open).toMatchObject({
				status: InvoiceStatus.OPEN,
				amount_due: PRICE,
			});

			const intent = await created("/payment_intents", {
				amount: PRICE,
				phone_number: "+254708000001",
				customer_id: customer.id,
				invoice_id: draft.id,
			});
			// No public route pays a PAYMENT-mode checkout session; the agent orders route is the only code
			// that links one to its payment intent, so the test makes the same call.
			await app.context.internalAdapter.updateCheckoutSession(
				stripPrefix(session.id),
				{ payment_intent_id: stripPrefix(intent.id) },
			);
			const confirmed = await app.request(
				"POST",
				`/payment_intents/${intent.id}/confirm`,
				{},
			);
			expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);

			const paid = await app.waitFor(
				async () =>
					(await app.request<Invoice>("GET", `/invoices/${draft.id}`)).json,
				(invoice) => invoice.status === InvoiceStatus.PAID,
			);
			expect(paid).toMatchObject({
				amount_paid: PRICE,
				amount_due: 0,
				payment_intent_id: intent.id,
				// Settled on the clock, not on the wall clock.
				paid_at: Math.floor(START.getTime() / 1000),
			});
			const succeeded = await app.request(
				"GET",
				`/payment_intents/${intent.id}`,
			);
			expect(succeeded.json).toMatchObject({
				status: PaymentIntentStatus.SUCCEEDED,
				test_clock_id: clock.id,
			});

			const completed = await app.waitFor(
				async () =>
					(
						await app.request<Resource>(
							"GET",
							`/checkout/sessions/${session.id}`,
						)
					).json,
				(row) => row.status === CheckoutSessionStatus.COMPLETE,
			);
			expect(completed.id).toBe(session.id);
			const grants = await app.waitFor(
				() =>
					app.context.internalAdapter.findBenefitGrantsByPaymentIntent(
						stripPrefix(intent.id),
					),
				(rows) => rows.some((row) => row.status === BenefitGrantStatus.GRANTED),
			);
			expect(
				grants.map((grant) => [
					grant.benefit_id,
					grant.customer_id,
					grant.status,
					grant.granted_at,
				]),
			).toEqual([
				[
					benefit.id,
					customer.id,
					BenefitGrantStatus.GRANTED,
					Math.floor(START.getTime() / 1000),
				],
			]);

			const { rows: legs } = await app.database.pool.query<{
				account: string;
				direction: string;
				amount: number;
			}>(
				`select account, direction, amount from ledger_entries
				  where source_id in ($1, $2) order by account, direction`,
				[intent.id, stripPrefix(intent.id)],
			);
			expect(legs.length).toBeGreaterThanOrEqual(2);
			const total = (direction: string) =>
				legs
					.filter((leg) => leg.direction === direction)
					.reduce((sum, leg) => sum + leg.amount, 0);
			expect(total("DEBIT")).toBe(total("CREDIT"));
			expect(await app.ledgerViolations()).toEqual([]);

			const hooks = await app.waitFor(
				async () => app.webhooks().map((hit) => hit.type),
				(types) =>
					types.includes(EventsEnum.INVOICE_PAID) &&
					types.includes(EventsEnum.CHECKOUT_SESSION_COMPLETED),
			);
			expect(
				hooks.filter((type) => type === EventsEnum.INVOICE_PAID),
			).toHaveLength(1);
			expect(app.safaricomCalls()).toHaveLength(0);
		}, 120_000);
	},
);
