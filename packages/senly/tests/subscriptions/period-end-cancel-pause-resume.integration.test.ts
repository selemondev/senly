import {
	BillingInterval,
	Currency,
	EventsEnum,
	Price,
	Product,
} from "@senly/shared";
import type { Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { handleSubscriptionRenewal } from "@/core/queue/workers/subscriptions";
import type { InternalAdapter } from "@/core/types/context";
import type { SubscriptionJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestClockApp,
	payOpenSubscriptionInvoice,
	testClockUnavailable,
	WEBHOOK_URL,
	type ApiResult,
	type TestClockApp,
} from "@/test-support/test-clock-harness";

type Json = string | number | boolean | null | Json[] | JsonObject;
type JsonObject = { [key: string]: Json };

const unavailable = testClockUnavailable();
const unix = (iso: string) => Date.parse(iso) / 1000;
const START = "2030-01-01T00:00:00Z";
const PRO = 150_000;

type Subscription = {
	id: string;
	status: string;
	cancel_at_period_end: boolean;
	canceled_at: number | null;
	ended_at: number | null;
	paused_at: number | null;
	resumes_at: number | null;
	billing_cycle_anchor: number | null;
	current_period_start: number;
	current_period_end: number;
};
type CancelResponse = Subscription & {
	proration_refund: {
		amount: number;
		refunds: { id: string; amount: number; status: string }[];
	} | null;
};
type Invoice = {
	id: string;
	status: string;
	total: number;
	amount_paid: number;
	period: { start: number; end: number };
};
type PaymentIntent = { id: string; status: string; amount: number };
type Refund = { id: string; status: string; amount: number };

describe.skipIf(unavailable !== null)(
	"cancel, undo cancel, pause and resume around the period end (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seq = 0;

		beforeAll(async () => {
			app = await createTestClockApp();
			const endpoint = await app.request("POST", "/webhook-endpoints", {
				url: WEBHOOK_URL,
				enabled_events: [
					EventsEnum.SUBSCRIPTION_CANCELED,
					EventsEnum.SUBSCRIPTION_PAUSED,
					EventsEnum.SUBSCRIPTION_RESUMED,
				],
				api_version: DEFAULT_VERSION,
			});
			expect([200, 201], JSON.stringify(endpoint.json)).toContain(
				endpoint.status,
			);
		}, 120_000);

		afterAll(async () => {
			await app?.teardown();
		}, 120_000);

		const created = async <T>(path: string, body: JsonObject): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], JSON.stringify(result.json)).toContain(result.status);
			return result.json;
		};

		const getSubscription = async (id: string) =>
			(await app.request<Subscription>("GET", `/subscriptions/${id}`)).json;

		const invoicesFor = async (subscriptionId: string) => {
			const { status, json } = await app.request<{ data: Invoice[] }>(
				"GET",
				`/invoices?subscription_id=${subscriptionId}&limit=100`,
			);
			expect(status, JSON.stringify(json)).toBe(200);
			return json.data.toSorted((a, b) => a.period.start - b.period.start);
		};

		const paymentIntentsFor = async (customerId: string) =>
			(
				await app.request<{ data: PaymentIntent[] }>(
					"GET",
					`/payment_intents?customer_id=${customerId}&limit=100`,
				)
			).json.data;

		const balancesOf = async (customerId: string) =>
			(
				await app.request<{ balances: Partial<Record<Currency, number>> }>(
					"GET",
					`/customers/${customerId}`,
				)
			).json.balances;

		const canceledEventsFor = async (subscriptionId: string) =>
			(await app.events(EventsEnum.SUBSCRIPTION_CANCELED)).filter(
				(event) => event.object_id === stripPrefix(subscriptionId),
			);

		const canceledWebhooksFor = (subscriptionId: string) =>
			app
				.webhooks()
				.filter(
					(hit) =>
						hit.type === EventsEnum.SUBSCRIPTION_CANCELED &&
						JSON.stringify(hit.body).includes(stripPrefix(subscriptionId)),
				);

		const advanceTo = (clockId: string, iso: string) =>
			app.advance(clockId, new Date(iso));

		const jumpTo = (clockId: string, iso: string) =>
			app.context.internalAdapter.setTestClockTime(clockId, new Date(iso));

		const subscribePro = async (
			name: string,
			options: { phone?: string; firstPaymentOutcome?: string } = {},
		) => {
			seq += 1;
			const phone = options.phone ?? `25471100${String(seq).padStart(4, "0")}`;
			const clock = await app.clock(name, new Date(START));
			if (options.firstPaymentOutcome) {
				const queued = await app.request(
					"POST",
					`/test_clocks/${clock.id}/outcomes`,
					{
						outcomes: [
							{
								kind: "payment",
								network: "mpesa",
								outcome: options.firstPaymentOutcome,
							},
						],
					},
				);
				expect(queued.status, JSON.stringify(queued.json)).toBe(200);
			}
			const customer = await app.customer(clock.id, phone);
			const product = await created<{ id: string }>("/products", {
				name: `Pro plan ${seq}`,
				type: Product.SERVICE,
			});
			const price = await created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: PRO,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
			const method = await created<{ id: string }>("/payment_methods", {
				customer_id: customer.id,
				phone_number: `+${phone}`,
			});
			const subscription = await created<Subscription>("/subscriptions", {
				customer_id: customer.id,
				items: [{ price_id: price.id, quantity: 1 }],
				payment_method_id: method.id,
			});
			expect(subscription.status).toBe("INCOMPLETE");
			const [firstIntent] = await paymentIntentsFor(customer.id);
			expect(firstIntent).toMatchObject({
				status: "REQUIRES_CONFIRMATION",
				amount: PRO,
			});
			await created(`/payment_intents/${firstIntent!.id}/confirm`, {});
			const active = await app.waitFor(
				() => getSubscription(subscription.id),
				(row) => row.status === "ACTIVE",
			);
			expect(active).toMatchObject({
				current_period_start: unix(START),
				current_period_end: unix("2030-02-01T00:00:00Z"),
			});
			const [first] = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length === 1 && rows[0]!.status === "PAID",
			);
			expect(first).toMatchObject({
				total: PRO,
				amount_paid: PRO,
				period: {
					start: unix(START),
					end: unix("2030-02-01T00:00:00Z"),
				},
			});
			return { clock, customer, subscription, methodId: method.id };
		};

		const scheduleCancel = async (subscriptionId: string) => {
			const scheduled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${subscriptionId}/cancel`,
				{ cancel_at_period_end: true },
			);
			expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);
			expect(scheduled.json).toMatchObject({
				status: "ACTIVE",
				cancel_at_period_end: true,
			});
		};

		const undoCancel = (subscriptionId: string) =>
			app.request<Subscription>("PUT", `/subscriptions/${subscriptionId}`, {
				cancel_at_period_end: false,
			});

		const pause = (subscriptionId: string, body: JsonObject = {}) =>
			app.request<Subscription>(
				"POST",
				`/subscriptions/${subscriptionId}/pause`,
				body,
			);

		const resume = (subscriptionId: string) =>
			app.request<Subscription>(
				"POST",
				`/subscriptions/${subscriptionId}/resume`,
				{},
			);

		it("an undone cancel renews once on 1 Feb for KES 1,500, stays ACTIVE and sends no cancel event after the undo", async () => {
			const { clock, subscription, methodId } =
				await subscribePro("undo cancel");

			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			await scheduleCancel(subscription.id);
			await advanceTo(clock.id, "2030-01-20T00:00:00Z");
			const undone = await undoCancel(subscription.id);
			expect(undone.status, JSON.stringify(undone.json)).toBe(200);
			expect(undone.json).toMatchObject({
				status: "ACTIVE",
				cancel_at_period_end: false,
				canceled_at: null,
			});
			const delivered = await app.waitFor(
				async () => ({
					events: (await canceledEventsFor(subscription.id)).length,
					hooks: canceledWebhooksFor(subscription.id).length,
				}),
				(counts) => counts.hooks === counts.events,
			);

			await advanceTo(clock.id, "2030-02-01T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, methodId);

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				cancel_at_period_end: false,
				ended_at: null,
				current_period_start: unix("2030-02-01T00:00:00Z"),
				current_period_end: unix("2030-03-01T00:00:00Z"),
			});
			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length >= 2,
			);
			expect(invoices).toHaveLength(2);
			const february = invoices.filter(
				(row) => row.period.start === unix("2030-02-01T00:00:00Z"),
			);
			expect(february).toHaveLength(1);
			expect(february[0]).toMatchObject({
				total: PRO,
				period: {
					start: unix("2030-02-01T00:00:00Z"),
					end: unix("2030-03-01T00:00:00Z"),
				},
			});
			expect(await canceledEventsFor(subscription.id)).toHaveLength(
				delivered.events,
			);
			expect(canceledWebhooksFor(subscription.id)).toHaveLength(
				delivered.hooks,
			);
		}, 240_000);

		it("an undone cancel sends no cancel event at any point, including when it was scheduled", async () => {
			const { clock, subscription } = await subscribePro("undo cancel events");

			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			await scheduleCancel(subscription.id);
			await advanceTo(clock.id, "2030-01-20T00:00:00Z");
			const undone = await undoCancel(subscription.id);
			expect(undone.status, JSON.stringify(undone.json)).toBe(200);
			await advanceTo(clock.id, "2030-02-01T01:00:00Z");

			expect(await canceledEventsFor(subscription.id)).toHaveLength(0);
			expect(canceledWebhooksFor(subscription.id)).toHaveLength(0);
		}, 240_000);

		it("a scheduled cancel sends subscription.updated with cancel_at_period_end true, then exactly one subscription.canceled when the period ends", async () => {
			const { clock, subscription } = await subscribePro("cancel events");
			const updatesOf = async () =>
				(await app.events(EventsEnum.SUBSCRIPTION_UPDATED)).filter(
					(event) => event.object_id === stripPrefix(subscription.id),
				);

			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			const before = (await updatesOf()).length;
			await scheduleCancel(subscription.id);

			const updates = (await updatesOf()).slice(before);
			expect(updates.map((event) => event.data)).toEqual([
				expect.objectContaining({
					subscription: expect.objectContaining({
						status: "ACTIVE",
						cancel_at_period_end: true,
					}),
					previous_attributes: expect.objectContaining({
						cancel_at_period_end: false,
					}),
				}),
			]);
			expect(await canceledEventsFor(subscription.id)).toHaveLength(0);

			await advanceTo(clock.id, "2030-02-01T01:00:00Z");

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "CANCELED",
				ended_at: unix("2030-02-01T00:00:00Z"),
			});
			const canceled = await canceledEventsFor(subscription.id);
			expect(canceled.map((event) => event.data)).toEqual([
				expect.objectContaining({
					subscription: expect.objectContaining({ status: "CANCELED" }),
				}),
			]);
			await app.waitFor(
				async () => canceledWebhooksFor(subscription.id).length,
				(hooks) => hooks >= 1,
			);
			expect(canceledWebhooksFor(subscription.id)).toHaveLength(1);
		}, 240_000);

		let racedUndoRun: Promise<{
			answer: ApiResult<Subscription> | null;
			after: Subscription;
		}> | null = null;
		const racedUndo = () => {
			racedUndoRun ??= (async () => {
				const { clock, subscription } = await subscribePro("undo during job");
				await advanceTo(clock.id, "2030-01-10T00:00:00Z");
				await scheduleCancel(subscription.id);
				await advanceTo(clock.id, "2030-01-31T23:59:00Z");
				await jumpTo(clock.id, "2030-02-01T00:00:00Z");

				const internalAdapter = app.context.internalAdapter;
				let answer: ApiResult<Subscription> | null = null;
				// Hooking the job's second read makes the race deterministic at the cost of tying the test to the job's call order.
				// SAFETY: the spread keeps every adapter method and the override keeps its signature.
				const racing = {
					...internalAdapter,
					findSubscriptionRenewalDueAt: async (id: string) => {
						const dueAt =
							await internalAdapter.findSubscriptionRenewalDueAt(id);
						answer ??= await undoCancel(subscription.id);
						return dueAt;
					},
				} as InternalAdapter;
				const queues = await app.senly.$queues;
				if (!queues) throw new Error("the worker queues are not configured");

				await handleSubscriptionRenewal(
					app.context,
					// SAFETY: the handler reads only `id` and `data` from the job.
					{
						id: "renewal-racing-undo",
						data: {
							type: "renewal",
							data: {
								subscription_id: subscription.id,
								period_end: new Date(
									unix("2030-02-01T00:00:00Z") * 1000,
								).toISOString(),
							},
						},
					} as Job<SubscriptionJobData>,
					racing,
					queues,
					app.context.adapter,
					DEFAULT_VERSION,
				);

				return { answer, after: await getSubscription(subscription.id) };
			})();
			return racedUndoRun;
		};

		it("an undo sent between the period-end job's read and its lock answers 200 and clears the cancel", async () => {
			const { answer } = await racedUndo();

			expect(answer?.status, JSON.stringify(answer?.json)).toBe(200);
			expect(answer?.json).toMatchObject({
				status: "ACTIVE",
				cancel_at_period_end: false,
				canceled_at: null,
			});
		}, 240_000);

		it("an undo that answers 200 while the period-end job runs leaves the subscription ACTIVE", async () => {
			const { after } = await racedUndo();

			expect(after).toMatchObject({ status: "ACTIVE", ended_at: null });
		}, 240_000);

		it("an undo saved between the period-end job's read and its lock renews with one KES 1,500 invoice and sends no cancel event", async () => {
			const { after } = await racedUndo();

			const invoices = await app.waitFor(
				() => invoicesFor(after.id),
				(rows) => rows.length >= 2,
			);
			expect(invoices).toHaveLength(2);
			expect(
				invoices
					.filter((row) => row.period.start === unix("2030-02-01T00:00:00Z"))
					.map((row) => row.total),
			).toEqual([PRO]);
			expect(await canceledEventsFor(after.id)).toHaveLength(0);
		}, 240_000);

		it("schedule, undo and schedule again send three subscription.updated events and no cancel event", async () => {
			const { clock, subscription } = await subscribePro(
				"schedule undo schedule",
			);
			const updatesOf = async () =>
				(await app.events(EventsEnum.SUBSCRIPTION_UPDATED)).filter(
					(event) => event.object_id === stripPrefix(subscription.id),
				);
			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			const before = (await updatesOf()).length;

			await scheduleCancel(subscription.id);
			expect((await undoCancel(subscription.id)).status).toBe(200);
			await scheduleCancel(subscription.id);

			const flagAfter = (cancelAtPeriodEnd: boolean) =>
				expect.objectContaining({
					subscription: expect.objectContaining({
						cancel_at_period_end: cancelAtPeriodEnd,
					}),
				});
			expect(
				(await updatesOf()).slice(before).map((event) => event.data),
			).toEqual([flagAfter(true), flagAfter(false), flagAfter(true)]);
			expect(await canceledEventsFor(subscription.id)).toHaveLength(0);
		}, 240_000);

		it("a cancel at once at 1 Feb 00:00:30, before the renewal runs, ends the subscription at 1 Feb 00:00 with no February invoice", async () => {
			const { clock, customer, subscription } =
				await subscribePro("cancel in grace");
			await advanceTo(clock.id, "2030-01-31T23:59:00Z");
			await jumpTo(clock.id, "2030-02-01T00:00:30Z");

			const canceled = await app.request<CancelResponse>(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false },
			);

			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);
			expect(canceled.json).toMatchObject({
				status: "CANCELED",
				ended_at: unix("2030-02-01T00:00:00Z"),
			});
			await advanceTo(clock.id, "2030-02-01T01:00:00Z");
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "CANCELED",
				ended_at: unix("2030-02-01T00:00:00Z"),
			});
			const invoices = await invoicesFor(subscription.id);
			expect(invoices).toHaveLength(1);
			expect(invoices[0]!.period.start).toBe(unix(START));
			expect(await paymentIntentsFor(customer.id)).toHaveLength(1);
		}, 240_000);

		it("a cancel at once with a refund on 16 Jan returns KES 774 and moves KES 0.19 to the customer balance", async () => {
			const { clock, customer, subscription } =
				await subscribePro("refund on cancel");
			await advanceTo(clock.id, "2030-01-16T00:00:00Z");

			const canceled = await app.request<CancelResponse>(
				"POST",
				`/subscriptions/${subscription.id}/cancel`,
				{ cancel_at_period_end: false, prorate: true, refund: true },
			);

			expect(canceled.status, JSON.stringify(canceled.json)).toBe(200);
			expect(canceled.json.status).toBe("CANCELED");
			expect(canceled.json.proration_refund?.amount).toBe(77_400);
			expect(
				canceled.json.proration_refund?.refunds.map((row) => row.amount),
			).toEqual([77_400]);
			const refundId = canceled.json.proration_refund?.refunds[0]?.id;
			const settled = await app.waitFor(
				async () =>
					(await app.request<Refund>("GET", `/refunds/${refundId}`)).json,
				(row) => row.status !== "PROCESSING" && row.status !== "PENDING",
			);
			expect(settled).toMatchObject({ status: "SUCCEEDED", amount: 77_400 });
			expect(await balancesOf(customer.id)).toEqual({ [Currency.KES]: 19 });
		}, 240_000);

		it("a pause at 1 Feb 00:00:30, before the renewal runs, starts at 1 Feb 00:00 with no February invoice, and a resume on 15 Feb bills KES 1,500 for 15 Feb to 15 Mar", async () => {
			const { clock, subscription } = await subscribePro("pause in grace");
			await advanceTo(clock.id, "2030-01-31T23:59:00Z");
			await jumpTo(clock.id, "2030-02-01T00:00:30Z");

			const paused = await pause(subscription.id);

			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			expect(paused.json).toMatchObject({
				status: "PAUSED",
				paused_at: unix("2030-02-01T00:00:00Z"),
			});
			await advanceTo(clock.id, "2030-02-14T00:00:00Z");
			expect((await getSubscription(subscription.id)).status).toBe("PAUSED");
			expect(await invoicesFor(subscription.id)).toHaveLength(1);

			await advanceTo(clock.id, "2030-02-15T00:00:00Z");
			const resumed = await resume(subscription.id);
			expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);
			expect(resumed.json).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-02-15T00:00:00Z"),
				current_period_end: unix("2030-03-15T00:00:00Z"),
			});
			await advanceTo(clock.id, "2030-02-15T01:00:00Z");

			const invoices = await app.waitFor(
				() => invoicesFor(subscription.id),
				(rows) => rows.length >= 2,
			);
			expect(invoices).toHaveLength(2);
			expect(
				invoices.some(
					(row) => row.period.start === unix("2030-02-01T00:00:00Z"),
				),
			).toBe(false);
			expect(invoices[1]).toMatchObject({
				total: PRO,
				period: {
					start: unix("2030-02-15T00:00:00Z"),
					end: unix("2030-03-15T00:00:00Z"),
				},
			});
		}, 240_000);

		it("a paused subscription with a scheduled cancel that is resumed after 1 Feb ends CANCELED with no new invoice", async () => {
			const { clock, customer, subscription } =
				await subscribePro("paused with cancel");
			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			await scheduleCancel(subscription.id);
			await advanceTo(clock.id, "2030-01-20T00:00:00Z");
			const paused = await pause(subscription.id);
			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			expect(paused.json).toMatchObject({
				status: "PAUSED",
				cancel_at_period_end: true,
			});
			await advanceTo(clock.id, "2030-02-10T00:00:00Z");

			const resumed = await resume(subscription.id);
			expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);
			await advanceTo(clock.id, "2030-02-11T00:00:00Z");

			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "CANCELED",
			});
			expect(await invoicesFor(subscription.id)).toHaveLength(1);
			expect(await paymentIntentsFor(customer.id)).toHaveLength(1);
		}, 240_000);

		it("a resume on 31 Mar after a lapsed period gives period ends of 30 Apr and 31 May", async () => {
			const { clock, subscription, methodId } =
				await subscribePro("long pause");
			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			const paused = await pause(subscription.id);
			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			await advanceTo(clock.id, "2030-03-01T00:00:00Z");
			await advanceTo(clock.id, "2030-03-31T00:00:00Z");

			const resumed = await resume(subscription.id);

			expect(resumed.status, JSON.stringify(resumed.json)).toBe(200);
			expect(resumed.json).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-03-31T00:00:00Z"),
				current_period_end: unix("2030-04-30T00:00:00Z"),
			});
			await payOpenSubscriptionInvoice(app, subscription.id, methodId);
			await advanceTo(clock.id, "2030-04-30T01:00:00Z");
			await payOpenSubscriptionInvoice(app, subscription.id, methodId);
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				current_period_start: unix("2030-04-30T00:00:00Z"),
				current_period_end: unix("2030-05-31T00:00:00Z"),
			});
		}, 240_000);

		it("on a test clock a pause resumes when the clock reaches 20 Jan and a scheduled cancel ends the subscription when it reaches 1 Feb", async () => {
			const { clock, subscription } = await subscribePro("clock times");
			await advanceTo(clock.id, "2030-01-10T00:00:00Z");
			const paused = await pause(subscription.id, {
				resumes_at: unix("2030-01-20T00:00:00Z"),
			});
			expect(paused.status, JSON.stringify(paused.json)).toBe(200);
			expect(paused.json).toMatchObject({
				status: "PAUSED",
				resumes_at: unix("2030-01-20T00:00:00Z"),
			});

			await advanceTo(clock.id, "2030-01-19T23:59:59Z");
			expect((await getSubscription(subscription.id)).status).toBe("PAUSED");
			await advanceTo(clock.id, "2030-01-20T00:00:00Z");
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "ACTIVE",
				paused_at: null,
				resumes_at: null,
				current_period_end: unix("2030-02-01T00:00:00Z"),
			});
			expect(await invoicesFor(subscription.id)).toHaveLength(1);

			await scheduleCancel(subscription.id);
			await advanceTo(clock.id, "2030-01-31T23:59:59Z");
			expect((await getSubscription(subscription.id)).status).toBe("ACTIVE");
			await advanceTo(clock.id, "2030-02-01T00:00:00Z");
			expect(await getSubscription(subscription.id)).toMatchObject({
				status: "CANCELED",
				ended_at: unix("2030-02-01T00:00:00Z"),
			});
			expect(await invoicesFor(subscription.id)).toHaveLength(1);
		}, 240_000);

		const febInvoiceRow = async (subscriptionId: string) => {
			const { rows } = await app.database.pool.query<{
				status: string;
				attempt_count: number;
				last_failure_code: string | null;
			}>(
				`select status, attempt_count, last_failure_code from invoices
				  where subscription_id = $1 and period_start = $2`,
				[stripPrefix(subscriptionId), new Date("2030-02-01T00:00:00Z")],
			);
			expect(rows).toHaveLength(1);
			return rows[0]!;
		};

		let overdueRun: Promise<{
			clockId: string;
			subscriptionId: string;
			attemptsBefore: number;
		}> | null = null;
		const overdue = () => {
			overdueRun ??= (async () => {
				const { clock, subscription, methodId } = await subscribePro(
					"past due cancel",
					{
						phone: "254708000002",
						firstPaymentOutcome: "success",
					},
				);
				await advanceTo(clock.id, "2030-02-01T00:00:01Z");
				expect((await getSubscription(subscription.id)).status).toBe(
					"PAST_DUE",
				);
				const invoice = (await invoicesFor(subscription.id))[1]!;
				expect(invoice.status).toBe("OPEN");
				await created(`/invoices/${invoice.id}/pay`, {
					payment_method_id: methodId,
				});
				await app.waitFor(
					() => febInvoiceRow(subscription.id),
					(row) => row.last_failure_code === "insufficient_funds",
				);
				await advanceTo(clock.id, "2030-02-03T00:00:00Z");
				const row = await febInvoiceRow(subscription.id);
				return {
					clockId: clock.id,
					subscriptionId: subscription.id,
					attemptsBefore: row.attempt_count,
				};
			})();
			return overdueRun;
		};

		it("a failed renewal leaves the subscription PAST_DUE with the February invoice OPEN and retrying", async () => {
			const { subscriptionId, attemptsBefore } = await overdue();

			expect((await getSubscription(subscriptionId)).status).toBe("PAST_DUE");
			expect(attemptsBefore).toBeGreaterThanOrEqual(2);
			expect((await febInvoiceRow(subscriptionId)).status).toBe("OPEN");
		}, 240_000);

		it("a PAST_DUE subscription accepts a cancel at period end, keeps the overdue invoice OPEN, keeps retrying and ends CANCELED at the period end with no new invoice", async () => {
			const { clockId, subscriptionId, attemptsBefore } = await overdue();

			const scheduled = await app.request<Subscription>(
				"POST",
				`/subscriptions/${subscriptionId}/cancel`,
				{ cancel_at_period_end: true },
			);
			expect(scheduled.status, JSON.stringify(scheduled.json)).toBe(200);
			expect(scheduled.json).toMatchObject({
				status: "PAST_DUE",
				cancel_at_period_end: true,
			});

			await advanceTo(clockId, "2030-02-10T00:00:00Z");
			expect(await getSubscription(subscriptionId)).toMatchObject({
				status: "PAST_DUE",
				cancel_at_period_end: true,
			});
			const retrying = await febInvoiceRow(subscriptionId);
			expect(retrying.status).toBe("OPEN");
			expect(retrying.attempt_count).toBeGreaterThan(attemptsBefore);

			await advanceTo(clockId, "2030-03-01T00:00:30Z");
			expect(await getSubscription(subscriptionId)).toMatchObject({
				status: "CANCELED",
				ended_at: unix("2030-03-01T00:00:00Z"),
			});
			const invoices = await invoicesFor(subscriptionId);
			expect(invoices).toHaveLength(2);
			expect(
				invoices.some(
					(row) => row.period.start === unix("2030-03-01T00:00:00Z"),
				),
			).toBe(false);
		}, 240_000);
	},
);
