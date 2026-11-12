import {
	BillingInterval,
	Currency,
	Price,
	Product,
	ProrationBehavior,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const realCreateSimulatorFetch = simulatorFetch.createSimulatorFetch;
const START = new Date("2030-01-01T00:00:00Z");

type Subscription = { id: string; status: string };
type Invoice = {
	id: string;
	status: string;
	subtotal: number;
	tax: number;
	total: number;
	amount_due: number;
	amount_paid: number;
	lines: { description: string; amount: number; unit_amount: number }[];
};
type PaymentIntent = {
	id: string;
	status: string;
	amount: number;
	invoice_id: string | null;
};

describe.skipIf(unavailable !== null)(
	"charges the system computes round down to whole shillings (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		const stkAmounts: number[] = [];
		const spy = vi.spyOn(simulatorFetch, "createSimulatorFetch");
		let phoneSeq = 0;

		beforeAll(async () => {
			spy.mockImplementation((deps) => {
				const inner = realCreateSimulatorFetch(deps);
				// SAFETY: the simulator fetch takes a path and a JSON body string and resolves to a result record.
				const forward = inner as unknown as (
					path: string,
					init?: { body?: string },
				) => Promise<unknown>;
				const recording = async (path: string, init?: { body?: string }) => {
					if (path === "/mpesa/stkpush/v1/processrequest") {
						// SAFETY: the Daraja client always sends a JSON string built from its STK payload.
						const payload = JSON.parse(init?.body ?? "{}") as {
							Amount: number;
						};
						stkAmounts.push(payload.Amount);
					}
					return forward(path, init);
				};
				// SAFETY: the client only calls the function with a path and an init body, as `recording` accepts.
				return recording as unknown as typeof inner;
			});
			app = await createTestClockApp();
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
			spy.mockRestore();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const monthlyPrice = async (amount: number, tax?: number) => {
			const product = await created<{ id: string }>("/products", {
				name: `Plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
				...(tax === undefined ? {} : { tax }),
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const seedCustomer = async () => {
			phoneSeq += 1;
			const phone = `254708${String(100_000 + phoneSeq).slice(-6)}`;
			const clock = await app.clock(`rounding ${phoneSeq}`, START);
			const customer = await app.customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			return { customer, method };
		};

		const intentsFor = async (customerId: string) =>
			(
				await app.request<{ data: PaymentIntent[] }>(
					"GET",
					`/payment_intents?customer_id=${customerId}&limit=100`,
				)
			).json.data;

		const invoicesFor = async (subscriptionId: string) =>
			(
				await app.request<{ data: Invoice[] }>(
					"GET",
					`/invoices?subscription_id=${subscriptionId}&limit=100`,
				)
			).json.data;

		const activeSubscription = async (
			customerId: string,
			methodId: string,
			priceId: string,
			quantity = 1,
		) => {
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity }],
				payment_method_id: methodId,
			});
			const [first] = await intentsFor(customerId);
			await created(`/payment_intents/${first!.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<Subscription>(
							"GET",
							`/subscriptions/${subscription.id}`,
						)
					).json,
				(row) => row.status === "ACTIVE",
			);
			return subscription;
		};

		const upgrade = async (subscriptionId: string, priceId: string) => {
			const result = await app.request(
				"PUT",
				`/subscriptions/${subscriptionId}`,
				{
					items: [{ price_id: priceId, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				},
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
		};

		const creditsPosted = async () =>
			(
				await app.database.pool.query<{ n: number }>(
					"select count(*)::int as n from ledger_entries where account = 'CREDITS_LIABILITY'",
				)
			).rows[0]!.n;

		it("charges a 29,333 proration as 29,300 with a -33 Rounding line and an STK push of KES 293", async () => {
			const { customer, method } = await seedCustomer();
			const basic = await monthlyPrice(10_000);
			const pro = await monthlyPrice(39_333);
			const subscription = await activeSubscription(
				customer.id,
				method.id,
				basic.id,
			);
			const before = stkAmounts.length;

			await upgrade(subscription.id, pro.id);

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.some((row) => row.total !== 10_000 && row.status === "PAID"),
			);
			const proration = invoices.find((row) => row.total !== 10_000)!;
			expect(proration).toMatchObject({
				subtotal: 29_300,
				tax: 0,
				total: 29_300,
				amount_paid: 29_300,
				amount_due: 0,
			});
			expect(
				proration.lines.filter((line) => line.description === "Rounding"),
			).toEqual([expect.objectContaining({ amount: -33, unit_amount: -33 })]);
			const intents = await intentsFor(customer.id);
			expect(intents.map((intent) => intent.amount).toSorted()).toEqual([
				10_000, 29_300,
			]);
			expect(stkAmounts.slice(before)).toEqual([293]);
			expect(await creditsPosted()).toBe(0);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);

		it("settles a 50-minor-unit proration as paid without an intent or an STK push", async () => {
			const { customer, method } = await seedCustomer();
			const basic = await monthlyPrice(10_000);
			const pro = await monthlyPrice(10_050);
			const subscription = await activeSubscription(
				customer.id,
				method.id,
				basic.id,
			);
			const before = stkAmounts.length;

			await upgrade(subscription.id, pro.id);

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.some((row) => row.total !== 10_000 && row.status === "PAID"),
			);
			const proration = invoices.find((row) => row.total !== 10_000)!;
			expect(proration).toMatchObject({
				total: 0,
				amount_paid: 0,
				amount_due: 0,
			});
			expect(
				proration.lines.filter((line) => line.description === "Rounding"),
			).toEqual([expect.objectContaining({ amount: -50 })]);
			expect(await intentsFor(customer.id)).toHaveLength(1);
			expect(stkAmounts.slice(before)).toEqual([]);
			expect(await creditsPosted()).toBe(0);
		}, 120_000);

		it("settles a taxed 77-minor-unit proration as paid without an intent or an STK push", async () => {
			const { customer, method } = await seedCustomer();
			const basic = await monthlyPrice(10_000, 16);
			const pro = await monthlyPrice(10_066, 16);
			const subscription = await activeSubscription(
				customer.id,
				method.id,
				basic.id,
			);
			const before = stkAmounts.length;

			await upgrade(subscription.id, pro.id);

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length > 1 && rows.every((row) => row.status === "PAID"),
			);
			const proration = invoices.find((row) => row.total !== 11_600)!;
			expect(proration).toMatchObject({
				total: 0,
				amount_paid: 0,
				amount_due: 0,
			});
			expect(
				proration.lines.filter((line) => line.description === "Rounding"),
			).toHaveLength(1);
			expect(await intentsFor(customer.id)).toHaveLength(1);
			expect(stkAmounts.slice(before)).toEqual([]);
		}, 120_000);

		it("charges a first invoice of 3,477 with VAT as 3,400 with a -77 Rounding line and an STK push of KES 34", async () => {
			const { customer, method } = await seedCustomer();
			const price = await monthlyPrice(999, 16);
			const before = stkAmounts.length;

			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 3 }],
				payment_method_id: method.id,
			});

			const [intent] = await intentsFor(customer.id);
			expect(intent).toMatchObject({ amount: 3_400 });
			const [invoice] = await invoicesFor(subscription.id);
			expect(invoice).toMatchObject({
				subtotal: 2_920,
				tax: 480,
				total: 3_400,
				amount_due: 3_400,
			});
			expect(
				invoice!.lines.filter((line) => line.description === "Rounding"),
			).toEqual([expect.objectContaining({ amount: -77 })]);

			await created(`/payment_intents/${intent!.id}/confirm`, {});
			await app.waitFor(
				async () => (await intentsFor(customer.id))[0]!,
				(row) => row.status === "SUCCEEDED",
			);
			expect(stkAmounts.slice(before)).toEqual([34]);
			expect(await creditsPosted()).toBe(0);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 120_000);
	},
);
