import {
	BillingInterval,
	CollectionMethod,
	Currency,
	Model,
	Price,
	Product,
	UsageAggregation,
} from "@senly/shared";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import * as jobs from "@/core/queue/queues/jobs";
import type { JsonValue } from "@/core/schemas";
import type {
	CustomerResponse,
	TestClockApp,
} from "@/test-support/test-clock-harness";
import {
	createTestClockApp,
	testClockUnavailable,
} from "@/test-support/test-clock-harness";

import { createMeteringKit, type MeteringSeeds } from "./kit";

const unavailable = testClockUnavailable();
const START = new Date("2030-01-01T00:00:00Z");
const RENEWAL = new Date("2030-02-01T01:00:01Z");

type ErrorBody = { error: { code: string; type: string; message: string } };
type MeterEvent = { id: string };
type Thresholds = { amount_gte: number } | null;
type Subscription = {
	id: string;
	items: { id: string; price: { id: string } }[];
	billing_thresholds: Thresholds;
};
type SubscriptionCreateBody = {
	customer_id: string;
	payment_method_id?: string;
	items: { price_id: string; quantity: number }[];
	collection_method: CollectionMethod;
	days_until_due?: number;
	trial_period_days?: number;
	billing_thresholds?: { amount_gte: number };
};
type MeteredPrice = { id: string; billing_thresholds: Thresholds };
type InvoiceRow = {
	id: string;
	billing_reason: string;
	status: string;
	subtotal: number;
	total: number;
	period_start: Date;
	period_end: Date;
};
type LineRow = {
	invoice_id: string;
	description: string;
	amount: number;
	quantity: number;
	meter_id: string | null;
	metadata: Record<string, JsonValue> | null;
};

describe.skipIf(unavailable !== null)(
	"usage thresholds that bill early (real PostgreSQL + Redis + worker)",
	() => {
		let app: TestClockApp;
		let seeds: MeteringSeeds;
		let phone = 254709100000;

		beforeAll(async () => {
			app = await createTestClockApp();
			seeds = createMeteringKit(app.database);
		}, 120_000);

		afterAll(async () => {
			vi.restoreAllMocks();
			await app?.teardown();
		}, 120_000);

		const created = async <T>(
			path: string,
			body: Parameters<TestClockApp["request"]>[2],
		): Promise<T> => {
			const result = await app.request<T>("POST", path, body);
			expect([200, 201], `${path}: ${JSON.stringify(result.json)}`).toContain(
				result.status,
			);
			return result.json;
		};

		const proPrice = async () => {
			const product = await created<{ id: string }>("/products", {
				name: `Pro ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			return created<{ id: string }>("/prices", {
				product_id: product.id,
				unit_amount: 1500,
				currency: Currency.KES,
				type: Price.RECURRING,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			});
		};

		const setup = async (
			options: {
				threshold?: number;
				trialDays?: number;
				status?: "PAST_DUE" | "UNPAID";
				perUnit?: number;
				packageSize?: number;
				volume?: boolean;
				thresholdAt?: "subscription" | "price";
			} = {},
		) => {
			const clock = await app.clock(
				`threshold ${crypto.randomUUID().slice(0, 6)}`,
				START,
			);
			phone += 1;
			const externalId = `thr_${crypto.randomUUID().slice(0, 8)}`;
			const customer = await created<CustomerResponse>("/customers", {
				email: `${externalId}@example.com`,
				first_name: "Njeri",
				phone_number: `+${phone}`,
				external_id: externalId,
				test_clock_id: clock.id,
			});
			const meter = await seeds.seedMeter();
			const meteredProduct = await created<{ id: string }>("/products", {
				name: `Calls ${crypto.randomUUID().slice(0, 8)}`,
				type: Product.SERVICE,
			});
			const meteredBody = {
				product_id: meteredProduct.id,
				meter_id: meter.id,
				currency: Currency.KES,
				type: Price.METERED,
				billing_interval: BillingInterval.MONTH,
				billing_interval_count: 1,
			};
			const threshold = { amount_gte: options.threshold ?? 50_000 };
			let metered: MeteredPrice;
			if (options.volume) {
				metered = await created<MeteredPrice>("/prices", {
					...meteredBody,
					pricing_model: Model.VOLUME,
					usage_aggregation: UsageAggregation.SUM,
				});
				await created(`/prices/${metered.id}/tiers`, {
					tiers: [
						{ up_to: 100, unit_amount: 100 },
						{ up_to: null, unit_amount: 50 },
					],
				});
			} else {
				metered = await created<MeteredPrice>("/prices", {
					...meteredBody,
					...(options.packageSize
						? {
								pricing_model: Model.PACKAGE,
								transform_quantity: {
									divide_by: options.packageSize,
									round: "NEAREST",
								},
							}
						: {
								pricing_model: Model.PER_UNIT,
								usage_aggregation: UsageAggregation.SUM,
							}),
					unit_amount: options.perUnit ?? 5,
					...(options.thresholdAt === "price" && {
						billing_thresholds: threshold,
					}),
				});
			}
			const pro = await proPrice();
			const method = options.status
				? await created<{ id: string }>("/payment_methods", {
						customer_id: customer.id,
						phone_number: `+${phone}`,
					})
				: null;
			const subscriptionBody: SubscriptionCreateBody = {
				customer_id: customer.id,
				items: [
					{ price_id: pro.id, quantity: 1 },
					{ price_id: metered.id, quantity: 1 },
				],
				collection_method: options.status
					? CollectionMethod.CHARGE_AUTOMATICALLY
					: CollectionMethod.SEND_INVOICE,
			};
			if (method) subscriptionBody.payment_method_id = method.id;
			if (!options.status) subscriptionBody.days_until_due = 30;
			if (options.trialDays) {
				subscriptionBody.trial_period_days = options.trialDays;
			}
			if (options.thresholdAt === "subscription") {
				subscriptionBody.billing_thresholds = threshold;
			}
			const subscription = await created<Subscription>(
				"/subscriptions",
				subscriptionBody,
			);
			if (!options.trialDays) {
				await app.database.pool.query(
					"update subscriptions set status = $2 where id = $1",
					[stripPrefix(subscription.id), "ACTIVE"],
				);
			}
			const patched = options.thresholdAt
				? null
				: await app.request<ErrorBody>(
						"PUT",
						`/subscriptions/${subscription.id}`,
						{ billing_thresholds: threshold },
					);
			if (patched && !options.volume) {
				expect(patched.status, JSON.stringify(patched.json)).toBe(200);
			}
			if (options.status) {
				await app.database.pool.query(
					"update subscriptions set status = $2 where id = $1",
					[stripPrefix(subscription.id), options.status],
				);
			}
			return {
				thresholdAnswer: patched,
				clock,
				customer: { id: customer.id, externalId },
				meter,
				metered,
				subscription,
			};
		};

		type Scenario = Awaited<ReturnType<typeof setup>>;

		const send = (
			scenario: Scenario,
			quantity: number,
			extra: { idempotency_key?: string; timestamp?: string } = {},
		) =>
			app.request<MeterEvent & ErrorBody>("POST", "/meter_events", {
				external_customer_id: scenario.customer.externalId,
				event_name: scenario.meter.event_name,
				properties: { quantity },
				idempotency_key: extra.idempotency_key ?? `thr-${uuidv7()}`,
				...(extra.timestamp && { timestamp: extra.timestamp }),
			});

		const accepted = async (scenario: Scenario, quantity: number) => {
			const sent = await send(scenario, quantity);
			expect(sent.status, JSON.stringify(sent.json)).toBe(201);
			return sent.json;
		};

		const invoicesOf = async (scenario: Scenario) => {
			const { rows } = await app.database.pool.query<InvoiceRow>(
				"select id, billing_reason, status, subtotal, total, period_start, period_end from invoices where subscription_id = $1 order by created_at, id",
				[stripPrefix(scenario.subscription.id)],
			);
			return rows.map((row) => ({
				...row,
				subtotal: Number(row.subtotal),
				total: Number(row.total),
			}));
		};

		const thresholdInvoices = async (scenario: Scenario) =>
			(await invoicesOf(scenario)).filter(
				(invoice) =>
					invoice.billing_reason === "THRESHOLD" && invoice.status !== "VOID",
			);

		const renewalInvoices = async (scenario: Scenario) =>
			(await invoicesOf(scenario)).filter(
				(invoice) =>
					invoice.billing_reason === null &&
					invoice.period_start !== null &&
					invoice.period_start >= new Date("2030-02-01T00:00:00Z"),
			);

		const linesOf = async (invoiceId: string) => {
			const { rows } = await app.database.pool.query<LineRow>(
				"select invoice_id, description, amount, quantity, meter_id, metadata from invoice_line_items where invoice_id = $1 order by id",
				[stripPrefix(invoiceId)],
			);
			return rows.map((row) => ({
				...row,
				amount: Number(row.amount),
				quantity: Number(row.quantity),
			}));
		};

		const usageAmount = async (invoiceId: string) =>
			(await linesOf(invoiceId))
				.filter((line) => line.meter_id !== null)
				.reduce((sum, line) => sum + line.amount, 0);

		const until = <T>(
			read: () => Promise<T>,
			done: (value: T) => boolean,
			timeout = 60_000,
		) =>
			vi.waitFor(
				async () => {
					const value = await read();
					if (!done(value)) {
						throw new Error(
							`Still waiting; last value: ${JSON.stringify(value)}`,
						);
					}
					return value;
				},
				{ timeout, interval: 250 },
			);

		const waitThresholdInvoices = (scenario: Scenario, count: number) =>
			until(
				() => thresholdInvoices(scenario),
				(rows) => rows.length >= count,
			);

		const renew = async (scenario: Scenario) => {
			await app.advance(scenario.clock.id, RENEWAL);
			return until(
				() => renewalInvoices(scenario),
				(rows) => rows.length >= 1,
			);
		};

		const thresholdJobsPending = async (scenario: Scenario) => {
			const queues = await app.senly.$queues;
			const jobs = await queues?.subscription.getJobs([
				"active",
				"waiting",
				"delayed",
			]);
			return (jobs ?? []).filter(
				(job) =>
					job.name === "subscription:threshold_check" &&
					job.data?.data?.subscription_id ===
						stripPrefix(scenario.subscription.id),
			).length;
		};

		const thresholdJobsDone = (scenario: Scenario) =>
			until(
				() => thresholdJobsPending(scenario),
				(pending) => pending === 0,
			);

		const usageBilled = async (scenario: Scenario) => {
			let total = 0;
			for (const invoice of await invoicesOf(scenario)) {
				if (invoice.status === "VOID") continue;
				total += await usageAmount(invoice.id);
			}
			return total;
		};

		it("10,000 calls make one threshold invoice of KES 50,000 and 2,000 more make a renewal of KES 11,500", async () => {
			const scenario = await setup();

			await accepted(scenario, 10_000);
			const early = await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 2_000);
			await thresholdJobsDone(scenario);
			const renewals = await renew(scenario);

			expect(await thresholdInvoices(scenario)).toHaveLength(1);
			expect(early[0]?.total).toBe(50_000);
			expect(renewals).toHaveLength(1);
			const renewal = renewals[0];
			if (!renewal) throw new Error("No renewal invoice");
			expect(renewal.subtotal).toBe(11_500);
			expect(await usageAmount(renewal.id)).toBe(10_000);
		}, 240_000);

		it("nearest package rounding reaches the threshold at 150 calls and bills no extra package at 220", async () => {
			const scenario = await setup({
				packageSize: 100,
				perUnit: 10_000,
				threshold: 15_000,
				thresholdAt: "price",
			});
			await accepted(scenario, 120);
			await thresholdJobsDone(scenario);
			expect(await thresholdInvoices(scenario)).toHaveLength(0);

			await accepted(scenario, 30);
			const early = await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			expect(early).toMatchObject([{ subtotal: 20_000 }]);

			await accepted(scenario, 70);
			await thresholdJobsDone(scenario);
			const [renewal] = await renew(scenario);
			expect(await usageAmount(renewal!.id)).toBe(0);
			expect(await usageBilled(scenario)).toBe(20_000);
		}, 240_000);

		it("50 events in one second that cross the threshold make one threshold invoice and the period bills KES 60,000 of usage", async () => {
			const scenario = await setup();

			const sent = await Promise.all(
				Array.from({ length: 50 }, () => send(scenario, 240)),
			);
			await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			await renew(scenario);

			expect(sent.map((result) => result.status)).toEqual(
				Array.from({ length: 50 }, () => 201),
			);
			expect(await thresholdInvoices(scenario)).toHaveLength(1);
			expect(await usageBilled(scenario)).toBe(60_000);
		}, 240_000);

		it("25,000 calls in one period make two threshold invoices of KES 50,000 and KES 25,000 of usage on the renewal", async () => {
			const scenario = await setup();

			await accepted(scenario, 10_000);
			await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 10_000);
			await waitThresholdInvoices(scenario, 2);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 5_000);
			await thresholdJobsDone(scenario);
			const [renewal] = await renew(scenario);

			const early = await thresholdInvoices(scenario);
			expect(early.map((invoice) => invoice.total)).toEqual([50_000, 50_000]);
			if (!renewal) throw new Error("No renewal invoice");
			expect(await usageAmount(renewal.id)).toBe(25_000);
		}, 240_000);

		it("with 2,000 free calls in meter credits the threshold invoice appears at 12,000 calls, not at 10,000", async () => {
			const scenario = await setup();
			await app.context.internalAdapter.insertCustomerMeterCredit({
				customer_id: scenario.customer.id,
				meter_id: scenario.meter.id,
				amount: 2_000,
				expires_in_days: 90,
			});

			await accepted(scenario, 10_000);
			await thresholdJobsDone(scenario);
			const atTenThousand = await thresholdInvoices(scenario);
			await accepted(scenario, 2_000);
			await waitThresholdInvoices(scenario, 1);

			expect(atTenThousand).toHaveLength(0);
			expect(await thresholdInvoices(scenario)).toHaveLength(1);
		}, 240_000);

		it("voiding the threshold invoice makes the renewal bill all 12,000 calls, KES 60,000, once", async () => {
			const scenario = await setup();
			await accepted(scenario, 10_000);
			const [early] = await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 2_000);
			await thresholdJobsDone(scenario);
			if (!early) throw new Error("No threshold invoice");

			const voided = await app.request(
				"POST",
				`/invoices/in_${early.id}/void`,
				{},
			);
			expect(voided.status, JSON.stringify(voided.json)).toBe(200);
			const [renewal] = await renew(scenario);

			if (!renewal) throw new Error("No renewal invoice");
			expect(await usageAmount(renewal.id)).toBe(60_000);
			expect(await usageBilled(scenario)).toBe(60_000);
		}, 240_000);

		it("cancelling an event a threshold invoice already billed is refused with 409 METER_EVENT_PERIOD_INVOICED", async () => {
			const scenario = await setup();
			const event = await accepted(scenario, 10_000);
			await waitThresholdInvoices(scenario, 1);

			const canceled = await app.request<ErrorBody>(
				"POST",
				`/meter_events/${event.id}/cancel`,
				{},
			);

			expect(canceled.status, JSON.stringify(canceled.json)).toBe(409);
			expect(canceled.json.error.code).toBe("METER_EVENT_PERIOD_INVOICED");
		}, 240_000);

		it("when the threshold job is lost the renewal bills the full KES 60,000 once", async () => {
			const scenario = await setup();
			let enqueueAttempts = 0;
			const lost = vi
				.spyOn(jobs, "enqueueSubscriptionThresholdCheck")
				.mockRejectedValue(new Error("queue unavailable"));
			try {
				await accepted(scenario, 10_000);
				await accepted(scenario, 2_000);
			} finally {
				enqueueAttempts = lost.mock.calls.length;
				lost.mockRestore();
			}
			const [renewal] = await renew(scenario);

			expect(enqueueAttempts).toBeGreaterThan(0);
			expect(await thresholdInvoices(scenario)).toHaveLength(0);
			if (!renewal) throw new Error("No renewal invoice");
			expect(await usageAmount(renewal.id)).toBe(60_000);
			expect(await usageBilled(scenario)).toBe(60_000);
		}, 240_000);

		it("a threshold on a volume price is refused with 400 BILLING_THRESHOLDS_NOT_SUPPORTED, so no threshold invoice bills more than the period is worth", async () => {
			const scenario = await setup({ threshold: 8_000, volume: true });

			await accepted(scenario, 80);
			await accepted(scenario, 30);
			await thresholdJobsDone(scenario);

			expect(scenario.thresholdAnswer?.status).toBe(400);
			expect(scenario.thresholdAnswer?.json.error.code).toBe(
				"BILLING_THRESHOLDS_NOT_SUPPORTED",
			);
			expect(await thresholdInvoices(scenario)).toHaveLength(0);
		}, 240_000);

		it("a trialing subscription that crosses the threshold gets no threshold invoice", async () => {
			const scenario = await setup({ trialDays: 14 });

			await accepted(scenario, 12_000);
			await thresholdJobsDone(scenario);

			expect(await thresholdInvoices(scenario)).toHaveLength(0);
		}, 240_000);

		it.for(["subscription", "price"] as const)(
			"a %s created with a KES 500 threshold stores and returns it, and 120 calls make one threshold invoice of KES 600",
			async (thresholdAt) => {
				const scenario = await setup({ threshold: 500, thresholdAt });
				const [table, id, returned] =
					thresholdAt === "subscription"
						? [
								"subscriptions",
								scenario.subscription.id,
								scenario.subscription.billing_thresholds,
							]
						: [
								"prices",
								scenario.metered.id,
								scenario.metered.billing_thresholds,
							];
				const { rows } = await app.database.pool.query<{
					amount_gte: number | null;
				}>(
					`select billing_threshold_amount_gte as amount_gte from ${table} where id = $1`,
					[stripPrefix(id)],
				);

				await accepted(scenario, 120);
				await waitThresholdInvoices(scenario, 1);
				await thresholdJobsDone(scenario);

				expect(returned).toEqual({ amount_gte: 500 });
				expect(rows[0]?.amount_gte).toBe(500);
				const early = await thresholdInvoices(scenario);
				expect(early.map((invoice) => invoice.total)).toEqual([600]);
			},
			{ timeout: 240_000 },
		);

		it("a PAST_DUE subscription that crosses the threshold gets one threshold invoice of KES 50,000 and one prompt, an UNPAID one gets one DRAFT invoice and no prompt", async () => {
			const promptsFor = async (invoiceId: string) => {
				const { rows } = await app.database.pool.query<{ total: number }>(
					"select count(*)::int as total from payment_intents where invoice_id = $1",
					[stripPrefix(invoiceId)],
				);
				return rows[0]?.total;
			};
			const pastDue = await setup({ status: "PAST_DUE" });
			const unpaid = await setup({ status: "UNPAID" });

			await accepted(pastDue, 10_000);
			await accepted(unpaid, 10_000);
			await thresholdJobsDone(pastDue);
			await thresholdJobsDone(unpaid);

			const pastDueInvoices = await invoicesOf(pastDue);
			const early = pastDueInvoices.filter(
				(invoice) => invoice.billing_reason === "THRESHOLD",
			);
			expect(early).toHaveLength(1);
			expect(early[0]?.total).toBe(50_000);
			expect(
				await app.waitFor(
					() => promptsFor(early[0]?.id ?? ""),
					(count) => (count ?? 0) >= 1,
				),
			).toBe(1);
			const unpaidEarly = (await invoicesOf(unpaid)).filter(
				(invoice) => invoice.billing_reason === "THRESHOLD",
			);
			expect(unpaidEarly).toHaveLength(1);
			expect(unpaidEarly[0]?.status).toBe("DRAFT");
			expect(await promptsFor(unpaidEarly[0]?.id ?? "")).toBe(0);

			await app.advance(unpaid.clock.id, new Date("2030-01-01T02:00:00Z"));
			const unpaidLater = (await invoicesOf(unpaid)).filter(
				(invoice) => invoice.billing_reason === "THRESHOLD",
			);
			expect(unpaidLater.map((invoice) => invoice.status)).toEqual(["DRAFT"]);
			expect(await promptsFor(unpaidEarly[0]?.id ?? "")).toBe(0);
		}, 240_000);

		it("an UNPAID subscription with 25,000 calls gets two DRAFT threshold invoices of KES 50,000 and a renewal with KES 25,000 of usage, billing each call once", async () => {
			const scenario = await setup({ status: "UNPAID" });

			await accepted(scenario, 10_000);
			await waitThresholdInvoices(scenario, 1);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 10_000);
			await waitThresholdInvoices(scenario, 2);
			await thresholdJobsDone(scenario);
			await accepted(scenario, 5_000);
			await thresholdJobsDone(scenario);
			const [renewal] = await renew(scenario);

			const early = await thresholdInvoices(scenario);
			expect(early.map((invoice) => [invoice.status, invoice.total])).toEqual([
				["DRAFT", 50_000],
				["DRAFT", 50_000],
			]);
			if (!renewal) throw new Error("No renewal invoice");
			expect(await usageAmount(renewal.id)).toBe(25_000);
			expect(await usageBilled(scenario)).toBe(125_000);
		}, 240_000);

		describe("a threshold the billed prices cannot support", () => {
			const refusedMeteredPrice = async (refusal: "VOLUME" | "MIN") => {
				const meter = await seeds.seedMeter(
					refusal === "MIN" ? UsageAggregation.MIN : UsageAggregation.SUM,
				);
				const product = await created<{ id: string }>("/products", {
					name: `Calls ${crypto.randomUUID().slice(0, 8)}`,
					type: Product.SERVICE,
				});
				return {
					product,
					body: {
						product_id: product.id,
						meter_id: meter.id,
						currency: Currency.KES,
						type: Price.METERED,
						billing_interval: BillingInterval.MONTH,
						billing_interval_count: 1,
						...(refusal === "VOLUME"
							? {
									pricing_model: Model.VOLUME,
									usage_aggregation: UsageAggregation.SUM,
								}
							: {
									pricing_model: Model.PER_UNIT,
									unit_amount: 5,
									usage_aggregation: UsageAggregation.MIN,
								}),
					},
				};
			};

			const countRows = async (sql: string, id: string) => {
				const { rows } = await app.database.pool.query<{ total: number }>(sql, [
					stripPrefix(id),
				]);
				return rows[0]?.total;
			};

			it.for(["VOLUME", "MIN"] as const)(
				"POST /prices with a KES 500 threshold on a %s metered price is refused with 400 BILLING_THRESHOLDS_NOT_SUPPORTED and stores no price",
				async (refusal) => {
					const { product, body } = await refusedMeteredPrice(refusal);

					const answer = await app.request<ErrorBody>("POST", "/prices", {
						...body,
						billing_thresholds: { amount_gte: 500 },
					});

					expect(answer.status, JSON.stringify(answer.json)).toBe(400);
					expect(answer.json.error.code).toBe(
						"BILLING_THRESHOLDS_NOT_SUPPORTED",
					);
					expect(
						await countRows(
							"select count(*)::int as total from prices where product_id = $1",
							product.id,
						),
					).toBe(0);
				},
				{ timeout: 120_000 },
			);

			it.for(["VOLUME", "MIN"] as const)(
				"POST /subscriptions with a KES 500 threshold on a %s metered price is refused with 400 BILLING_THRESHOLDS_NOT_SUPPORTED and stores no subscription",
				async (refusal) => {
					const { body } = await refusedMeteredPrice(refusal);
					const price = await created<{ id: string }>("/prices", body);
					if (refusal === "VOLUME") {
						await created(`/prices/${price.id}/tiers`, {
							tiers: [
								{ up_to: 100, unit_amount: 100 },
								{ up_to: null, unit_amount: 50 },
							],
						});
					}
					const clock = await app.clock(
						`refused ${crypto.randomUUID().slice(0, 6)}`,
						START,
					);
					phone += 1;
					const externalId = `thr_${crypto.randomUUID().slice(0, 8)}`;
					const customer = await created<CustomerResponse>("/customers", {
						email: `${externalId}@example.com`,
						first_name: "Njeri",
						phone_number: `+${phone}`,
						external_id: externalId,
						test_clock_id: clock.id,
					});

					const answer = await app.request<ErrorBody>(
						"POST",
						"/subscriptions",
						{
							customer_id: customer.id,
							items: [{ price_id: price.id, quantity: 1 }],
							collection_method: CollectionMethod.SEND_INVOICE,
							days_until_due: 30,
							billing_thresholds: { amount_gte: 500 },
						},
					);

					expect(answer.status, JSON.stringify(answer.json)).toBe(400);
					expect(answer.json.error.code).toBe(
						"BILLING_THRESHOLDS_NOT_SUPPORTED",
					);
					expect(
						await countRows(
							"select count(*)::int as total from subscriptions where customer_id = $1",
							customer.id,
						),
					).toBe(0);
				},
				{ timeout: 120_000 },
			);
		});
	},
);
