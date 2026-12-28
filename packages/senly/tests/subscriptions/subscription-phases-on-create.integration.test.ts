import {
	CollectionMethod,
	Currency,
	InvoiceStatus,
	Price,
	Product,
	SubscriptionScheduleStatus,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const skip = testClockUnavailable();
const INTRO = 100_000;
const REGULAR = 200_000;
const JAN_1 = new Date("2030-01-01T00:00:00Z");

type Phase = {
	start_date: number;
	end_date: number | null;
	iterations: number | null;
	items: { price_id: string; quantity: number }[];
	discounts: { discount_id: string }[];
	applied_at: number | null;
};
type Schedule = {
	id: string;
	status: string;
	phases: Phase[];
	next_phase_at: number | null;
};
type Subscription = {
	id: string;
	status: string;
	discounts: { discount_id: string }[];
	schedule?: Schedule;
};
type ErrorEnvelope = {
	error: { code: string; errors?: { param: string }[] };
};
type DiscountInput =
	| {
			percent_off: number;
			duration: "FOREVER" | "REPEATING";
			duration_in_months?: number;
	  }
	| { amount_off: number; currency: Currency };
type PhaseInput = {
	items: { price_id: string }[];
	discounts?: { discount_id: string }[];
};

describe.skipIf(skip !== null)(
	"phases on POST /subscriptions (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let introId: string;
		let regularId: string;
		let usdOnlyId: string;

		beforeAll(async () => {
			app = await createTestClockApp();
			const product = await app.context.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: "Phased plan",
					type: Product.SERVICE,
				}),
			);
			const price = (unitAmount: number, currency: Currency) =>
				app.context.internalAdapter.createPrice(
					priceCreateSchema.parse({
						product_id: product.id,
						unit_amount: unitAmount,
						currency,
						type: Price.RECURRING,
						billing_interval: "MONTH",
						billing_interval_count: 1,
					}),
				);
			introId = (await price(INTRO, Currency.KES)).id;
			regularId = (await price(REGULAR, Currency.KES)).id;
			usdOnlyId = (await price(1_500, Currency.USD)).id;
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		let phoneSeq = 0;
		const newCustomer = async (name: string) => {
			const clock = await app.clock(name, JAN_1);
			phoneSeq += 1;
			const customer = await app.customer(
				clock.id,
				`2547200000${String(phoneSeq).padStart(2, "0")}`,
			);
			const method = await app.request<{ id: string }>(
				"POST",
				"/payment_methods",
				{
					customer_id: customer.id,
					phone_number: customer.phone_number,
					provider: "mobile",
				},
			);
			expect(method.status, JSON.stringify(method.json)).toBeLessThan(300);
			return { clock, customer, methodId: method.json.id };
		};

		const createDiscount = async (body: DiscountInput) => {
			const created = await app.request<{ id: string }>("POST", "/discounts", {
				code: `PH${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
				...body,
			});
			expect(created.status, JSON.stringify(created.json)).toBe(201);
			return created.json.id;
		};

		const invoiceTotals = async (subscriptionId: string) =>
			(
				await app.database.pool.query<{ total: number; status: string }>(
					`select total::int as total, status from invoices
					  where subscription_id = $1 order by period_start, id`,
					[stripPrefix(subscriptionId)],
				)
			).rows;

		const renewThrough = async (
			clockId: string,
			subscriptionId: string,
			methodId: string,
			boundaries: string[],
		) => {
			for (const [index, boundary] of boundaries.entries()) {
				await app.advance(clockId, new Date(boundary));
				await payOpenSubscriptionInvoice(app, subscriptionId, methodId);
				await app.waitFor(
					() => invoiceTotals(subscriptionId),
					(rows) =>
						rows.length === index + 1 &&
						rows.every((row) => row.status === InvoiceStatus.PAID),
					120_000,
				);
			}
		};

		const rowsFor = async (customerId: string) => {
			const { rows } = await app.database.pool.query<{
				subscriptions: number;
				schedules: number;
			}>(
				`select (select count(*) from subscriptions where customer_id = $1)::int as subscriptions,
				        (select count(*) from subscription_schedules where customer_id = $1)::int as schedules`,
				[stripPrefix(customerId)],
			);
			return rows[0];
		};

		it("one call starts a 14-day trial, bills the intro price 3 times, then the regular price", async () => {
			const { clock, customer, methodId } = await newCustomer("intro ramp");

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: methodId,
					collection_method: CollectionMethod.SEND_INVOICE,
					trial_period_days: 14,
					phases: [
						{ items: [{ price_id: introId }], iterations: 3 },
						{ items: [{ price_id: regularId }] },
					],
				},
			);

			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.status).toBe(SubscriptionStatus.TRIALING);
			expect(created.json.schedule).toMatchObject({
				status: SubscriptionScheduleStatus.PENDING,
				next_phase_at: Date.UTC(2030, 3, 15) / 1000,
			});
			expect(
				created.json.schedule?.phases.map((phase) => ({
					price: phase.items[0]?.price_id,
					applied: phase.applied_at !== null,
					iterations: phase.iterations,
				})),
			).toEqual([
				{ price: introId, applied: true, iterations: 3 },
				{ price: regularId, applied: false, iterations: null },
			]);

			await renewThrough(clock.id, created.json.id, methodId, [
				"2030-01-15T00:01:00Z",
				"2030-02-15T00:01:00Z",
				"2030-03-15T00:01:00Z",
				"2030-04-15T00:01:00Z",
			]);

			expect(
				(await invoiceTotals(created.json.id)).map((row) => row.total),
			).toEqual([INTRO, INTRO, INTRO, REGULAR]);
			const schedule = await app.request<Schedule>(
				"GET",
				`/subscription_schedules/${created.json.schedule?.id}`,
			);
			expect(schedule.json.status).toBe(SubscriptionScheduleStatus.COMPLETED);
		}, 300_000);

		it("a phase discount applies only within its phase, a repeating one included", async () => {
			const { clock, customer, methodId } =
				await newCustomer("phase discounts");
			const tenOff = await createDiscount({
				percent_off: 10,
				duration: "FOREVER",
			});
			const quarterOff = await createDiscount({
				percent_off: 25,
				duration: "REPEATING",
				duration_in_months: 12,
			});

			const created = await app.request<Subscription>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: methodId,
					collection_method: CollectionMethod.SEND_INVOICE,
					trial_period_days: 14,
					phases: [
						{
							items: [{ price_id: introId }],
							iterations: 1,
							discounts: [{ discount_id: tenOff }],
						},
						{
							items: [{ price_id: introId }],
							iterations: 1,
							discounts: [{ discount_id: quarterOff }],
						},
						{ items: [{ price_id: regularId }] },
					],
				},
			);

			expect(created.status, JSON.stringify(created.json)).toBe(201);
			expect(created.json.discounts).toEqual([{ discount_id: tenOff }]);
			expect(
				created.json.schedule?.phases.map((phase) => phase.discounts),
			).toEqual([[{ discount_id: tenOff }], [{ discount_id: quarterOff }], []]);

			await renewThrough(clock.id, created.json.id, methodId, [
				"2030-01-15T00:01:00Z",
				"2030-02-15T00:01:00Z",
				"2030-03-15T00:01:00Z",
			]);

			expect(
				(await invoiceTotals(created.json.id)).map((row) => row.total),
			).toEqual([90_000, 75_000, REGULAR]);
			const subscription = await app.request<Subscription>(
				"GET",
				`/subscriptions/${created.json.id}`,
			);
			expect(subscription.json.discounts).toEqual([]);
		}, 300_000);

		it("a later phase without an amount in the subscription currency refuses the call and creates nothing", async () => {
			const { customer, methodId } = await newCustomer("currency refusal");
			const usdOff = await createDiscount({
				amount_off: 500,
				currency: Currency.USD,
			});
			const create = (laterPhase: PhaseInput) =>
				app.request<ErrorEnvelope>("POST", "/subscriptions", {
					customer_id: customer.id,
					payment_method_id: methodId,
					collection_method: CollectionMethod.SEND_INVOICE,
					trial_period_days: 14,
					phases: [
						{ items: [{ price_id: introId }], iterations: 3 },
						laterPhase,
					],
				});

			const usdPrice = await create({ items: [{ price_id: usdOnlyId }] });
			expect(usdPrice.status, JSON.stringify(usdPrice.json)).toBe(400);
			expect(usdPrice.json.error.code).toBe("CURRENCY_MISMATCH");

			const usdDiscount = await create({
				items: [{ price_id: regularId }],
				discounts: [{ discount_id: usdOff }],
			});
			expect(usdDiscount.status, JSON.stringify(usdDiscount.json)).toBe(400);
			expect(usdDiscount.json.error.code).toBe("CURRENCY_MISMATCH");

			expect(await rowsFor(customer.id)).toEqual({
				subscriptions: 0,
				schedules: 0,
			});
		}, 120_000);

		it("refuses phases sent with top-level items", async () => {
			const { customer, methodId } = await newCustomer("items and phases");

			const refused = await app.request<ErrorEnvelope>(
				"POST",
				"/subscriptions",
				{
					customer_id: customer.id,
					payment_method_id: methodId,
					items: [{ price_id: introId }],
					phases: [{ items: [{ price_id: regularId }] }],
				},
			);

			expect(refused.status).toBe(400);
			expect(refused.json.error.code).toBe("VALIDATION_ERROR");
			expect(refused.json.error.errors?.map((error) => error.param)).toEqual([
				"phases",
			]);
			expect(await rowsFor(customer.id)).toEqual({
				subscriptions: 0,
				schedules: 0,
			});
		}, 120_000);
	},
);
