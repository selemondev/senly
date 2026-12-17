import {
	BillingInterval,
	Currency,
	Price,
	Product,
	ProrationBehavior,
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
const unix = (iso: string) => Date.parse(iso) / 1000;

const BASIC = 100_000;
const PRO = 150_000;
const PRO_YEARLY = 1_500_000;

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	billing_cycle_anchor: number | null;
	cancel_at_period_end: boolean;
	items: { id: string; quantity: number; price: { id: string } }[];
};
type InvoiceLine = {
	description: string;
	amount: number;
	unit_amount: number;
};
type Invoice = {
	payment_intent_id: string | null;
	payment_method_id: string | null;
	id: string;
	status: string;
	subtotal: number;
	tax: number;
	total: number;
	amount_due: number;
	amount_paid: number;
	description: string | null;
	attempt_count: number;
	next_payment_attempt: number | null;
	lines: InvoiceLine[];
	period: { start: number; end: number };
};
type PaymentIntent = {
	id: string;
	status: string;
	amount: number;
	phone_number: string | null;
	latest_attempt: {
		status: string;
		last_error: { code: string } | null;
	} | null;
};
type ApiFailure = { error: { code: string; status: number } };
type UpgradeBody = {
	items: { price_id: string; quantity: number }[];
	proration_behavior?: ProrationBehavior;
};

describe.skipIf(unavailable !== null)(
	"proration of mid-period changes on a test clock (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		const prompts: { phone: string; amount: number }[] = [];
		const spy = vi.spyOn(simulatorFetch, "createSimulatorFetch");
		let phoneSeq = 0;

		beforeAll(async () => {
			spy.mockImplementation((deps) => {
				const inner = realCreateSimulatorFetch(deps);
				return async (path, init) => {
					if (path === "/mpesa/stkpush/v1/processrequest") {
						// SAFETY: the Daraja client always sends a JSON string built from its STK payload.
						const payload = JSON.parse(init?.body ?? "{}") as {
							Amount: number;
							PartyA: string;
						};
						prompts.push({ phone: payload.PartyA, amount: payload.Amount });
					}
					return inner(path, init);
				};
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

		const price = async (
			amount: number,
			interval: BillingInterval = BillingInterval.MONTH,
		) => {
			const product = await created<{ id: string }>("/products", {
				name: `Plan ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: interval,
				billing_interval_count: 1,
			});
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesFor = async (subscriptionId: string) => {
			const { json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			return json.data.toSorted(
				(a, b) =>
					a.period.start - b.period.start ||
					a.total - b.total ||
					(a.id < b.id ? -1 : 1),
			);
		};

		const intentsFor = async (customerId: string) =>
			(
				await app.request<{ data: PaymentIntent[] }>(
					"GET",
					`/payment_intents?customer_id=${customerId}&limit=100`,
				)
			).json.data;

		const seed = async (start: string, quantity: number, priceId: string) => {
			phoneSeq += 1;
			const phone = `254709${String(100_000 + phoneSeq).slice(-6)}`;
			const clock = await app.clock(`proration ${phoneSeq}`, new Date(start));
			const customer = await app.customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: priceId, quantity }],
				payment_method_id: method.id,
			});
			const [first] = await intentsFor(customer.id);
			await created(`/payment_intents/${first!.id}/confirm`, {});
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === "ACTIVE",
			);
			return { clock, customer, method, phone, subscription };
		};

		const advance = (clockId: string, iso: string) =>
			app.advance(clockId, new Date(iso));

		const upgradeTo = (
			subscriptionId: string,
			priceId: string,
			behavior: ProrationBehavior | null = ProrationBehavior.ALWAYS_INVOICE,
			quantity = 1,
		) => {
			const body: UpgradeBody = {
				items: [{ price_id: priceId, quantity }],
			};
			if (behavior !== null) {
				body.proration_behavior = behavior;
			}
			return app.request<Subscription & ApiFailure>(
				"PUT",
				`/subscriptions/${subscriptionId}`,
				body,
			);
		};

		const payOpenInvoice = async (subscriptionId: string, count = 2) => {
			const invoices = await app.waitFor(
				() => invoicesFor(subscriptionId),
				(rows) => rows.length === count && rows[count - 1]!.status === "OPEN",
			);
			const invoice = invoices[count - 1]!;
			expect(invoice.amount_paid).toBe(0);
			if (invoice.payment_intent_id) {
				await created(
					`/payment_intents/${invoice.payment_intent_id}/confirm`,
					{},
				);
			} else {
				await created(`/invoices/${invoice.id}/pay`, {
					payment_method_id: invoice.payment_method_id,
				});
			}
			return app.waitFor(
				() => invoicesFor(subscriptionId),
				(rows) => rows[count - 1]!.status === "PAID",
			);
		};

		const roundingLines = (invoice: Invoice) =>
			invoice.lines.filter((line) => line.description === "Rounding");

		const pending = async (subscriptionId: string) =>
			(
				await app.database.pool.query<{ net: number; tax: number }>(
					"select pending_proration_adjustment::int as net, pending_proration_tax::int as tax from subscriptions where id = $1",
					[stripPrefix(subscriptionId)],
				)
			).rows[0]!;

		const balanceOf = async (customerId: string) =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		it.each([
			"unbilled seats",
			"void before downgrade",
			"void after downgrade",
			"open invoice",
		])(
			"creates no spendable credit on cancellation with %s",
			async (scenario) => {
				const pro = await price(PRO);
				const unbilled = scenario === "unbilled seats";
				phoneSeq += 1;
				const clock = await app.clock(
					`proration ${phoneSeq}`,
					new Date("2030-04-01T00:00:00Z"),
				);
				const customer = await app.customer(
					clock.id,
					`254709${100_000 + phoneSeq}`,
				);
				const { id } = await created<Subscription>("/subscriptions", {
					customer_id: customer.id,
					items: [{ price_id: pro.id, quantity: unbilled ? 1 : 10 }],
					collection_method: "SEND_INVOICE",
					days_until_due: 7,
				});
				await advance(clock.id, "2030-04-04T00:00:00Z");
				const [source] = await invoicesFor(id);
				expect(source!.status).toBe("OPEN");
				const voidSource = () => created(`/invoices/${source!.id}/void`, {});
				if (scenario === "void before downgrade") await voidSource();
				for (let i = 0; i < (unbilled ? 5 : 1); i += 1) {
					if (unbilled) {
						expect(
							(await upgradeTo(id, pro.id, ProrationBehavior.NONE, 10)).status,
						).toBe(200);
					}
					expect(
						(
							await upgradeTo(
								id,
								pro.id,
								ProrationBehavior.CREATE_PRORATIONS,
								1,
							)
						).status,
					).toBe(200);
				}
				if (scenario === "void after downgrade") await voidSource();
				await created(`/subscriptions/${id}/cancel`, {
					cancel_at_period_end: false,
					prorate: false,
				});
				expect(await pending(id)).toEqual({ net: 0, tax: 0 });
				expect(await balanceOf(customer.id)).toBe(0);
				const [original] = await invoicesFor(id);
				expect(original!.amount_paid).toBe(0);
				if (scenario.startsWith("void")) {
					expect(original!.status).toBe("VOID");
				} else {
					expect(original!.status).toBe("OPEN");
					expect(original!.amount_due).toBe(unbilled ? PRO : 285_000);
				}
			},
		);

		it("bills KES 333.33 on a Basic to Pro upgrade on 11 Apr, prompts after confirmation for KES 333, adds a rounding line of KES -0.33 and renews at KES 1,500", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, customer, phone, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				1,
				basic.id,
			);
			await advance(clock.id, "2030-04-11T00:00:00Z");
			const before = prompts.length;

			const upgraded = await upgradeTo(subscription.id, pro.id);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);

			expect(prompts.slice(before)).toEqual([]);
			const proration = (await payOpenInvoice(subscription.id))[1]!;
			expect(proration.lines).toContainEqual(
				expect.objectContaining({ amount: 33_333 }),
			);
			expect(roundingLines(proration)).toEqual([
				expect.objectContaining({ amount: -33 }),
			]);
			expect(proration).toMatchObject({
				total: 33_300,
				amount_due: 0,
				amount_paid: 33_300,
				period: {
					start: unix("2030-04-11T00:00:00Z"),
					end: unix("2030-05-01T00:00:00Z"),
				},
			});
			expect(prompts.slice(before)).toEqual([{ phone, amount: 333 }]);
			expect(
				(await intentsFor(customer.id))
					.map((intent) => intent.amount)
					.toSorted((a, b) => a - b),
			).toEqual([33_300, BASIC]);

			await advance(clock.id, "2030-05-01T01:00:00Z");
			expect(prompts.slice(before)).toEqual([{ phone, amount: 333 }]);
			const invoices = await payOpenInvoice(subscription.id, 3);
			expect(invoices[2]).toMatchObject({
				total: PRO,
				amount_paid: PRO,
				period: {
					start: unix("2030-05-01T00:00:00Z"),
					end: unix("2030-06-01T00:00:00Z"),
				},
			});
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				items: [{ price: { id: pro.id } }],
			});
		}, 240_000);

		it("bills KES 375 with 21 of 28 days left", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, phone, subscription } = await seed(
				"2030-02-01T00:00:00Z",
				1,
				basic.id,
			);
			expect((await getSubscription(subscription.id)).current_period_end).toBe(
				unix("2030-03-01T00:00:00Z"),
			);
			await advance(clock.id, "2030-02-08T00:00:00Z");
			const before = prompts.length;

			const upgraded = await upgradeTo(subscription.id, pro.id);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);

			expect(prompts.slice(before)).toEqual([]);
			const proration = (await payOpenInvoice(subscription.id))[1]!;
			expect(proration).toMatchObject({ total: 37_500, amount_paid: 37_500 });
			expect(roundingLines(proration)).toEqual([]);
			expect(prompts.slice(before)).toEqual([{ phone, amount: 375 }]);
		}, 240_000);

		it("bills KES 338.71, prompts after confirmation for KES 339 and adds a rounding line of KES 0.29 with 21 of 31 days left", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, phone, subscription } = await seed(
				"2030-05-01T00:00:00Z",
				1,
				basic.id,
			);
			expect((await getSubscription(subscription.id)).current_period_end).toBe(
				unix("2030-06-01T00:00:00Z"),
			);
			await advance(clock.id, "2030-05-11T00:00:00Z");
			const before = prompts.length;

			const upgraded = await upgradeTo(subscription.id, pro.id);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);

			expect(prompts.slice(before)).toEqual([]);
			const proration = (await payOpenInvoice(subscription.id))[1]!;
			expect(proration.lines).toContainEqual(
				expect.objectContaining({ amount: 33_871 }),
			);
			expect(roundingLines(proration)).toEqual([
				expect.objectContaining({ amount: 29 }),
			]);
			expect(proration).toMatchObject({ total: 33_900, amount_paid: 33_900 });
			expect(prompts.slice(before)).toEqual([{ phone, amount: 339 }]);
		}, 240_000);

		it("creates a pending proration of KES 333.33 with no proration behavior, then bills KES 1,500 plus KES 333.33, prompts after confirmation for KES 1,833 and adds a rounding line of KES -0.33 on 1 May", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, phone, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				1,
				basic.id,
			);
			await advance(clock.id, "2030-04-11T00:00:00Z");

			const upgraded = await upgradeTo(subscription.id, pro.id, null);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);
			expect(await pending(subscription.id)).toMatchObject({ net: 33_333 });
			expect(await invoicesFor(subscription.id)).toHaveLength(1);

			const before = prompts.length;
			await advance(clock.id, "2030-05-01T01:00:00Z");
			const invoices = await payOpenInvoice(subscription.id);
			const renewal = invoices[1]!;
			expect(renewal.lines).toContainEqual(
				expect.objectContaining({ amount: PRO }),
			);
			expect(renewal.lines).toContainEqual(
				expect.objectContaining({ amount: 33_333 }),
			);
			expect(roundingLines(renewal)).toEqual([
				expect.objectContaining({ amount: -33 }),
			]);
			expect(renewal).toMatchObject({ total: 183_300, amount_paid: 183_300 });
			expect(prompts.slice(before)).toEqual([{ phone, amount: 1_833 }]);
		}, 240_000);

		it("accepts a Basic to Pro upgrade on 11 Apr on a PAST_DUE subscription, bills KES 333.33 of proration and leaves the overdue invoice OPEN without scheduling a prompt", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, subscription } = await seed(
				"2030-03-01T00:00:00Z",
				1,
				basic.id,
			);
			await advance(clock.id, "2030-04-11T00:00:00Z");
			expect((await getSubscription(subscription.id)).status).toBe("PAST_DUE");
			const overdue = (await invoicesFor(subscription.id)).filter(
				(invoice) => invoice.status === "OPEN",
			);
			expect(overdue).toHaveLength(1);
			const retryState = (invoice: Invoice) => ({
				status: invoice.status,
				attempts: invoice.attempt_count,
				next: invoice.next_payment_attempt,
			});
			const before = prompts.length;

			const upgraded = await upgradeTo(subscription.id, pro.id);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);

			const invoices = await invoicesFor(subscription.id);
			const proration = invoices.find((row) => row.total === 33_300)!;
			expect(proration.status).toBe("OPEN");
			expect(proration.amount_paid).toBe(0);
			expect(proration.lines).toContainEqual(
				expect.objectContaining({ amount: 33_333 }),
			);
			expect(prompts.slice(before)).toEqual([]);
			const still = invoices.find((row) => row.id === overdue[0]!.id)!;
			expect(retryState(still)).toEqual(retryState(overdue[0]!));
			expect(still.next_payment_attempt).toBeNull();
		}, 240_000);

		it("credits KES 6,750 for 10 seats to 1 with deferred proration, then renews at 0, 0, 0, 0 and KES 750 with no negative invoice", async () => {
			const pro = await price(PRO);
			const { clock, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				10,
				pro.id,
			);
			await advance(clock.id, "2030-04-16T00:00:00Z");

			const reduced = await upgradeTo(
				subscription.id,
				pro.id,
				ProrationBehavior.CREATE_PRORATIONS,
				1,
			);
			expect(reduced.status, JSON.stringify(reduced.json)).toBe(200);
			expect(await pending(subscription.id)).toMatchObject({
				net: -675_000,
			});

			for (const renewal of [
				"2030-05-01T01:00:00Z",
				"2030-06-01T01:00:00Z",
				"2030-07-01T01:00:00Z",
				"2030-08-01T01:00:00Z",
				"2030-09-01T01:00:00Z",
			]) {
				await advance(clock.id, renewal);
			}
			const invoices = await payOpenInvoice(subscription.id, 6);
			expect(invoices.every((row) => row.status === "PAID")).toBe(true);
			expect(invoices.slice(1).map((row) => row.total)).toEqual([
				0, 0, 0, 0, 75_000,
			]);
			expect(invoices.every((row) => row.total >= 0)).toBe(true);
			expect(await pending(subscription.id)).toMatchObject({
				net: 0,
			});
		}, 480_000);

		it("keeps the original paid downgrade credit when unbilled seats are added and removed", async () => {
			const pro = await price(PRO);
			const { clock, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				10,
				pro.id,
			);
			await advance(clock.id, "2030-04-04T00:00:00Z");
			const reduce = () =>
				upgradeTo(
					subscription.id,
					pro.id,
					ProrationBehavior.CREATE_PRORATIONS,
					1,
				);
			expect((await reduce()).status).toBe(200);
			expect(await pending(subscription.id)).toEqual({
				net: -1_215_000,
				tax: 0,
			});
			expect(
				(await upgradeTo(subscription.id, pro.id, ProrationBehavior.NONE, 10))
					.status,
			).toBe(200);
			expect((await reduce()).status).toBe(200);
			expect(await pending(subscription.id)).toEqual({
				net: -1_215_000,
				tax: 0,
			});
		});

		const withCreditLeftOnTwoMay = async () => {
			const pro = await price(PRO);
			const { clock, customer, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				10,
				pro.id,
			);
			await advance(clock.id, "2030-04-16T00:00:00Z");
			await upgradeTo(
				subscription.id,
				pro.id,
				ProrationBehavior.CREATE_PRORATIONS,
				1,
			);
			await advance(clock.id, "2030-05-01T01:00:00Z");
			await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 2 && rows[1]!.status === "PAID",
			);
			expect(await pending(subscription.id)).toMatchObject({ net: -525_000 });
			await advance(clock.id, "2030-05-02T00:00:00Z");
			return { customer, subscription };
		};

		it("moves the unused KES 5,250 plus the unused 30 of 31 days of the credit-paid May period to the customer balance when the subscription is canceled at once on 2 May", async () => {
			const { customer, subscription } = await withCreditLeftOnTwoMay();

			const canceled = await app.request(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect((await getSubscription(subscription.id)).status).toBe("CANCELED");
			const periodDays = 31n;
			const unusedDays = 30n;
			const unusedPeriod = Number(
				(2n * BigInt(PRO) * unusedDays + periodDays) / (2n * periodDays),
			);
			expect(unusedPeriod).toBe(145_161);
			expect(await balanceOf(customer.id)).toBe(525_000 + unusedPeriod);
			expect(await pending(subscription.id)).toMatchObject({ net: 0 });
		}, 480_000);

		it("moves exactly KES 5,250 of the unused credit to the customer balance when the subscription is canceled at once on 2 May without proration", async () => {
			const { customer, subscription } = await withCreditLeftOnTwoMay();

			const canceled = await app.request(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect((await getSubscription(subscription.id)).status).toBe("CANCELED");
			expect(await balanceOf(customer.id)).toBe(525_000);
			expect(await pending(subscription.id)).toMatchObject({ net: 0 });
		}, 480_000);

		it("refuses a refund cancel on 2 May when credit paid the whole May period, and keeps the subscription", async () => {
			const { customer, subscription } = await withCreditLeftOnTwoMay();

			const refused = await app.request<ApiFailure>(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false, prorate: true, refund: true },
			);
			expect(refused.status, JSON.stringify(refused.json)).toBe(409);
			expect(refused.json.error.code).toBe("PRORATION_REFUND_NOT_AVAILABLE");
			expect((await getSubscription(subscription.id)).status).toBe("ACTIVE");
			expect(await balanceOf(customer.id)).toBe(0);
			expect(await pending(subscription.id)).toMatchObject({ net: -525_000 });
		}, 480_000);

		it("refunds the cash part of a part-credit May period on a refund cancel on 2 May and moves the rest of the unused share to the balance", async () => {
			const pro = await price(PRO);
			const { clock, customer, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				2,
				pro.id,
			);
			await advance(clock.id, "2030-04-16T00:00:00Z");
			await upgradeTo(
				subscription.id,
				pro.id,
				ProrationBehavior.CREATE_PRORATIONS,
				1,
			);
			expect(await pending(subscription.id)).toMatchObject({ net: -75_000 });
			await advance(clock.id, "2030-05-01T01:00:00Z");
			const [, renewal] = await payOpenInvoice(subscription.id);
			expect(renewal).toMatchObject({ total: 75_000, amount_paid: 75_000 });
			await advance(clock.id, "2030-05-02T00:00:00Z");

			const canceled = await app.request<{
				proration_refund: { amount: number } | null;
			}>("POST", `/subscriptions/${subscription.id}/cancel`, {
				cancel_at_period_end: false,
				prorate: true,
				refund: true,
			});
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			const unusedPeriod = Number((2n * BigInt(PRO) * 30n + 31n) / (2n * 31n));
			expect(canceled.json.proration_refund?.amount).toBe(75_000);
			expect(await balanceOf(customer.id)).toBe(unusedPeriod - 75_000);
		}, 480_000);

		it("bills nothing for the rest of April on a Basic to Pro change on 11 Apr with proration NONE and renews at KES 1,500", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const { clock, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				1,
				basic.id,
			);
			await advance(clock.id, "2030-04-11T00:00:00Z");

			const changed = await upgradeTo(
				subscription.id,
				pro.id,
				ProrationBehavior.NONE,
			);
			expect(changed.status, JSON.stringify(changed.json)).toBe(200);
			expect(await pending(subscription.id)).toMatchObject({ net: 0 });
			expect(await invoicesFor(subscription.id)).toHaveLength(1);

			await advance(clock.id, "2030-05-01T01:00:00Z");
			const invoices = await payOpenInvoice(subscription.id);
			expect(invoices[1]).toMatchObject({ total: PRO, amount_paid: PRO });
		}, 240_000);

		it("keeps a seat increase whose proration is above KES 250,000 and refuses its M-PESA charge with invalid_amount, sending no prompt", async () => {
			const pro = await price(PRO);
			const { clock, customer, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				1,
				pro.id,
			);
			await advance(clock.id, "2030-04-11T00:00:00Z");
			const before = prompts.length;

			const increased = await upgradeTo(
				subscription.id,
				pro.id,
				ProrationBehavior.ALWAYS_INVOICE,
				400,
			);

			expect(increased.status, JSON.stringify(increased.json)).toBe(200);
			expect(
				(await getSubscription(subscription.id)).items.map(
					(item) => item.quantity,
				),
			).toEqual([400]);
			expect(await invoicesFor(subscription.id)).toHaveLength(2);
			expect(
				(await intentsFor(customer.id))
					.filter((intent) => intent.amount > 25_000_000)
					.map((intent) => ({
						status: intent.status,
						attempt: intent.latest_attempt?.status,
						code: intent.latest_attempt?.last_error?.code,
					})),
			).toEqual([
				{
					status: "REQUIRES_CONFIRMATION",
					attempt: "FAILED",
					code: "invalid_amount",
				},
			]);
			expect(prompts.slice(before)).toEqual([]);
		}, 240_000);

		it("creates a subscription whose first invoice is above KES 250,000 and refuses only its M-PESA confirm with PAYMENT_AMOUNT_EXCEEDS_LIMIT, sending no prompt", async () => {
			const fleet = await price(30_000_000);
			phoneSeq += 1;
			const phone = `254709${String(100_000 + phoneSeq).slice(-6)}`;
			const clock = await app.clock(
				`over-limit ${phoneSeq}`,
				new Date("2030-04-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			const before = prompts.length;

			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: fleet.id, quantity: 1 }],
				payment_method_id: method.id,
			});
			const intents = await intentsFor(customer.id);
			const confirm = await app.request<ApiFailure>(
				"POST",
				`/payment_intents/${intents[0]?.id}/confirm`,
				{},
			);

			expect({
				subscription: subscription.status,
				intents: intents.map(({ amount, status }) => ({ amount, status })),
				confirm: { status: confirm.status, code: confirm.json.error?.code },
				prompts: prompts.slice(before),
			}).toEqual({
				subscription: "INCOMPLETE",
				intents: [{ amount: 30_000_000, status: "REQUIRES_CONFIRMATION" }],
				confirm: { status: 400, code: "PAYMENT_AMOUNT_EXCEEDS_LIMIT" },
				prompts: [],
			});
		}, 240_000);

		it("switches Pro monthly to Pro yearly on 16 Apr with a period to 16 Apr 2031, one KES 15,000 invoice and a KES 750 credit", async () => {
			const monthly = await price(PRO);
			const yearly = await price(PRO_YEARLY, BillingInterval.YEAR);
			const { clock, subscription } = await seed(
				"2030-04-01T00:00:00Z",
				1,
				monthly.id,
			);
			await advance(clock.id, "2030-04-16T00:00:00Z");

			const switched = await upgradeTo(
				subscription.id,
				yearly.id,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(switched.status, JSON.stringify(switched.json)).toBe(200);

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-04-16T00:00:00Z"),
				current_period_end: unix("2031-04-16T00:00:00Z"),
				items: [{ price: { id: yearly.id } }],
			});
			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 2,
			);
			const yearlyInvoice = invoices[1]!;
			expect(yearlyInvoice.period).toEqual({
				start: unix("2030-04-16T00:00:00Z"),
				end: unix("2031-04-16T00:00:00Z"),
			});
			expect(yearlyInvoice.lines).toContainEqual(
				expect.objectContaining({ amount: PRO_YEARLY }),
			);
			expect(yearlyInvoice.lines).toContainEqual(
				expect.objectContaining({
					description: "Proration credit",
					amount: -75_000,
				}),
			);
			expect(yearlyInvoice.total).toBe(PRO_YEARLY - 75_000);
			expect(await pending(subscription.id)).toEqual({ net: 0, tax: 0 });
			const settled = await payOpenInvoice(subscription.id);
			expect(settled[1]!.amount_paid).toBe(PRO_YEARLY - 75_000);
		}, 240_000);

		describe("refuses the interval switch with 409 and changes nothing", () => {
			const snapshot = async (subscriptionId: string) => {
				const row = await getSubscription(subscriptionId);
				return {
					status: row.status,
					start: row.current_period_start,
					end: row.current_period_end,
					anchor: row.billing_cycle_anchor,
					cancelAtPeriodEnd: row.cancel_at_period_end,
					prices: row.items.map((item) => item.price.id),
					invoices: (await invoicesFor(subscriptionId)).map(
						(invoice) => `${invoice.id}:${invoice.status}`,
					),
					pending: await pending(subscriptionId),
				};
			};

			const refusedSwitch = async (
				subscriptionId: string,
				yearlyId: string,
				code: string,
			) => {
				const before = await snapshot(subscriptionId);
				const switched = await upgradeTo(
					subscriptionId,
					yearlyId,
					ProrationBehavior.CREATE_PRORATIONS,
				);
				expect(switched.status, JSON.stringify(switched.json)).toBe(409);
				expect(switched.json.error.code).toBe(code);
				expect(await snapshot(subscriptionId)).toEqual(before);
			};

			it("when the period's invoice is unpaid", async () => {
				const basic = await price(BASIC);
				const pro = await price(PRO);
				const yearly = await price(PRO_YEARLY, BillingInterval.YEAR);
				const { clock, subscription } = await seed(
					"2030-04-01T00:00:00Z",
					1,
					basic.id,
				);
				await advance(clock.id, "2030-04-11T00:00:00Z");
				await created(`/test_clocks/${clock.id}/outcomes`, {
					outcomes: [
						{ kind: "payment", network: "mpesa", outcome: "no_response" },
					],
				});
				const upgraded = await upgradeTo(subscription.id, pro.id);
				expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);
				const rows = await app.waitFor(
					() => invoicesFor(subscription.id),
					(list) => list.length === 2 && list[1]!.status === "OPEN",
				);
				expect(rows[1]!.amount_paid).toBe(0);
				expect((await getSubscription(subscription.id)).status).toBe("ACTIVE");

				await refusedSwitch(
					subscription.id,
					yearly.id,
					"SUBSCRIPTION_PERIOD_NOT_PAID",
				);
			}, 240_000);

			it("when the period end has passed", async () => {
				const pro = await price(PRO);
				const yearly = await price(PRO_YEARLY, BillingInterval.YEAR);
				const { clock, subscription } = await seed(
					"2030-04-01T00:00:00Z",
					1,
					pro.id,
				);
				await advance(clock.id, "2030-04-11T00:00:00Z");
				await app.database.pool.query(
					"update subscriptions set current_period_end = $2 where id = $1",
					[stripPrefix(subscription.id), new Date("2030-04-10T23:00:00Z")],
				);

				await refusedSwitch(
					subscription.id,
					yearly.id,
					"SUBSCRIPTION_PERIOD_PENDING_RENEWAL",
				);
			}, 240_000);

			it("when a cancellation is scheduled", async () => {
				const pro = await price(PRO);
				const yearly = await price(PRO_YEARLY, BillingInterval.YEAR);
				const { clock, subscription } = await seed(
					"2030-04-01T00:00:00Z",
					1,
					pro.id,
				);
				await advance(clock.id, "2030-04-11T00:00:00Z");
				const scheduled = await app.request(
					"PUT",
					`/subscriptions/${subscription.id}`,
					{ cancel_at_period_end: true },
				);
				expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);

				await refusedSwitch(
					subscription.id,
					yearly.id,
					"SUBSCRIPTION_CANCELLATION_SCHEDULED",
				);
			}, 240_000);
		});
	},
);
