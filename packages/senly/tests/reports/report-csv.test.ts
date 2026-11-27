import { describe, expect, it } from "vitest";

import { REPORT_CSV_COLUMNS, reportCsv } from "@/core/reports/csv";
import {
	churnReportPeriodSchema,
	mrrReportPeriodSchema,
	revenueReportPeriodSchema,
} from "@/core/schemas";

describe("report CSV columns", () => {
	it("names the revenue fields in the documented order", () => {
		expect(REPORT_CSV_COLUMNS.revenue).toEqual([
			"period_start",
			"period_end",
			"payments_collected",
			"refunded",
			"net_revenue",
			"vat_collected",
			"vat_due",
			"vat_due_cash",
			"vat_due_accrual",
			"rounding_differences",
			"invoiced",
			"voided",
			"credit_notes",
			"net_invoiced",
			"uncollectible",
		]);
	});

	it("names the MRR fields in the documented order", () => {
		expect(REPORT_CSV_COLUMNS.mrr).toEqual([
			"period_start",
			"period_end",
			"mrr",
			"arr",
			"starting_mrr",
			"new_mrr",
			"expansion_mrr",
			"contraction_mrr",
			"churned_mrr",
			"net_new_mrr",
			"active_customers",
			"new_customers",
		]);
	});

	it("names the churn fields in the documented order", () => {
		expect(REPORT_CSV_COLUMNS.churn).toEqual([
			"period_start",
			"period_end",
			"customers_at_start",
			"churned_customers",
			"customer_churn_rate",
			"starting_mrr",
			"churned_mrr",
			"contraction_mrr",
			"expansion_mrr",
			"mrr_churn_rate",
			"net_mrr_churn_rate",
		]);
	});

	it("covers every field of the JSON period", () => {
		expect(REPORT_CSV_COLUMNS.mrr).toEqual(
			Object.keys(mrrReportPeriodSchema.shape),
		);
		expect(REPORT_CSV_COLUMNS.churn).toEqual(
			Object.keys(churnReportPeriodSchema.shape),
		);
		expect(REPORT_CSV_COLUMNS.revenue).toEqual(
			Object.keys(revenueReportPeriodSchema.shape),
		);
	});
});

describe("reportCsv", () => {
	const periods = [
		{
			period_start: 1_767_225_600,
			period_end: 1_769_904_000,
			payments_collected: 150_000,
			refunded: 15_000,
			net_revenue: 116_379,
			vat_collected: 18_621,
			vat_due: 18_621,
			vat_due_cash: 18_621,
			vat_due_accrual: 0,
			rounding_differences: -40,
			invoiced: 150_000,
			voided: 0,
			credit_notes: 15_000,
			net_invoiced: 135_000,
			uncollectible: 0,
		},
		{
			period_start: 1_769_904_000,
			period_end: 1_772_323_200,
			payments_collected: 0,
			refunded: 0,
			net_revenue: 0,
			vat_collected: 0,
			vat_due: 0,
			vat_due_cash: 0,
			vat_due_accrual: 0,
			rounding_differences: 0,
			invoiced: 0,
			voided: 0,
			credit_notes: 0,
			net_invoiced: 0,
			uncollectible: 0,
		},
	];

	it("writes a header row and one row for each period", () => {
		const lines = reportCsv(REPORT_CSV_COLUMNS.revenue, periods)
			.trim()
			.split("\r\n");

		expect(lines).toEqual([
			"period_start,period_end,payments_collected,refunded,net_revenue,vat_collected,vat_due,vat_due_cash,vat_due_accrual,rounding_differences,invoiced,voided,credit_notes,net_invoiced,uncollectible",
			"1767225600,1769904000,150000,15000,116379,18621,18621,18621,0,-40,150000,0,15000,135000,0",
			"1769904000,1772323200,0,0,0,0,0,0,0,0,0,0,0,0,0",
		]);
	});

	it("writes the same number text as the JSON report for a rate", () => {
		const row: Record<string, number> = {
			...Object.fromEntries(REPORT_CSV_COLUMNS.churn.map((name) => [name, 0])),
			customer_churn_rate: 0.125,
			net_mrr_churn_rate: -0.05,
		};

		const [, line] = reportCsv(REPORT_CSV_COLUMNS.churn, [row]).split("\r\n");

		expect(line?.split(",")).toEqual(
			REPORT_CSV_COLUMNS.churn.map((name) => JSON.stringify(row[name])),
		);
	});

	it("writes only the header row for no periods", () => {
		expect(reportCsv(REPORT_CSV_COLUMNS.mrr, [])).toBe(
			`${REPORT_CSV_COLUMNS.mrr.join(",")}\r\n`,
		);
	});
});
