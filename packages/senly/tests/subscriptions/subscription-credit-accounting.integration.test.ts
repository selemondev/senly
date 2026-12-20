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
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const SEAT_PRICE = 150_000;
const UNRELATED_AMOUNT = 1_100_000;

type Subscription = {
	id: string;
	status: string;
	items: { id: string; quantity: number; price: { id: string } }[];
};

type Invoice = {
	id: string;
	status: string;
	subtotal: number;
	tax: number;
	discount: number;
	total: number;
	amount_due: number;
	amount_paid: number;
	amount_credited: number;
	period: { start: number; end: number };
};

describe.skipIf(unavailable !== null)(
	"subscription credit accounting (real PostgreSQL + Redis + test clock)",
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

		const createSeatPrice = async (amount = SEAT_PRICE, tax?: number) => {
			seq += 1;
			const product = await post<{ id: string }>("/products", {
				name: `Seat Plan ${seq}`,
				type: Product.SERVICE,
				...(tax !== undefined && { tax }),
			});
			return post<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const createCustomer = async (start: string) => {
			seq += 1;
			const phone = `254712${String(100_000 + seq).slice(-6)}`;
			const clock = await app.clock(`credits-${seq}`, new Date(start));
			const customer = await app.customer(clock.id, phone);
			return { clock, customer, phone };
		};

		const createUnrelatedOpenInvoice = async (
			customerId: string,
			amount = UNRELATED_AMOUNT,
		) => {
			const draft = await post<Invoice>("/invoices", {
				customer_id: customerId,
				currency: Currency.KES,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
				auto_advance: false,
			});
			await post("/invoice_line_items", {
				invoice_id: draft.id,
				currency: Currency.KES,
				description: "Unrelated consulting",
				unit_amount: amount,
				quantity: 1,
			});
			return post<Invoice>(`/invoices/${draft.id}/finalize`, {});
		};

		const invoicesForSubscription = async (subscriptionId: string) => {
			const { json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			return json.data.toSorted(
				(a, b) => a.period.start - b.period.start || (a.id < b.id ? -1 : 1),
			);
		};

		const getInvoice = async (invoiceId: string) =>
			(await app.request<Invoice>("GET", `/invoices/${invoiceId}`)).json;

		const balanceOf = async (customerId: string) =>
			Number(
				(
					await app.database.pool.query<{ balance: string }>(
						"select balance from customer_balances where customer_id = $1 and currency = 'KES'",
						[stripPrefix(customerId)],
					)
				).rows[0]?.balance ?? 0,
			);

		const prorationBalanceCredits = async (customerId: string) =>
			(
				await app.database.pool.query<{ amount: number }>(
					"select amount::int from customer_balance_transactions where customer_id = $1 and type = 'PRORATION_CREDIT' order by created_at",
					[stripPrefix(customerId)],
				)
			).rows.map((r) => r.amount);

		const pendingOf = async (subscriptionId: string) =>
			(
				await app.database.pool.query<{ net: number; tax: number }>(
					"select pending_proration_adjustment::int as net, pending_proration_tax::int as tax from subscriptions where id = $1",
					[stripPrefix(subscriptionId)],
				)
			).rows[0]!;

		const updateSeats = (
			subscriptionId: string,
			priceId: string,
			quantity: number,
			prorationBehavior: ProrationBehavior,
		) =>
			app.request<Subscription>("PUT", `/subscriptions/${subscriptionId}`, {
				items: [{ price_id: priceId, quantity }],
				proration_behavior: prorationBehavior,
			});

		const payInvoice = async (
			invoiceId: string,
			customerId: string,
			phone: string,
			amount: number,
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
				(inv) => inv.amount_paid >= amount,
			);
		};

		it("creates zero credit when repeating 1->10 (NONE) and 10->1 (CREATE_PRORATIONS) five times and canceling with prorate:false", async () => {
			const seat = await createSeatPrice();
			const { clock, customer } = await createCustomer("2030-04-01T00:00:00Z");

			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});

			const [initialDraft] = await invoicesForSubscription(sub.id);
			const initialOpen =
				initialDraft!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${initialDraft!.id}/finalize`, {})
					: initialDraft!;
			expect(initialOpen).toMatchObject({
				status: "OPEN",
				total: SEAT_PRICE,
				amount_due: SEAT_PRICE,
				amount_paid: 0,
			});

			const unrelated = await createUnrelatedOpenInvoice(
				customer.id,
				UNRELATED_AMOUNT,
			);
			expect(unrelated).toMatchObject({
				status: "OPEN",
				total: UNRELATED_AMOUNT,
				amount_due: UNRELATED_AMOUNT,
			});

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));

			for (let round = 0; round < 5; round++) {
				const up = await updateSeats(
					sub.id,
					seat.id,
					10,
					ProrationBehavior.NONE,
				);
				expect(up.status, JSON.stringify(up.json)).toBe(200);
				const down = await updateSeats(
					sub.id,
					seat.id,
					1,
					ProrationBehavior.CREATE_PRORATIONS,
				);
				expect(down.status, JSON.stringify(down.json)).toBe(200);
			}

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await balanceOf(customer.id)).toBe(0);
			expect(await prorationBalanceCredits(customer.id)).toEqual([]);
			expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });
			expect(await getInvoice(initialOpen.id)).toMatchObject({
				status: "OPEN",
				total: SEAT_PRICE,
				amount_due: SEAT_PRICE,
				amount_paid: 0,
			});
			expect(await getInvoice(unrelated.id)).toMatchObject({
				status: "OPEN",
				total: UNRELATED_AMOUNT,
				amount_due: UNRELATED_AMOUNT,
				amount_paid: 0,
			});
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("creates zero spendable credit when an unpaid 10-seat renewal is voided BEFORE downgrading to 1 seat", async () => {
			const seat = await createSeatPrice();
			const { clock, customer, phone } = await createCustomer(
				"2030-03-01T00:00:00Z",
			);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [marchInv] = await invoicesForSubscription(sub.id);
			const marchOpen =
				marchInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${marchInv!.id}/finalize`, {})
					: marchInv!;
			await payInvoice(marchOpen.id, customer.id, phone, 10 * SEAT_PRICE);

			await app.advance(clock.id, new Date("2030-04-01T02:00:00Z"));
			const aprilList = await app.waitFor(
				() => invoicesForSubscription(sub.id),
				(list) => list.length === 2,
			);
			const aprilRenewal =
				aprilList[1]!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilList[1]!.id}/finalize`, {})
					: aprilList[1]!;
			expect(aprilRenewal).toMatchObject({
				status: "OPEN",
				total: 1_500_000,
				amount_paid: 0,
			});

			const unrelated = await createUnrelatedOpenInvoice(customer.id);

			const voided = await post<Invoice>(
				`/invoices/${aprilRenewal.id}/void`,
				{},
			);
			expect(voided.status).toBe("VOID");

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			const down = await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(down.status, JSON.stringify(down.json)).toBe(200);
			expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await balanceOf(customer.id)).toBe(0);
			expect(await prorationBalanceCredits(customer.id)).toEqual([]);
			expect(await getInvoice(unrelated.id)).toMatchObject({
				status: "OPEN",
				amount_due: UNRELATED_AMOUNT,
				amount_paid: 0,
			});
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("creates zero spendable credit when an unpaid 10-seat renewal is voided AFTER downgrading to 1 seat", async () => {
			const seat = await createSeatPrice();
			const { clock, customer, phone } = await createCustomer(
				"2030-03-01T00:00:00Z",
			);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [marchInv] = await invoicesForSubscription(sub.id);
			const marchOpen =
				marchInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${marchInv!.id}/finalize`, {})
					: marchInv!;
			await payInvoice(marchOpen.id, customer.id, phone, 10 * SEAT_PRICE);

			await app.advance(clock.id, new Date("2030-04-01T02:00:00Z"));
			const aprilList = await app.waitFor(
				() => invoicesForSubscription(sub.id),
				(list) => list.length === 2,
			);
			const aprilRenewal =
				aprilList[1]!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilList[1]!.id}/finalize`, {})
					: aprilList[1]!;
			expect(aprilRenewal).toMatchObject({
				status: "OPEN",
				total: 1_500_000,
				amount_paid: 0,
			});

			const unrelated = await createUnrelatedOpenInvoice(customer.id);

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			const down = await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(down.status, JSON.stringify(down.json)).toBe(200);

			const voided = await post<Invoice>(
				`/invoices/${aprilRenewal.id}/void`,
				{},
			);
			expect(voided.status).toBe("VOID");

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await balanceOf(customer.id)).toBe(0);
			expect(await prorationBalanceCredits(customer.id)).toEqual([]);
			expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });
			expect(await getInvoice(unrelated.id)).toMatchObject({
				status: "OPEN",
				amount_due: UNRELATED_AMOUNT,
				amount_paid: 0,
			});
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("reduces only the original unpaid renewal on cancel and never funds unrelated purchases", async () => {
			const seat = await createSeatPrice();
			const { clock, customer } = await createCustomer("2030-04-01T00:00:00Z");
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [aprilInv] = await invoicesForSubscription(sub.id);
			const aprilOpen =
				aprilInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
					: aprilInv!;
			const unrelated = await createUnrelatedOpenInvoice(customer.id);

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await balanceOf(customer.id)).toBe(0);
			expect(await prorationBalanceCredits(customer.id)).toEqual([]);
			expect(await getInvoice(aprilOpen.id)).toMatchObject({
				status: "OPEN",
				total: 1_500_000,
				amount_credited: 1_215_000,
				amount_due: 285_000,
				amount_paid: 0,
			});
			expect(await getInvoice(unrelated.id)).toMatchObject({
				status: "OPEN",
				amount_due: UNRELATED_AMOUNT,
				amount_paid: 0,
			});
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("preserves partial payment overpayment while applying the unpaid share against the original invoice", async () => {
			const seat = await createSeatPrice();
			const { clock, customer, phone } = await createCustomer(
				"2030-04-01T00:00:00Z",
			);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [aprilInv] = await invoicesForSubscription(sub.id);
			await app.request("PUT", `/invoices/${aprilInv!.id}`, {
				partial_payments: "allowed",
			});
			const aprilOpen =
				aprilInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
					: aprilInv!;
			await payInvoice(aprilOpen.id, customer.id, phone, 500_000);
			expect(await getInvoice(aprilOpen.id)).toMatchObject({
				status: "OPEN",
				amount_paid: 500_000,
				amount_due: 1_000_000,
			});

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);

			const canceled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${sub.id}/cancel`,
				{ cancel_at_period_end: false, prorate: false },
			);
			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);

			expect(await getInvoice(aprilOpen.id)).toMatchObject({
				status: "PAID",
				amount_paid: 500_000,
				amount_credited: 1_000_000,
				amount_due: 0,
			});
			expect(await balanceOf(customer.id)).toBe(215_000);
			expect(await prorationBalanceCredits(customer.id)).toEqual([215_000]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("preserves legitimate paid credits with tax, discounts, and carryovers and serializes four concurrent cancellations", async () => {
			const seat = await createSeatPrice(SEAT_PRICE, 16);
			const discount = await post<{ id: string }>("/discounts", {
				code: "CREDIT20",
				type: "PERCENTAGE",
				percent_off: 20,
				minimum_amount: 0,
				maximum_discount_amount: 0,
				applies_to_all_products: true,
				applies_to_all_prices: true,
				duration: "FOREVER",
			});
			const { clock, customer, phone } = await createCustomer(
				"2030-04-01T00:00:00Z",
			);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				discount_id: discount.id,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [aprilInv] = await invoicesForSubscription(sub.id);
			const aprilOpen =
				aprilInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
					: aprilInv!;
			expect(aprilOpen).toMatchObject({
				subtotal: 1_500_000,
				discount: 300_000,
				tax: 192_000,
				total: 1_392_000,
			});
			await payInvoice(aprilOpen.id, customer.id, phone, aprilOpen.total);

			await app.advance(clock.id, new Date("2030-04-16T00:00:00Z"));
			await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(await pendingOf(sub.id)).toEqual({
				net: -540_000,
				tax: -86_400,
			});

			await app.advance(clock.id, new Date("2030-05-01T02:00:00Z"));
			const mayList = await app.waitFor(
				() => invoicesForSubscription(sub.id),
				(list) => list.length === 2,
			);
			const mayInv =
				mayList[1]!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${mayList[1]!.id}/finalize`, {})
					: mayList[1]!;
			expect(mayInv).toMatchObject({ status: "PAID", total: 0 });
			expect(await pendingOf(sub.id)).toEqual({
				net: -420_000,
				tax: -67_200,
			});

			await app.advance(clock.id, new Date("2030-05-04T00:00:00Z"));
			await updateSeats(sub.id, seat.id, 10, ProrationBehavior.NONE);
			await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(await pendingOf(sub.id)).toEqual({
				net: -420_000,
				tax: -67_200,
			});

			const results = await Promise.all(
				Array.from({ length: 4 }, () =>
					app.request("POST", `/subscriptions/${sub.id}/cancel`, {
						cancel_at_period_end: false,
						prorate: false,
					}),
				),
			);
			const statuses = results.map((r) => r.status).toSorted((a, b) => a - b);
			expect(statuses).toEqual([200, 409, 409, 409]);

			expect(await balanceOf(customer.id)).toBe(487_200);
			expect(await prorationBalanceCredits(customer.id)).toEqual([487_200]);
			expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("reconciles pending credit when an unpaid renewal is marked uncollectible before or after downgrade", async () => {
			const seat = await createSeatPrice();
			const { clock, customer } = await createCustomer("2030-04-01T00:00:00Z");
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [aprilInv] = await invoicesForSubscription(sub.id);
			const aprilOpen =
				aprilInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
					: aprilInv!;

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			await updateSeats(
				sub.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			const uncollectible = await post<Invoice>(
				`/invoices/${aprilOpen.id}/mark_uncollectible`,
				{},
			);
			expect(uncollectible.status).toBe("UNCOLLECTIBLE");
			expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });

			const sub2 = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [inv2] = await invoicesForSubscription(sub2.id);
			const open2 =
				inv2!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${inv2!.id}/finalize`, {})
					: inv2!;
			await post<Invoice>(`/invoices/${open2.id}/mark_uncollectible`, {});
			await updateSeats(
				sub2.id,
				seat.id,
				1,
				ProrationBehavior.CREATE_PRORATIONS,
			);
			expect(await pendingOf(sub2.id)).toEqual({ net: 0, tax: 0 });
			expect(await balanceOf(customer.id)).toBe(0);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it("serializes four concurrent immediate cancellations with prorate:true cleanly", async () => {
			const seat = await createSeatPrice();
			const { clock, customer, phone } = await createCustomer(
				"2030-04-01T00:00:00Z",
			);
			const sub = await post<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: seat.id, quantity: 10 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 14,
			});
			const [aprilInv] = await invoicesForSubscription(sub.id);
			const aprilOpen =
				aprilInv!.status === "DRAFT"
					? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
					: aprilInv!;
			await payInvoice(aprilOpen.id, customer.id, phone, aprilOpen.total);

			await app.advance(clock.id, new Date("2030-04-04T00:00:00Z"));
			const results = await Promise.all(
				Array.from({ length: 4 }, () =>
					app.request("POST", `/subscriptions/${sub.id}/cancel`, {
						cancel_at_period_end: false,
						prorate: true,
					}),
				),
			);
			const statuses = results.map((r) => r.status).toSorted((a, b) => a - b);
			expect(statuses).toEqual([200, 409, 409, 409]);
			expect(await balanceOf(customer.id)).toBe(1_350_000);
			expect(await prorationBalanceCredits(customer.id)).toEqual([1_350_000]);
			expect(await app.ledgerViolations()).toEqual([]);
		}, 240_000);

		it.each([
			{ at: "2030-04-04T00:00:00Z", credited: 1_215_000, due: 285_000 },
			{ at: "2030-04-04T00:01:00Z", credited: 1_214_900, due: 285_100 },
		])(
			"applies the collectible part of the unpaid downgrade at $at to the original invoice and charges the next renewal",
			async ({ at, credited, due }) => {
				const seat = await createSeatPrice();
				const { clock, customer } = await createCustomer(
					"2030-04-01T00:00:00Z",
				);
				const sub = await post<Subscription>("/subscriptions", {
					customer_id: customer.id,
					items: [{ price_id: seat.id, quantity: 10 }],
					collection_method: CollectionMethod.SEND_INVOICE,
					days_until_due: 30,
				});
				const [aprilInv] = await invoicesForSubscription(sub.id);
				const aprilOpen =
					aprilInv!.status === "DRAFT"
						? await post<Invoice>(`/invoices/${aprilInv!.id}/finalize`, {})
						: aprilInv!;
				expect(aprilOpen).toMatchObject({
					status: "OPEN",
					total: 1_500_000,
					amount_due: 1_500_000,
				});

				await app.advance(clock.id, new Date(at));
				await updateSeats(
					sub.id,
					seat.id,
					1,
					ProrationBehavior.CREATE_PRORATIONS,
				);

				await app.advance(clock.id, new Date("2030-05-01T02:00:00Z"));
				const invoices = await app.waitFor(
					() => invoicesForSubscription(sub.id),
					(list) => list.length === 2,
				);
				const mayInv =
					invoices[1]!.status === "DRAFT"
						? await post<Invoice>(`/invoices/${invoices[1]!.id}/finalize`, {})
						: invoices[1]!;

				expect(await getInvoice(aprilOpen.id)).toMatchObject({
					status: "OPEN",
					amount_credited: credited,
					amount_due: due,
				});
				expect(mayInv).toMatchObject({
					status: "OPEN",
					total: SEAT_PRICE,
					amount_due: SEAT_PRICE,
				});
				expect(await pendingOf(sub.id)).toEqual({ net: 0, tax: 0 });
				expect(await balanceOf(customer.id)).toBe(0);
				expect(await app.ledgerViolations()).toEqual([]);
			},
			240_000,
		);
	},
);
