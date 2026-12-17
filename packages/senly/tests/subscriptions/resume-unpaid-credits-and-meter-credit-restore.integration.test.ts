import {
	BillingInterval,
	CollectionMethod,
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
	"resumeSubscription unpaid credit settlement and double-consumption meter-credit restore (real PostgreSQL)",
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

		const createSeatPrice = async (unitAmount = 150_000) => {
			seq += 1;
			const product = await post<{ id: string }>("/products", {
				name: `Seat ${seq}`,
				type: Product.SERVICE,
			});
			return post<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: unitAmount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const createCustomer = async (startIso: string) => {
			seq += 1;
			const phone = `254718${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(`step9-${seq}`, new Date(startIso));
			const customer = await app.customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const invoicesFor = async (subscriptionId: string) => {
			const res = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=20`,
			);
			return res.json.data;
		};

		const customerBalance = async (customerId: string) =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		it("reconciles unpaid downgrade proration credit on resumeSubscription past period end instead of funding the resumed period", async () => {
			const { clock, customer } = await createCustomer(
				"2030-04-01T00:00:00.000Z",
			);
			const price = await createSeatPrice(150_000);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
				items: [{ price_id: price.id, quantity: 10 }],
			});
			const [initial] = await invoicesFor(sub.id);
			const april =
				initial!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${initial!.id}/finalize`, {})
					: initial!;
			expect(april.total).toBe(1_500_000);
			expect(april.amount_paid).toBe(0);

			await app.advance(clock.id, new Date("2030-04-04T00:00:00.000Z"));
			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: price.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			await post(`/subscriptions/${sub.id}/pause`, {});
			await app.advance(clock.id, new Date("2030-05-05T00:00:00.000Z"));
			await post(`/subscriptions/${sub.id}/resume`, {});

			const allInvoices = await invoicesFor(sub.id);
			const aprilAfter = allInvoices.find((inv) => inv.id === april.id)!;
			const may = allInvoices.find((inv) => inv.id !== april.id)!;

			expect(aprilAfter.amount_credited).toBeGreaterThan(1_000_000);
			expect(aprilAfter.amount_due).toBeLessThan(350_000);
			expect(may.total).toBe(150_000);
			expect(await customerBalance(customer.id)).toBe(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("preserves legitimate paid downgrade credit across pause and resume past period end", async () => {
			const { clock, customer, phone } = await createCustomer(
				"2030-04-01T00:00:00.000Z",
			);
			const price = await createSeatPrice(150_000);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 30,
				items: [{ price_id: price.id, quantity: 10 }],
			});
			const [initial] = await invoicesFor(sub.id);
			const april =
				initial!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${initial!.id}/finalize`, {})
					: initial!;
			const pi = await post<{ id: string }>("/payment_intents", {
				customer_id: customer.id,
				invoice_id: april.id,
				amount: april.amount_due,
				currency: Currency.KES,
				phone_number: `+${phone}`,
			});
			await post(`/payment_intents/${pi.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(await app.request<Invoice>("GET", `/invoices/${april.id}`)).json,
				(inv) => inv.status === "PAID",
			);

			await app.advance(clock.id, new Date("2030-04-04T00:00:00.000Z"));
			await put(`/subscriptions/${sub.id}`, {
				items: [{ price_id: price.id, quantity: 1 }],
				proration_behavior: ProrationBehavior.CREATE_PRORATIONS,
			});

			await post(`/subscriptions/${sub.id}/pause`, {});
			await app.advance(clock.id, new Date("2030-05-05T00:00:00.000Z"));
			await post(`/subscriptions/${sub.id}/resume`, {});

			const allInvoices = await invoicesFor(sub.id);
			const may = allInvoices.find((inv) => inv.id !== april.id)!;
			expect(may.total).toBe(0);
			expect(await checkLedgerConservation(app.database.adapter)).toEqual([]);
		});

		it("restores 100% of meter credits when a voided invoice consumed the same credit across two consumptions", async () => {
			const { customer } = await createCustomer("2030-04-01T00:00:00.000Z");
			const meter = await post<{ id: string }>("/meters", {
				name: `Tokens ${seq}`,
				slug: `tokens-${seq}`,
				event_name: `tokens_${seq}`,
				aggregation: "SUM",
				aggregation_property: "tokens",
			});
			const granted =
				await app.database.internalAdapter.insertCustomerMeterCredit({
					customer_id: stripPrefix(customer.id),
					meter_id: stripPrefix(meter.id),
					amount: 1_000,
					description: "manual_grant",
				});
			expect(granted.id).toBeTruthy();

			const draft = await post<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				auto_advance: false,
			});
			await post("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				description: "Metered usage",
				unit_amount: 10_000,
				quantity: 1,
			});
			const finalized = await post<Invoice>(
				`/invoices/${draft.id}/finalize`,
				{},
			);

			const invoiceRawId = stripPrefix(finalized.id);
			const meterRawId = stripPrefix(meter.id);
			const customerRawId = stripPrefix(customer.id);
			const creditRawId = stripPrefix(granted.id);

			await app.database.pool.query(
				`insert into customer_meter_credit_consumptions (id, customer_id, meter_id, invoice_id, amount, balance_sequence, idempotency_key)
				 values
				   ('01a28000-0000-7000-8000-000000000001', $1, $2, $3, 300, 2, $4),
				   ('01a28000-0000-7000-8000-000000000002', $1, $2, $3, 200, 3, $5)`,
				[
					customerRawId,
					meterRawId,
					invoiceRawId,
					`meter-credit:${invoiceRawId}:${meterRawId}`,
					`meter-credit:${invoiceRawId}:${meterRawId}:after-period-end`,
				],
			);
			await app.database.pool.query(
				`insert into customer_meter_credit_allocations (id, consumption_id, customer_meter_credit_id, customer_id, meter_id, amount)
				 values
				   ('01a28000-0000-7000-8000-000000000011', '01a28000-0000-7000-8000-000000000001', $1, $2, $3, 300),
				   ('01a28000-0000-7000-8000-000000000012', '01a28000-0000-7000-8000-000000000002', $1, $2, $3, 200)`,
				[creditRawId, customerRawId, meterRawId],
			);
			await app.database.pool.query(
				"update customer_meter_credit_balances set available = 500, sequence = 3 where customer_id = $1 and meter_id = $2",
				[customerRawId, meterRawId],
			);
			await app.database.pool.query(
				"update customer_meter_credit_remainders set remaining = 500 where customer_meter_credit_id = $1",
				[creditRawId],
			);

			await post(`/invoices/${finalized.id}/void`, {});

			const { rows: balRows } = await app.database.pool.query<{
				available: number;
			}>(
				"select available::int from customer_meter_credit_balances where customer_id = $1 and meter_id = $2",
				[customerRawId, meterRawId],
			);
			const { rows: remRows } = await app.database.pool.query<{
				remaining: number;
			}>(
				"select remaining::int from customer_meter_credit_remainders where customer_meter_credit_id = $1",
				[creditRawId],
			);
			expect(balRows[0]?.available).toBe(1_000);
			expect(remRows[0]?.remaining).toBe(1_000);
		});
	},
);
