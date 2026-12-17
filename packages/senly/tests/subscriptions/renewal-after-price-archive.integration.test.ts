import {
	BillingInterval,
	Currency,
	Model,
	Price,
	Product,
	ProrationBehavior,
	UsageAggregation,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import * as simulatorFetch from "@/core/providers/daraja/simulator/fetch";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const realCreateSimulatorFetch = simulatorFetch.createSimulatorFetch;
const unix = (iso: string) => Date.parse(iso) / 1000;

const PRO = 150_000;
const BASIC = 100_000;

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
	items: { id: string; quantity: number; price: { id: string } }[];
	schedule?: { id: string; status: string };
};
type InvoiceLine = {
	price_id: string | null;
	description: string;
	amount: number;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_due: number;
	amount_paid: number;
	attempt_count: number;
	lines: InvoiceLine[];
	period: { start: number; end: number };
};
type PaymentIntent = { id: string; status: string; amount: number };
type Schedule = {
	id: string;
	status: string;
	last_error: { code: string; message: string } | null;
};
type ApiFailure = { error: { code: string; status: number } };
type Setup = {
	clock: { id: string };
	customer: { id: string };
	method: { id: string };
	phone: string;
};

describe.skipIf(unavailable !== null)(
	"what a renewal bills after a price is archived or a plan change is scheduled (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		const prompts: { phone: string; amount: number }[] = [];
		const spy = vi.spyOn(simulatorFetch, "createSimulatorFetch");
		let seq = 0;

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
			extra: JsonObject = {},
			productId?: string,
		) => {
			const product =
				productId === undefined
					? await created<{ id: string }>("/products", {
							name: `Plan ${crypto.randomUUID().slice(0, 8)}`,
							type: Product.SERVICE,
						})
					: { id: productId };
			return created<{ id: string; product_id: string }>("/prices", {
				product_id: product.id,
				unit_amount: amount,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
				...extra,
			});
		};

		const archive = async (priceId: string) => {
			const result = await app.request("DELETE", `/prices/${priceId}`);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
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

		const schedule = async (id: string) =>
			(await app.request<Schedule>("GET", `/subscription_schedules/${id}`))
				.json;

		const advance = (clockId: string, iso: string) =>
			app.advance(clockId, new Date(iso));

		const customerOnClock = async (
			start: string,
			externalId?: string,
		): Promise<Setup> => {
			seq += 1;
			const phone = `254709${String(200_000 + seq).slice(-6)}`;
			const clock = await app.clock(`renewal ${seq}`, new Date(start));
			const customer = externalId
				? await created<{ id: string }>("/customers", {
						email: `renewal-${seq}-${crypto.randomUUID().slice(0, 8)}@example.com`,
						first_name: "Wanjiku",
						phone_number: `+${phone}`,
						external_id: externalId,
						test_clock_id: clock.id,
					})
				: await app.customer(clock.id, phone);
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			return { clock, customer, method, phone };
		};

		const subscribe = async (
			setup: Setup,
			items: { price_id: string; quantity: number }[],
		) => {
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: setup.customer.id,
				items,
				payment_method_id: setup.method.id,
			});
			const intents = await intentsFor(setup.customer.id);
			if (intents.length > 0) {
				await created(`/payment_intents/${intents[0]!.id}/confirm`, {});
			}
			await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === "ACTIVE",
			);
			return subscription;
		};

		const renewalInvoices = async (subscriptionId: string, count: number) =>
			app.waitFor(
				() => invoicesFor(subscriptionId),
				(rows) =>
					rows.length === count && rows.every((row) => row.status === "PAID"),
			);

		const scheduleChange = async (
			subscriptionId: string,
			priceId: string,
			quantity = 1,
		) => {
			const result = await app.request<Subscription & ApiFailure>(
				"PUT",
				`/subscriptions/${subscriptionId}`,
				{
					items: [{ price_id: priceId, quantity }],
					apply_at: "period_end",
				},
			);
			expect(result.status, JSON.stringify(result.json)).toBe(200);
			return result.json.schedule!;
		};

		it("keeps renewing a Pro subscription archived on 10 Jan at KES 1,500", async () => {
			const pro = await price(PRO);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(pro.id);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({
				total: PRO,
				amount_paid: PRO,
				period: {
					start: unix("2030-02-01T00:00:00Z"),
					end: unix("2030-03-01T00:00:00Z"),
				},
			});
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				items: [{ price: { id: pro.id } }],
			});
		}, 240_000);

		it("refuses a new subscription on the archived Pro price with 400 PRICE_NOT_ACTIVE", async () => {
			const pro = await price(PRO);
			await archive(pro.id);
			const setup = await customerOnClock("2030-02-01T00:00:00Z");

			const refused = await app.request<ApiFailure>("POST", "/subscriptions", {
				customer_id: setup.customer.id,
				items: [{ price_id: pro.id, quantity: 1 }],
				payment_method_id: setup.method.id,
			});

			expect(refused.status, JSON.stringify(refused.json)).toBe(400);
			expect(refused.json.error.code).toBe("PRICE_NOT_ACTIVE");
		}, 240_000);

		it("accepts a seat change from 3 to 5 on the archived Pro price and renews at KES 7,500", async () => {
			const pro = await price(PRO);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 3 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(pro.id);

			const changed = await app.request<Subscription & ApiFailure>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{ items: [{ price_id: pro.id, quantity: 5 }] },
			);
			expect(changed.status, JSON.stringify(changed.json)).toBe(200);
			expect(
				(await getSubscription(subscription.id)).items.map(
					(item) => item.quantity,
				),
			).toEqual([5]);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);
			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({ total: 750_000 });
		}, 240_000);

		it("accepts a seat change from 3 to 5 on the archived Pro price through the subscription item and renews at KES 7,500", async () => {
			const pro = await price(PRO);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 3 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(pro.id);

			const changed = await app.request<ApiFailure>(
				"PUT",
				`/subscription_items/${subscription.items[0]!.id}`,
				{ quantity: 5 },
			);
			expect(changed.status, JSON.stringify(changed.json)).toBe(200);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);
			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({ total: 750_000 });
		}, 240_000);

		it("accepts a seat change from 3 to 5 on the archived Pro price scheduled for period end, completes the schedule and renews at KES 7,500", async () => {
			const pro = await price(PRO);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 3 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(pro.id);

			const pending = await scheduleChange(subscription.id, pro.id, 5);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);
			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({ total: 750_000 });
			expect((await schedule(pending.id)).status).toBe("COMPLETED");
			expect(
				(await getSubscription(subscription.id)).items.map(
					(item) => item.quantity,
				),
			).toEqual([5]);
		}, 240_000);

		it("refuses a plan change, an added item, an item price swap, a schedule, a checkout session, a payment link, a payment link visit and an invoice item on an archived price with 400 PRICE_NOT_ACTIVE", async () => {
			const basic = await price(BASIC);
			const pro = await price(PRO);
			const setupFee = await created<{ id: string }>("/prices", {
				product_id: pro.product_id,
				unit_amount: 50_000,
				currency: Currency.KES,
				type: Price.ONE_TIME,
			});
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: basic.id, quantity: 1 },
			]);
			const link = await created<{ token: string }>("/payment_links", {
				mode: "SUBSCRIPTION",
				line_items: [{ price_id: pro.id, quantity: 1 }],
				success_url: "/thanks",
				cancel_url: "/plans",
				checkout: { base_url: "https://duka.example.co.ke" },
			});
			const draft = await created<{ id: string }>("/invoices", {
				customer_id: setup.customer.id,
				currency: Currency.KES,
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(pro.id);
			await archive(setupFee.id);

			for (const [method, path, body] of [
				[
					"PUT",
					`/subscriptions/${subscription.id}`,
					{ items: [{ price_id: pro.id, quantity: 1 }] },
				],
				[
					"POST",
					"/subscription_items",
					{ subscription_id: subscription.id, price_id: pro.id, quantity: 1 },
				],
				[
					"PUT",
					`/subscription_items/${subscription.items[0]!.id}`,
					{ price_id: pro.id },
				],
				[
					"POST",
					"/subscription_schedules",
					{
						subscription_id: subscription.id,
						phases: [{ items: [{ price_id: pro.id, quantity: 1 }] }],
					},
				],
				[
					"POST",
					"/checkout/sessions",
					{
						mode: "SUBSCRIPTION",
						customer_id: setup.customer.id,
						success_url: "/thanks",
						cancel_url: "/plans",
						line_items: [{ price_id: pro.id, quantity: 1 }],
					},
				],
				[
					"POST",
					"/payment_links",
					{
						mode: "SUBSCRIPTION",
						line_items: [{ price_id: pro.id, quantity: 1 }],
						success_url: "/thanks",
						cancel_url: "/plans",
						checkout: { base_url: "https://duka.example.co.ke" },
					},
				],
				["GET", `/payment_links/public/${link.token}`, undefined],
				[
					"POST",
					`/payment_links/public/${link.token}/sessions`,
					{ email: "achieng@example.co.ke", name: "Achieng Otieno" },
				],
				[
					"POST",
					"/invoice_line_items",
					{
						invoice_id: draft.id,
						price_id: setupFee.id,
						currency: Currency.KES,
						description: "Setup",
						unit_amount: 50_000,
					},
				],
			] as const) {
				const refused = await app.request<ApiFailure>(method, path, body);
				expect(refused.status, `${method} ${path}`).toBe(400);
				expect(refused.json.error.code, `${method} ${path}`).toBe(
					"PRICE_NOT_ACTIVE",
				);
			}
			expect(
				(await getSubscription(subscription.id)).items.map(
					(item) => item.price.id,
				),
			).toEqual([basic.id]);
		}, 240_000);

		it("bills the usage of an archived metered price at renewal: 100 calls at KES 5 bill KES 500", async () => {
			const externalId = `user_${crypto.randomUUID()}`;
			const key = crypto.randomUUID().slice(0, 8);
			const meter = await created<{ id: string; event_name: string }>(
				"/meters",
				{
					name: `Calls ${key}`,
					slug: `calls-${key}`,
					event_name: `calls.${key}`,
					aggregation: UsageAggregation.SUM,
					aggregation_property: "quantity",
				},
			);
			const product = await created<{ id: string }>("/products", {
				name: `Metered ${key}`,
				type: Product.SERVICE,
			});
			const pro = await price(PRO, {}, product.id);
			const calls = await price(
				500,
				{
					type: Price.METERED,
					meter_id: meter.id,
					pricing_model: Model.PER_UNIT,
					usage_aggregation: UsageAggregation.SUM,
				},
				product.id,
			);
			const setup = await customerOnClock("2030-01-01T00:00:00Z", externalId);
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 1 },
				{ price_id: calls.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-01-05T00:00:00Z");
			await created("/meter_events", {
				external_customer_id: externalId,
				event_name: meter.event_name,
				properties: { quantity: 100 },
				idempotency_key: crypto.randomUUID(),
			});
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await archive(calls.id);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]!.lines).toContainEqual(
				expect.objectContaining({ price_id: calls.id, amount: 50_000 }),
			);
			expect(invoices[1]).toMatchObject({
				total: PRO + 50_000,
				amount_paid: PRO + 50_000,
			});
		}, 240_000);

		it("bills KES 1,000 on 1 Feb for a Pro to Basic change scheduled for period end and completes the schedule", async () => {
			const pro = await price(PRO);
			const basic = await price(BASIC);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			const scheduled = await scheduleChange(subscription.id, basic.id);
			expect(scheduled.status).toBe("PENDING");

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({
				total: BASIC,
				amount_paid: BASIC,
				period: {
					start: unix("2030-02-01T00:00:00Z"),
					end: unix("2030-03-01T00:00:00Z"),
				},
			});
			expect(await schedule(scheduled.id)).toMatchObject({
				status: "COMPLETED",
			});
			expect(await getSubscription(subscription.id)).toMatchObject({
				items: [{ price: { id: basic.id } }],
			});
		}, 240_000);

		it("fails the schedule with PRICE_NOT_ACTIVE when Basic is archived on 20 Jan, renews at KES 1,500 and sends a schedule event that names the failure", async () => {
			const pro = await price(PRO);
			const basic = await price(BASIC);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			const scheduled = await scheduleChange(subscription.id, basic.id);
			await advance(setup.clock.id, "2030-01-20T00:00:00Z");
			await archive(basic.id);

			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({ total: PRO, amount_paid: PRO });
			expect(await schedule(scheduled.id)).toMatchObject({
				status: "FAILED",
				last_error: { code: "PRICE_NOT_ACTIVE" },
			});
			expect(await getSubscription(subscription.id)).toMatchObject({
				items: [{ price: { id: pro.id } }],
			});
			const failures = (
				await app.events("subscription_schedule.updated")
			).filter((event) => {
				// SAFETY: a subscription_schedule.updated event carries the schedule response as `subscription_schedule`.
				const body = event.data.subscription_schedule as {
					id: string;
					status: string;
					last_error: { code: string } | null;
				};
				return (
					stripPrefix(body.id) === stripPrefix(scheduled.id) &&
					body.status === "FAILED" &&
					body.last_error?.code === "PRICE_NOT_ACTIVE"
				);
			});
			expect(failures).toHaveLength(1);
		}, 240_000);

		it("bills KES 1,000 for 15 Feb to 15 Mar after a pause on 20 Jan with a scheduled change to Basic and a resume on 15 Feb", async () => {
			const pro = await price(PRO);
			const basic = await price(BASIC);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: pro.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-01-10T00:00:00Z");
			await scheduleChange(subscription.id, basic.id);
			await advance(setup.clock.id, "2030-01-20T00:00:00Z");
			const paused = await app.request(
				"POST",
				`/subscriptions/${subscription.id}/pause`,
				{},
			);
			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			await advance(setup.clock.id, "2030-02-15T00:00:00Z");
			expect((await invoicesFor(subscription.id)).length).toBe(1);

			const resumed = await app.request(
				"POST",
				`/subscriptions/${subscription.id}/resume`,
				{},
			);
			expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-15T00:00:00Z"),
				current_period_end: unix("2030-03-15T00:00:00Z"),
				items: [{ price: { id: basic.id } }],
			});
			const invoices = await renewalInvoices(subscription.id, 2);
			expect(invoices[1]).toMatchObject({
				total: BASIC,
				amount_paid: BASIC,
				period: {
					start: unix("2030-02-15T00:00:00Z"),
					end: unix("2030-03-15T00:00:00Z"),
				},
			});
		}, 240_000);

		it("renews a free plan three times with three PAID invoices of zero, no prompts, no dunning and the status ACTIVE", async () => {
			const free = await price(0);
			const setup = await customerOnClock("2030-01-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: free.id, quantity: 1 },
			]);
			const before = prompts.length;
			await advance(setup.clock.id, "2030-02-01T01:00:00Z");
			await advance(setup.clock.id, "2030-03-01T01:00:00Z");
			await advance(setup.clock.id, "2030-04-01T01:00:00Z");

			const renewals = (await invoicesFor(subscription.id)).filter(
				(invoice) => invoice.period.start >= unix("2030-02-01T00:00:00Z"),
			);
			expect(
				renewals.map((invoice) => [
					invoice.period.start,
					invoice.status,
					invoice.total,
					invoice.amount_paid,
				]),
			).toEqual([
				[unix("2030-02-01T00:00:00Z"), "PAID", 0, 0],
				[unix("2030-03-01T00:00:00Z"), "PAID", 0, 0],
				[unix("2030-04-01T00:00:00Z"), "PAID", 0, 0],
			]);
			expect(prompts.slice(before)).toEqual([]);
			expect(await intentsFor(setup.customer.id)).toEqual([]);
			expect(
				(await invoicesFor(subscription.id)).map(
					(invoice) => invoice.attempt_count,
				),
			).toEqual([0, 0, 0, 0]);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-04-01T00:00:00Z"),
			});
		}, 240_000);

		it("lets the customer pay exactly KES 1,000 for a free to Pro upgrade on 11 Apr with 20 of 30 days left", async () => {
			const free = await price(0);
			const pro = await price(PRO);
			const setup = await customerOnClock("2030-04-01T00:00:00Z");
			const subscription = await subscribe(setup, [
				{ price_id: free.id, quantity: 1 },
			]);
			await advance(setup.clock.id, "2030-04-11T00:00:00Z");
			const before = prompts.length;

			const upgraded = await app.request<ApiFailure>(
				"PUT",
				`/subscriptions/${subscription.id}`,
				{
					items: [{ price_id: pro.id, quantity: 1 }],
					proration_behavior: ProrationBehavior.ALWAYS_INVOICE,
				},
			);
			expect(upgraded.status, JSON.stringify(upgraded.json)).toBe(200);
			await payOpenSubscriptionInvoice(app, subscription.id, setup.method.id);

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) =>
					rows.some((row) => row.total === 100_000 && row.status === "PAID"),
			);
			expect(invoices.at(-1)).toMatchObject({
				total: 100_000,
				amount_paid: 100_000,
			});
			expect(prompts.slice(before)).toEqual([
				{ phone: setup.phone, amount: 1_000 },
			]);
		}, 240_000);
	},
);
