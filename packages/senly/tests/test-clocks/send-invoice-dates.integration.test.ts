// A SEND_INVOICE monthly subscription on a clock frozen at 2030-01-01 dates every period and due date from the clock.
import { BillingInterval, Currency, Price, Product } from "@senly/shared";
import {
	afterAll,
	beforeAll,
	describe,
	expect,
	it,
	onTestFinished,
	vi,
} from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	createTestClockApp,
	testClockUnavailable,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const DAY = 24 * 60 * 60;

/** One calendar month after `unixStart`, clamped to the target month's last day like the product. */
const oneMonthAfter = (unixStart: number): number => {
	const start = new Date(unixStart * 1000);
	const year = start.getUTCFullYear();
	const month = start.getUTCMonth() + 1;
	const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
	return (
		Date.UTC(
			year,
			month,
			Math.min(start.getUTCDate(), lastDay),
			start.getUTCHours(),
			start.getUTCMinutes(),
			start.getUTCSeconds(),
		) / 1000
	);
};

type Subscription = {
	id: string;
	status: string;
	current_period_start: number;
	current_period_end: number;
};
type Invoice = {
	id: string;
	status: string;
	due_date: number | null;
	finalized_at: number | null;
	period: { start: number | null; end: number | null };
};

describe.skipIf(unavailable !== null).each(["adapter", "pool"] as const)(
	"SEND_INVOICE subscription dates on a test clock (%s binding)",
	(binding) => {
		let app: TestClockApp;

		beforeAll(async () => {
			app = await createTestClockApp({ binding });
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: unknown): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const monthlyPrice = async () => {
			const product = await created<{ id: string }>("/products", {
				name: `Retainer ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 10_000,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const invoicesFor = async (subscriptionId: string) => {
			const { status, json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			expect(status, JSON.stringify(json)).toBe(200);
			return [...json.data].sort(
				(a, b) => (a.period.start ?? 0) - (b.period.start ?? 0),
			);
		};

		const finalizedCount = async (invoiceId: string) =>
			(await app.events("invoice.finalized")).filter(
				(event) =>
					stripPrefix(event.object_id ?? "") === stripPrefix(invoiceId),
			).length;

		it("renews on the clock's next month, dues from the clock and finalizes each invoice once", async () => {
			const clock = await app.clock(
				"send invoice dates",
				new Date("2030-01-01T00:00:00Z"),
			);
			const customer = await app.customer(clock.id, "254708000011");
			const price = await monthlyPrice();

			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
			expect(subscription).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-01-01T00:00:00Z"),
				current_period_end: unix("2030-02-01T00:00:00Z"),
			});

			const [first] = await invoicesFor(subscription.id);
			expect(first).toMatchObject({
				status: "DRAFT",
				due_date: unix("2030-01-01T00:00:00Z") + 30 * DAY,
				period: {
					start: unix("2030-01-01T00:00:00Z"),
					end: unix("2030-02-01T00:00:00Z"),
				},
			});

			const edited = await created<Invoice>(`/invoices/${first?.id}`, {
				days_until_due: 14,
			});
			expect(edited.due_date).toBe(unix("2030-01-01T00:00:00Z") + 14 * DAY);

			await app.advance(clock.id, new Date("2030-02-01T02:00:00Z"));
			const renewed = await app.request<Subscription>(
				"GET",
				`/subscriptions/${subscription.id}`,
			);
			expect(renewed.json).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-01T00:00:00Z"),
				current_period_end: unix("2030-03-01T00:00:00Z"),
			});

			// A send-invoice draft auto-finalizes at period end; its past due date moves to finalization plus the same 14 days.
			const invoices = await invoicesFor(subscription.id);
			expect(invoices).toHaveLength(2);
			const [opening, renewal] = invoices;
			if (!opening || !renewal) throw new Error("Expected two invoices");
			expect(opening).toMatchObject({
				status: "OPEN",
				finalized_at: unix("2030-02-01T00:00:00Z"),
				due_date: unix("2030-02-01T00:00:00Z") + 14 * DAY,
			});
			expect(renewal).toMatchObject({
				status: "OPEN",
				finalized_at: unix("2030-02-01T00:00:00Z"),
				due_date: unix("2030-02-01T00:00:00Z") + 30 * DAY,
				period: {
					start: unix("2030-02-01T00:00:00Z"),
					end: unix("2030-03-01T00:00:00Z"),
				},
			});
			expect(await finalizedCount(opening.id)).toBe(1);
			expect(await finalizedCount(renewal.id)).toBe(1);
		}, 240_000);

		it("dates a real-time customer's subscription from the wall clock", async () => {
			// A month-end start pins the clamping (Jan 31 renews on Feb 28) whatever day the suite runs.
			vi.useFakeTimers({
				toFake: ["Date"],
				now: new Date("2031-01-31T10:00:00Z"),
				shouldAdvanceTime: true,
			});
			onTestFinished(() => {
				vi.useRealTimers();
			});
			const price = await monthlyPrice();
			const { json: customer } = await app.request<{ id: string }>(
				"POST",
				"/customers",
				{
					email: `real-time-${crypto.randomUUID().slice(0, 8)}@example.com`,
					first_name: "Achieng",
					phone_number: "+254708000012",
				},
			);
			const before = Math.floor(Date.now() / 1000);
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				collection_method: "SEND_INVOICE",
				days_until_due: 30,
			});
			const after = Math.ceil(Date.now() / 1000);

			const start = subscription.current_period_start;
			expect(start).toBeGreaterThanOrEqual(before);
			expect(start).toBeLessThanOrEqual(after);
			expect(subscription.current_period_end).toBe(oneMonthAfter(start));
			expect(subscription.current_period_end).toBeLessThan(
				unix("2031-03-01T00:00:00Z"),
			);

			const [first] = await invoicesFor(subscription.id);
			expect(first?.status).toBe("DRAFT");
			expect(first?.due_date).toBe(start + 30 * DAY);

			const edited = await created<Invoice>(`/invoices/${first?.id}`, {
				days_until_due: 14,
			});
			expect(edited.due_date).toBe(start + 14 * DAY);
			const finalized = await created<Invoice>(
				`/invoices/${first?.id}/finalize`,
				{},
			);
			expect(finalized).toMatchObject({
				status: "OPEN",
				due_date: start + 14 * DAY,
			});
		}, 60_000);
	},
);
