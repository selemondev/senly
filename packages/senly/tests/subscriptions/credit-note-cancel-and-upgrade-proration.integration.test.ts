import {
	BillingInterval,
	CollectionMethod,
	CreditNoteOutcome,
	CreditNoteReason,
	Currency,
	Price,
	Product,
	ProrationBehavior,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { checkLedgerConservation } from "@/core/ledger/ledger-reconciliation";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();

type Subscription = {
	id: string;
	status: string;
	items: { id: string; quantity: number; price: { id: string } }[];
};

type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
	amount_credited: number;
};

describe.skipIf(unavailable !== null)(
	"credit-note cancel double-dip and CREATE_PRORATIONS upgrade proration (real PostgreSQL)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const post = async <T>(path: string, body: JsonObject): Promise<T> => {
			const res = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
			return res.json;
		};

		const put = async <T>(path: string, body: JsonObject): Promise<T> => {
			const res = await app.request<T>("PUT", path, body);
			expect([200, 201], JSON.stringify(res.json)).toContain(res.status);
			return res.json;
		};

		const getInvoice = async (invoiceId: string) =>
			(await app.request<Invoice>("GET", `/invoices/${invoiceId}`)).json;

		const ensureFinalized = async (inv: Invoice): Promise<Invoice> => {
			if (inv.status !== "DRAFT") return inv;
			const res = await app.request<Invoice>(
				"POST",
				`/invoices/${inv.id}/finalize`,
				{},
			);
			if (res.status === 200 || res.status === 201) return res.json;
			if (res.status === 409) return getInvoice(inv.id);
			throw new Error(
				`Unexpected finalize status ${res.status}: ${JSON.stringify(res.json)}`,
			);
		};

		const payInvoice = async (
			invoiceId: string,
			customerId: string,
			phone: string,
			amount: number,
			expectedTotalPaid: number,
		) => {
			const pi = await post<{ id: string }>("/payment_intents", {
				customer_id: customerId,
				invoice_id: invoiceId,
				amount,
				currency: Currency.KES,
				phone_number: `+${phone}`,
			});
			await post(`/payment_intents/${pi.id}/confirm`, {});
			await app.waitFor(
				() => getInvoice(invoiceId),
				(inv) => inv.amount_paid >= expectedTotalPaid,
			);
		};

		const createRecurringPrice = async (
			unitAmount: number,
			interval: BillingInterval = BillingInterval.MONTH,
		) => {
			seq += 1;
			const product = await post<{ id: string }>("/products", {
				name: `Plan ${seq}`,
				type: Product.SERVICE,
			});
			return post<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: interval,
				billing_interval_count: 1,
			});
		};

		const createPaidSubscription = async (
			unitAmount: number,
			startIso: string,
			parts = 1,
		) => {
			seq += 1;
			const phone = `254714${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(`step2-${seq}`, new Date(startIso));
			const customer = await app.customer(clock.id, phone);
			const price = await createRecurringPrice(unitAmount);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				items: [{ price_id: price.id, quantity: 1 }],
			});
			const listRes = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${sub.id}&limit=10`,
			);
			const first = listRes.json.data[0]!;
			const openInvoice = await ensureFinalized(first);
			expect(openInvoice.status).toBe("OPEN");
			const partAmount = Math.floor(openInvoice.amount_due / parts);
			let paidSoFar = 0;
			for (let i = 0; i < parts; i += 1) {
				const amount =
					i === parts - 1
						? openInvoice.amount_due - partAmount * (parts - 1)
						: partAmount;
				paidSoFar += amount;
				await payInvoice(openInvoice.id, customer.id, phone, amount, paidSoFar);
			}
			const paid = await getInvoice(openInvoice.id);
			expect(paid.status).toBe("PAID");
			return { clock, customer, phone, price, sub, invoice: paid };
		};

		const customerBalance = async (customerId: string): Promise<number> =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		const invoicesFor = async (subscriptionId: string): Promise<Invoice[]> => {
			const res = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=20`,
			);
			return res.json.data;
		};

		it("full CUSTOMER_BALANCE credit note followed by prorate cancel creates zero second credit and refuses cash refund", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				1_000_000,
				"2030-04-01T00:00:00.000Z",
			);
			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));

			await post("/credit_notes", {
				invoice_id: invoice.id,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				amount: 1_000_000,
			});
			expect(await customerBalance(customer.id)).toBe(1_000_000);

			const refundCancel = await app.request<{ error?: { code?: string } }>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: true, refund: true },
			);
			expect(refundCancel.status).toBe(409);

			await post(`/subscriptions/${sub.id}/cancel`, {
				cancel_at_period_end: false,
				prorate: true,
				refund: false,
			});
			expect(await customerBalance(customer.id)).toBe(1_000_000);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("partial CUSTOMER_BALANCE credit note caps prorate refund to remaining net paid", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				1_000_000,
				"2030-04-01T00:00:00.000Z",
			);
			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));

			await post("/credit_notes", {
				invoice_id: invoice.id,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				amount: 600_000,
			});
			expect(await customerBalance(customer.id)).toBe(600_000);

			const canceled = await post<{
				proration_refund: { amount: number } | null;
			}>(`/subscriptions/${sub.id}/cancel`, {
				cancel_at_period_end: false,
				prorate: true,
				refund: true,
			});
			expect(canceled.proration_refund?.amount).toBe(400_000);
			expect(await customerBalance(customer.id)).toBe(600_000);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("multi-PI partial-payment invoice caps prorate refund after partial CUSTOMER_BALANCE credit note", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				1_000_000,
				"2030-04-01T00:00:00.000Z",
				2,
			);
			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));

			await post("/credit_notes", {
				invoice_id: invoice.id,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				amount: 700_000,
			});
			expect(await customerBalance(customer.id)).toBe(700_000);

			const canceled = await post<{
				proration_refund: { amount: number } | null;
			}>(`/subscriptions/${sub.id}/cancel`, {
				cancel_at_period_end: false,
				prorate: true,
				refund: true,
			});
			expect(canceled.proration_refund?.amount).toBe(300_000);
			expect(await customerBalance(customer.id)).toBe(700_000);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("full CUSTOMER_BALANCE credit note blocks double-dipping on mid-period interval switch", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				1_000_000,
				"2030-04-01T00:00:00.000Z",
			);
			const yearly = await createRecurringPrice(
				10_000_000,
				BillingInterval.YEAR,
			);
			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));

			await post("/credit_notes", {
				invoice_id: invoice.id,
				outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
				reason: CreditNoteReason.ORDER_CHANGE,
				amount: 1_000_000,
			});
			expect(await customerBalance(customer.id)).toBe(1_000_000);

			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: yearly.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});
			const allInvoices = await invoicesFor(sub.id);
			const switchDraft = allInvoices.find((inv) => inv.id !== invoice.id)!;
			const switchInvoice = await ensureFinalized(switchDraft);
			expect(switchInvoice.total).toBe(10_000_000);
			expect(switchInvoice.amount_due).toBe(9_000_000);
			expect(await customerBalance(customer.id)).toBe(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("CREATE_PRORATIONS upgrade ($10 -> $1,000) then Day-2 prorate cancel bills only ~1 day of the $1,000 plan and refuses cash refund", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				100_000,
				"2030-04-01T00:00:00.000Z",
			);
			const enterprise = await createRecurringPrice(10_000_000);

			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));
			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: enterprise.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			await app.advance(clock.id, new Date("2030-04-03T00:00:00.000Z"));
			const badRefund = await app.request(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: true, refund: true },
			);
			expect(badRefund.status).toBe(409);

			await post(`/subscriptions/${sub.id}/cancel`, {
				cancel_at_period_end: false,
				prorate: true,
				refund: false,
			});

			const allInvoices = await invoicesFor(sub.id);
			const closing = allInvoices.find((inv) => inv.id !== invoice.id)!;
			expect(closing.total).toBeGreaterThan(200_000);
			expect(closing.total).toBeLessThan(400_000);
			expect(await customerBalance(customer.id)).toBe(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("CREATE_PRORATIONS upgrade ($10 -> $1,000) then Day-2 interval switch bills ~1 day of the $1,000 plan plus annual plan", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				100_000,
				"2030-04-01T00:00:00.000Z",
			);
			const enterprise = await createRecurringPrice(10_000_000);
			const annual = await createRecurringPrice(
				20_000_000,
				BillingInterval.YEAR,
			);

			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));
			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: enterprise.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			await app.advance(clock.id, new Date("2030-04-03T00:00:00.000Z"));
			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: annual.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			const allInvoices = await invoicesFor(sub.id);
			const switchInvoice = allInvoices.find((inv) => inv.id !== invoice.id)!;
			expect(switchInvoice.total).toBeGreaterThan(20_200_000);
			expect(switchInvoice.total).toBeLessThan(20_400_000);
			expect(await customerBalance(customer.id)).toBe(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("concurrent full CUSTOMER_BALANCE credit note and prorate cancel never exceed paid amount", async () => {
			const { clock, customer, sub, invoice } = await createPaidSubscription(
				1_000_000,
				"2030-04-01T00:00:00.000Z",
			);
			await app.advance(clock.id, new Date("2030-04-02T00:00:00.000Z"));

			const [creditRes, cancelRes] = await Promise.all([
				app.request("POST", "/credit_notes", {
					invoice_id: invoice.id,
					outcome: CreditNoteOutcome.CUSTOMER_BALANCE,
					reason: CreditNoteReason.ORDER_CHANGE,
					amount: 1_000_000,
				}),
				app.request("POST", `/subscriptions/${sub.id}/cancel`, {
					prorate: true,
					refund: false,
				}),
			]);

			expect([200, 201]).toContain(cancelRes.status);
			expect([200, 201, 400, 409]).toContain(creditRes.status);
			const balance = await customerBalance(customer.id);
			expect(balance).toBeLessThanOrEqual(1_000_000);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});
	},
);
