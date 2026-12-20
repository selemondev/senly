import { setDefaultTimeout } from "bun:test";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { stripPrefix } from "@/core/db/utils";
import { buildUsageRevenueReport } from "@/core/reports/build";
import type { TestDatabase } from "@/test-support/pg-harness";
import {
	createTestDatabase,
	integrationUnavailableReason,
} from "@/test-support/pg-harness";

import { createMeteringKit } from "../metering/kit";

const skip = integrationUnavailableReason();
const utc = (iso: string) => Date.parse(iso) / 1000;

describe.skipIf(skip !== null)(
	"usage revenue report after meter credits (real PostgreSQL)",
	() => {
		setDefaultTimeout(120_000);
		let kit: TestDatabase;
		let seeds: ReturnType<typeof createMeteringKit>;

		beforeAll(async () => {
			kit = await createTestDatabase();
			seeds = createMeteringKit(kit);
		}, 120_000);

		afterAll(async () => {
			await kit?.teardown();
		});

		beforeEach(async () => {
			await kit.reset();
		});

		const renewalWithCredits = async (usage: number, credits: number) => {
			const meter = await seeds.seedMeter();
			const price = await seeds.seedMeteredPrice(meter.id, 100);
			const customer = await seeds.seedCustomer();
			const subscription = await seeds.subscribe(customer.id, [price.id]);
			const period = seeds.period();
			await seeds.setPeriod(subscription.id, period.start, period.end);
			if (credits > 0) {
				await kit.internalAdapter.insertCustomerMeterCredit({
					customer_id: customer.id,
					meter_id: meter.id,
					amount: credits,
				});
			}
			await seeds.recordEvent(
				customer.external_id!,
				meter.event_name,
				{ quantity: usage },
				new Date(period.end.getTime() - 3_600_000),
			);
			const { invoice } = await seeds.closePeriod(subscription.id, period);
			await kit.internalAdapter.finalizeInvoice(invoice.id);
			await kit.unguardedQuery(
				["invoices"],
				"update invoices set finalized_at = $2 where id = $1",
				[stripPrefix(invoice.id), new Date("2026-03-10T12:00:00Z")],
			);
			return { meter, invoice };
		};

		const marchReport = () =>
			buildUsageRevenueReport(
				kit.adapter,
				{
					start: utc("2026-03-01T00:00:00Z"),
					end: utc("2026-04-01T00:00:00Z"),
					interval: "month",
				},
				utc("2026-04-05T00:00:00Z"),
			);

		it("bills the units left after credits, not the units used", async () => {
			const { meter } = await renewalWithCredits(10, 4);

			const report = await marchReport();

			expect(report.data).toEqual([
				expect.objectContaining({
					meter_id: `mtr_${stripPrefix(meter.id)}`,
					billed_units: 6,
					billed_amount: 600,
				}),
			]);
		});

		it("equals the sum of the usage lines of the finalized invoice", async () => {
			const { invoice } = await renewalWithCredits(10, 4);
			const { rows } = await kit.pool.query<{ amount: string }>(
				"select coalesce(sum(amount), 0)::text as amount from invoice_line_items where invoice_id = $1 and meter_id is not null",
				[stripPrefix(invoice.id)],
			);

			const report = await marchReport();

			expect(report.data.map((row) => row.billed_amount)).toEqual([
				Number(rows[0]?.amount),
			]);
		});

		it("lists a fully credited meter with 0 billed units and 0 amount", async () => {
			await renewalWithCredits(10, 25);

			const report = await marchReport();

			expect(report.data).toEqual([
				expect.objectContaining({ billed_units: 0, billed_amount: 0 }),
			]);
		});

		it("bills the full usage when no credit exists", async () => {
			await renewalWithCredits(10, 0);

			const report = await marchReport();

			expect(report.data).toEqual([
				expect.objectContaining({ billed_units: 10, billed_amount: 1_000 }),
			]);
		});
	},
);
