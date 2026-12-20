import { setDefaultTimeout } from "bun:test";

import { ReportRangeTooLargeError } from "@senly/errors";
import {
	CollectionMethod,
	Currency,
	Price,
	Product,
	SubscriptionStatus,
} from "@senly/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import {
	buildChurnReport,
	buildMrrReport,
	buildRevenueReport,
} from "@/core/reports/build";
import { priceCreateSchema, productCreateRequestSchema } from "@/core/schemas";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

const skip = integrationUnavailableReason();
const utc = (iso: string) => Date.parse(iso) / 1000;

type Cadence = { interval: "DAY" | "WEEK" | "MONTH" | "YEAR"; count?: number };

describe.skipIf(skip !== null)(
	"MRR and churn reports over real subscription invoices (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;

		beforeAll(async () => {
			kit = await createTestDatabase();
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		let seq = 0;
		const next = () => {
			seq += 1;
			return String(seq);
		};

		const seedPrice = async (unitAmount: number, cadence: Cadence) => {
			const product = await kit.internalAdapter.createProduct(
				productCreateRequestSchema.parse({
					name: `Plan ${next()}`,
					type: Product.SERVICE,
				}),
			);
			return kit.internalAdapter.createPrice(
				priceCreateSchema.parse({
					product_id: product.id,
					unit_amount: unitAmount,
					currency: Currency.KES,
					type: Price.RECURRING,
					billing_interval: cadence.interval,
					billing_interval_count: cadence.count ?? 1,
				}),
			);
		};

		const seedCustomer = () => {
			const key = next();
			return kit.internalAdapter.createCustomer({
				email: `mrr-${key}@example.com`,
				first_name: "Wanjiru",
				phone_number: `+2547${key.padStart(8, "0")}`,
			});
		};

		const backdate = (
			subscriptionId: string,
			since: string,
			endedAt?: string,
		) =>
			kit.unguardedQuery(
				["subscriptions"],
				`update subscriptions set created_at = $2, updated_at = $2,
				   current_period_start = $2, billing_cycle_anchor = $2,
				   status = $3, ended_at = $4
				 where id = $1`,
				[
					stripPrefix(subscriptionId),
					new Date(since),
					endedAt ? SubscriptionStatus.CANCELED : SubscriptionStatus.ACTIVE,
					endedAt ? new Date(endedAt) : null,
				],
			);

		const stampInvoice = (invoiceId: string, at: string, finalized = true) =>
			kit.unguardedQuery(
				["invoices"],
				`update invoices set period_start = $2, created_at = $2,
				   finalized_at = case when $3::boolean then $2::timestamptz end
				 where id = $1`,
				[stripPrefix(invoiceId), new Date(at), finalized],
			);

		const subscribe = async (
			customerId: string,
			priceId: string,
			since: string,
			options: { endedAt?: string; finalize?: boolean } = {},
		) => {
			const subscription = await kit.internalAdapter.createSubscription({
				customer_id: customerId,
				items: [{ price_id: priceId, quantity: 1 }],
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
				cancel_at_period_end: false,
			});
			await backdate(subscription.id, since, options.endedAt);
			const { rows } = await kit.pool.query<{ id: string; status: string }>(
				"select id, status from invoices where subscription_id = $1",
				[stripPrefix(subscription.id)],
			);
			for (const invoice of rows) {
				if (options.finalize !== false && invoice.status === "DRAFT") {
					await kit.internalAdapter.finalizeInvoice(invoice.id);
				}
				await stampInvoice(invoice.id, since, options.finalize !== false);
			}
			return subscription;
		};

		const rebill = async (
			subscriptionId: string,
			customerId: string,
			price: { id: string; unit_amount: number | null },
			at: string,
		) => {
			if (price.unit_amount === null) {
				throw new Error(`price ${price.id} has no unit_amount`);
			}
			const invoice = await kit.internalAdapter.createInvoice({
				currency: "KES",
				customer_id: customerId,
				subscription_id: subscriptionId,
				collection_method: CollectionMethod.SEND_INVOICE,
				days_until_due: 7,
			});
			await kit.internalAdapter.createInvoiceItem({
				invoice_id: invoice.id,
				description: "Renewal",
				quantity: 1,
				unit_amount: price.unit_amount,
				currency: Currency.KES,
				price_id: price.id,
			});
			await kit.internalAdapter.finalizeInvoice(invoice.id);
			await stampInvoice(invoice.id, at);
		};

		const RANGE = {
			start: utc("2025-01-31T00:00:00Z"),
			end: utc("2025-04-15T00:00:00Z"),
			interval: "month" as const,
		};

		beforeEach(async () => {
			await kit.reset();
			await kit.internalAdapter.ensureInvoiceNumberSequence();
		}, 60_000);

		const seedScenario = async () => {
			const yearly12k = await seedPrice(1_200_000, { interval: "YEAR" });
			const yearly24k = await seedPrice(2_400_000, { interval: "YEAR" });
			const monthly2k = await seedPrice(200_000, { interval: "MONTH" });
			const monthly1k = await seedPrice(100_000, { interval: "MONTH" });
			const monthly3k = await seedPrice(300_000, { interval: "MONTH" });
			const monthly500 = await seedPrice(50_000, { interval: "MONTH" });
			const monthly600 = await seedPrice(60_000, { interval: "MONTH" });
			const monthly4k = await seedPrice(400_000, { interval: "MONTH" });
			const weekly100 = await seedPrice(10_000, { interval: "WEEK" });
			const daily10 = await seedPrice(1_000, { interval: "DAY" });

			const a = await seedCustomer();
			const subA = await subscribe(a.id, yearly12k.id, "2025-01-10T00:00:00Z");
			await rebill(subA.id, a.id, yearly24k, "2025-03-10T00:00:00Z");

			const b = await seedCustomer();
			const subB = await subscribe(b.id, monthly2k.id, "2025-01-05T00:00:00Z");
			await rebill(subB.id, b.id, monthly1k, "2025-02-10T00:00:00Z");

			const c = await seedCustomer();
			await subscribe(c.id, weekly100.id, "2025-02-05T00:00:00Z");

			const d = await seedCustomer();
			await subscribe(d.id, daily10.id, "2025-03-05T00:00:00Z");

			const e = await seedCustomer();
			await subscribe(e.id, monthly3k.id, "2025-01-03T00:00:00Z", {
				endedAt: "2025-03-05T00:00:00Z",
			});

			const h = await seedCustomer();
			await subscribe(h.id, monthly1k.id, "2025-01-08T00:00:00Z");
			await subscribe(h.id, monthly500.id, "2025-01-08T00:00:00Z", {
				endedAt: "2025-04-01T00:00:00Z",
			});

			const i = await seedCustomer();
			await subscribe(i.id, monthly4k.id, "2025-04-02T00:00:00Z");

			const j = await seedCustomer();
			await subscribe(j.id, monthly600.id, "2025-01-06T00:00:00Z", {
				endedAt: "2025-04-10T00:00:00Z",
			});

			const draftOnly = await seedCustomer();
			await subscribe(draftOnly.id, monthly4k.id, "2025-01-02T00:00:00Z", {
				finalize: false,
			});
			return { subA, a, monthly1k };
		};

		it("gives the same figures when most invoice lines lie outside the range", async () => {
			const { subA, a, monthly1k } = await seedScenario();
			const before = await buildMrrReport(
				kit.adapter,
				RANGE,
				utc("2025-06-01T00:00:00Z"),
			);
			for (let month = 0; month < 30; month += 1) {
				const at = new Date(Date.UTC(2022, month, 1)).toISOString();
				await rebill(subA.id, a.id, monthly1k, at);
			}

			const after = await buildMrrReport(
				kit.adapter,
				RANGE,
				utc("2025-06-01T00:00:00Z"),
			);

			expect(after.data).toEqual(before.data);
		});

		it("adds new, expansion, contraction and churned MRR up to net new MRR in every period", async () => {
			await seedScenario();

			const report = await buildMrrReport(
				kit.adapter,
				RANGE,
				utc("2025-06-01T00:00:00Z"),
			);

			expect(
				report.data.map((period) => [period.period_start, period.period_end]),
			).toEqual([
				[utc("2025-01-31T00:00:00Z"), utc("2025-02-28T00:00:00Z")],
				[utc("2025-02-28T00:00:00Z"), utc("2025-03-31T00:00:00Z")],
				[utc("2025-03-31T00:00:00Z"), utc("2025-04-15T00:00:00Z")],
			]);
			expect(report.data).toMatchObject([
				{
					starting_mrr: 810_000,
					mrr: 753_333,
					arr: 753_333 * 12,
					new_mrr: 43_333,
					expansion_mrr: 0,
					contraction_mrr: 100_000,
					churned_mrr: 0,
					net_new_mrr: -56_667,
					active_customers: 6,
					new_customers: 1,
				},
				{
					starting_mrr: 753_333,
					mrr: 583_750,
					new_mrr: 30_417,
					expansion_mrr: 100_000,
					contraction_mrr: 0,
					churned_mrr: 300_000,
					net_new_mrr: -169_583,
					active_customers: 6,
					new_customers: 1,
				},
				{
					starting_mrr: 583_750,
					mrr: 873_750,
					new_mrr: 400_000,
					expansion_mrr: 0,
					contraction_mrr: 50_000,
					churned_mrr: 60_000,
					net_new_mrr: 290_000,
					active_customers: 6,
					new_customers: 1,
				},
			]);
			for (const period of report.data) {
				expect(
					period.new_mrr +
						period.expansion_mrr -
						period.contraction_mrr -
						period.churned_mrr,
				).toBe(period.net_new_mrr);
				expect(period.mrr - period.starting_mrr).toBe(period.net_new_mrr);
			}
			expect(report.data[1]!.starting_mrr).toBe(report.data[0]!.mrr);
			expect(report.data[2]!.starting_mrr).toBe(report.data[1]!.mrr);
		});

		it("counts a yearly KES 12,000 price as KES 1,000 a month and a weekly or daily price at its monthly equivalent", async () => {
			const yearly = await seedPrice(1_200_000, { interval: "YEAR" });
			const weekly = await seedPrice(10_000, { interval: "WEEK" });
			const daily = await seedPrice(1_000, { interval: "DAY" });
			const quarterly = await seedPrice(900_000, {
				interval: "MONTH",
				count: 3,
			});
			for (const price of [yearly, weekly, daily, quarterly]) {
				const customer = await seedCustomer();
				await subscribe(customer.id, price.id, "2025-02-01T00:00:00Z");
			}

			const report = await buildMrrReport(
				kit.adapter,
				{
					start: utc("2025-01-31T00:00:00Z"),
					end: utc("2025-02-28T00:00:00Z"),
					interval: "month",
				},
				utc("2025-06-01T00:00:00Z"),
			);

			expect(report.data).toHaveLength(1);
			expect(report.data[0]).toMatchObject({
				starting_mrr: 0,
				new_customers: 4,
				new_mrr: 100_000 + 43_333 + 30_417 + 300_000,
				mrr: 473_750,
			});
		});

		it("reports the same churned MRR and customers in the churn report", async () => {
			await seedScenario();

			const report = await buildChurnReport(
				kit.adapter,
				RANGE,
				utc("2025-06-01T00:00:00Z"),
			);

			expect(report.data).toMatchObject([
				{
					customers_at_start: 5,
					churned_customers: 0,
					customer_churn_rate: 0,
					starting_mrr: 810_000,
					churned_mrr: 0,
					contraction_mrr: 100_000,
					expansion_mrr: 0,
					mrr_churn_rate: 0,
				},
				{
					customers_at_start: 6,
					churned_customers: 1,
					starting_mrr: 753_333,
					churned_mrr: 300_000,
					contraction_mrr: 0,
					expansion_mrr: 100_000,
				},
				{
					customers_at_start: 6,
					churned_customers: 1,
					starting_mrr: 583_750,
					churned_mrr: 60_000,
					contraction_mrr: 50_000,
					expansion_mrr: 0,
				},
			]);
			expect(report.data[0]!.net_mrr_churn_rate).toBeCloseTo(
				100_000 / 810_000,
				10,
			);
			expect(report.data[1]!.customer_churn_rate).toBeCloseTo(1 / 6, 10);
			expect(report.data[1]!.mrr_churn_rate).toBeCloseTo(300_000 / 753_333, 10);
			expect(report.data[1]!.net_mrr_churn_rate).toBeCloseTo(
				200_000 / 753_333,
				10,
			);
			expect(report.data[2]!.net_mrr_churn_rate).toBeCloseTo(
				110_000 / 583_750,
				10,
			);
		});

		it("follows the day and week periods of a range with the same movements", async () => {
			await seedScenario();

			const daily = await buildMrrReport(
				kit.adapter,
				{
					start: utc("2025-03-03T00:00:00Z"),
					end: utc("2025-03-07T12:00:00Z"),
					interval: "day",
				},
				utc("2025-06-01T00:00:00Z"),
			);

			expect(daily.data.map((period) => period.period_end)).toEqual([
				utc("2025-03-04T00:00:00Z"),
				utc("2025-03-05T00:00:00Z"),
				utc("2025-03-06T00:00:00Z"),
				utc("2025-03-07T00:00:00Z"),
				utc("2025-03-07T12:00:00Z"),
			]);
			expect(daily.data.map((period) => period.new_mrr)).toEqual([
				0, 30_417, 0, 0, 0,
			]);
			expect(daily.data.map((period) => period.churned_mrr)).toEqual([
				0, 300_000, 0, 0, 0,
			]);

			const week = await buildMrrReport(
				kit.adapter,
				{
					start: utc("2025-03-01T00:00:00Z"),
					end: utc("2025-03-12T00:00:00Z"),
					interval: "week",
				},
				utc("2025-06-01T00:00:00Z"),
			);

			expect(week.data).toMatchObject([
				{
					period_start: utc("2025-03-01T00:00:00Z"),
					period_end: utc("2025-03-08T00:00:00Z"),
					new_mrr: 30_417,
					churned_mrr: 300_000,
					expansion_mrr: 0,
				},
				{
					period_start: utc("2025-03-08T00:00:00Z"),
					period_end: utc("2025-03-12T00:00:00Z"),
					new_mrr: 0,
					churned_mrr: 0,
					expansion_mrr: 100_000,
				},
			]);
			for (const period of [...daily.data, ...week.data]) {
				expect(
					period.new_mrr +
						period.expansion_mrr -
						period.contraction_mrr -
						period.churned_mrr,
				).toBe(period.net_new_mrr);
			}
		});

		it("accepts exactly 366 periods and refuses 367 in every report", async () => {
			await seedScenario();
			const start = utc("2025-01-01T00:00:00Z");
			const now = utc("2027-01-01T00:00:00Z");

			const atLimit = await buildMrrReport(
				kit.adapter,
				{ start, end: start + 366 * 86_400, interval: "day" },
				now,
			);
			const revenueAtLimit = await buildRevenueReport(
				kit.adapter,
				{ start, end: start + 366 * 86_400, interval: "day" },
				now,
			);

			expect(atLimit.data).toHaveLength(366);
			expect(revenueAtLimit.data).toHaveLength(366);
			for (const build of [
				buildMrrReport,
				buildChurnReport,
				buildRevenueReport,
			]) {
				await expect(
					build(
						kit.adapter,
						{ start, end: start + 367 * 86_400, interval: "day" },
						now,
					),
				).rejects.toBeInstanceOf(ReportRangeTooLargeError);
			}
			await expect(
				buildMrrReport(
					kit.adapter,
					{ start, end: utc("2036-01-01T00:00:00Z"), interval: "week" },
					now,
				),
			).rejects.toBeInstanceOf(ReportRangeTooLargeError);
		});
	},
);
