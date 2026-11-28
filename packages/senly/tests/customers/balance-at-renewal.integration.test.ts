import {
	BillingInterval,
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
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
const RENEWAL = new Date("2030-02-01T00:00:00Z");
const PRO = 150_000;

type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	amount_due: number;
	balance_applied: number;
	subscription_id: string | null;
	lines: { description: string; amount: number }[];
};
type PaymentIntent = { id: string; status: string; amount: number };

describe.skipIf(unavailable !== null)(
	"the customer balance at renewal and when a sent invoice is voided (real PostgreSQL + Redis + worker)",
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

		const proPrice = async () =>
			created<{ id: string }>("/prices", {
				product_id: (
					await created<{ id: string }>("/products", {
						name: `Pro ${crypto.randomUUID().slice(0, 8)}`,
						type: Product.SERVICE,
					})
				).id,
				unit_amount: PRO,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});

		const seedCustomer = async () => {
			phoneSeq += 1;
			const phone = `254709${String(200_000 + phoneSeq).slice(-6)}`;
			const clock = await app.clock(`balance ${phoneSeq}`, START);
			const customer = await app.customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			return { clock, customer, method };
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

		const balanceOf = async (customerId: string) =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance::text as balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		const grant = async (customerId: string, amount: number) => {
			const granted = await app.request(
				"POST",
				`/customers/${customerId}/balance_transactions`,
				{ amount, currency: Currency.KES, description: "Goodwill credit" },
			);
			expect(granted.status, JSON.stringify(granted.json)).toBe(201);
		};

		const subscribe = async (
			customerId: string,
			methodId: string,
			priceId: string,
		) => {
			const known = new Set((await intentsFor(customerId)).map((i) => i.id));
			const subscription = await created<{ id: string }>("/subscriptions", {
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				payment_method_id: methodId,
			});
			const [first] = (await intentsFor(customerId)).filter(
				(intent) => !known.has(intent.id),
			);
			await created(`/payment_intents/${first!.id}/confirm`, {});
			await app.waitFor(
				async () =>
					(
						await app.request<{ status: string }>(
							"GET",
							`/subscriptions/${subscription.id}`,
						)
					).json,
				(row) => row.status === "ACTIVE",
			);
			await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 1 && rows[0]!.status === InvoiceStatus.PAID,
			);
			return subscription;
		};

		const renewalInvoice = async (subscriptionId: string) => {
			const rows = await app.waitFor(
				() => invoicesFor(subscriptionId),
				(invoices) =>
					invoices.length === 2 &&
					invoices.every((invoice) => invoice.status === InvoiceStatus.PAID),
			);
			return rows.find((row) => row.balance_applied > 0) ?? rows[0]!;
		};

		it("a balance of KES 500 at a Pro renewal applies KES 500, prompts for exactly KES 1,000 and leaves the balance at 0", async () => {
			const { clock, customer, method } = await seedCustomer();
			const price = await proPrice();
			const subscription = await subscribe(customer.id, method.id, price.id);
			await grant(customer.id, 50_000);
			const before = stkAmounts.length;

			await app.advance(clock.id, RENEWAL);
			const renewal = await renewalInvoice(subscription.id);

			expect(renewal).toMatchObject({
				total: PRO,
				balance_applied: 50_000,
				amount_paid: PRO,
				amount_due: 0,
			});
			expect(
				(await intentsFor(customer.id))
					.map((intent) => intent.amount)
					.sort((a, b) => a - b),
			).toEqual([100_000, 150_000]);
			expect(stkAmounts.slice(before)).toEqual([1_000]);
			expect(await balanceOf(customer.id)).toBe(0);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 180_000);

		it("a balance of KES 2,000 at a Pro renewal marks the invoice PAID at finalization, sends no prompt and leaves KES 500", async () => {
			const { clock, customer, method } = await seedCustomer();
			const price = await proPrice();
			const subscription = await subscribe(customer.id, method.id, price.id);
			await grant(customer.id, 200_000);
			const before = stkAmounts.length;

			await app.advance(clock.id, RENEWAL);
			const renewal = await renewalInvoice(subscription.id);

			expect(renewal).toMatchObject({
				status: InvoiceStatus.PAID,
				total: PRO,
				balance_applied: PRO,
				amount_paid: PRO,
				amount_due: 0,
			});
			expect(await intentsFor(customer.id)).toHaveLength(1);
			expect(stkAmounts.slice(before)).toEqual([]);
			expect(await balanceOf(customer.id)).toBe(50_000);
		}, 180_000);

		it("a balance of KES 500.50 at a Pro renewal leaves a whole-shilling amount due of KES 1,000 with a rounding line of KES 0.50, and the invoice can be paid", async () => {
			const { clock, customer, method } = await seedCustomer();
			const price = await proPrice();
			const subscription = await subscribe(customer.id, method.id, price.id);
			await grant(customer.id, 50_050);
			const before = stkAmounts.length;

			await app.advance(clock.id, RENEWAL);
			const renewal = await renewalInvoice(subscription.id);

			expect(renewal).toMatchObject({
				status: InvoiceStatus.PAID,
				balance_applied: 50_050,
				amount_due: 0,
			});
			expect(
				renewal.lines.filter((line) => line.description === "Rounding"),
			).toEqual([expect.objectContaining({ amount: 50 })]);
			expect(
				(await intentsFor(customer.id))
					.map((intent) => intent.amount)
					.sort((a, b) => a - b),
			).toEqual([100_000, 150_000]);
			expect(stkAmounts.slice(before)).toEqual([1_000]);
			expect(await balanceOf(customer.id)).toBe(0);
		}, 180_000);

		it("two KES 1,500 invoices that finalize at the same time against a balance of KES 1,500 apply KES 1,500 in total, leave the balance at 0 and prompt for the rest", async () => {
			const { clock, customer, method } = await seedCustomer();
			const first = await subscribe(
				customer.id,
				method.id,
				(await proPrice()).id,
			);
			const second = await subscribe(
				customer.id,
				method.id,
				(await proPrice()).id,
			);
			await grant(customer.id, PRO);
			const before = stkAmounts.length;
			const promptedBefore = (await intentsFor(customer.id)).reduce(
				(total, intent) => total + intent.amount,
				0,
			);

			await app.advance(clock.id, RENEWAL);
			const renewals = await Promise.all(
				[first, second].map(async (subscription) => {
					const rows = await app.waitFor(
						() => invoicesFor(subscription.id),
						(invoices) =>
							invoices.length === 2 &&
							invoices.every(
								(invoice) => invoice.status === InvoiceStatus.PAID,
							),
					);
					return rows;
				}),
			);

			const invoices = renewals.flat();
			expect(
				invoices.reduce((total, invoice) => total + invoice.balance_applied, 0),
			).toBe(PRO);
			const promptedAfter = (await intentsFor(customer.id)).reduce(
				(total, intent) => total + intent.amount,
				0,
			);
			expect(promptedAfter - promptedBefore).toBe(PRO);
			expect(stkAmounts.slice(before).reduce((a, b) => a + b, 0)).toBe(1_500);
			expect(await balanceOf(customer.id)).toBe(0);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 240_000);

		it("voiding an invoice with KES 500 of balance applied returns KES 500 once, also with 12 void calls at the same time", async () => {
			const { customer } = await seedCustomer();
			await grant(customer.id, 50_000);
			const draft = await created<{ id: string }>("/invoices", {
				customer_id: customer.id,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			const price = await proPrice();
			await created("/invoice_line_items", {
				invoice_id: draft.id,
				price_id: price.id,
				description: "Pro",
				quantity: 1,
				unit_amount: PRO,
				currency: Currency.KES,
			});
			const open = await created<Invoice>(`/invoices/${draft.id}/finalize`, {
				auto_advance: false,
			});
			expect(open.status).toBe(InvoiceStatus.OPEN);
			const applied = (
				await app.request<Invoice>("GET", `/invoices/${draft.id}`)
			).json;
			expect(applied).toMatchObject({
				balance_applied: 50_000,
				amount_due: 100_000,
			});
			expect(await balanceOf(customer.id)).toBe(0);

			const answers = await Promise.all(
				Array.from({ length: 12 }, () =>
					app.request("POST", `/invoices/${draft.id}/void`, {}),
				),
			);

			expect(answers.filter((answer) => answer.status === 200)).toHaveLength(1);
			for (const answer of answers) {
				expect([200, 409], JSON.stringify(answer.json)).toContain(
					answer.status,
				);
			}
			expect(await balanceOf(customer.id)).toBe(50_000);
			const returned = await app.database.pool.query<{ amount: number }>(
				`select amount::int from customer_balance_transactions
				  where invoice_id = $1 and type = 'INVOICE_VOID_RETURNED'`,
				[stripPrefix(draft.id)],
			);
			expect(returned.rows).toEqual([{ amount: 50_000 }]);
			expect(await app.ledgerBalanced()).toBe(true);
		}, 180_000);
	},
);
