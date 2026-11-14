import {
	churnReportPeriodSchema,
	mrrReportPeriodSchema,
	revenueReportPeriodSchema,
} from "@/core/schemas";

export const REPORT_CSV_COLUMNS = {
	mrr: Object.keys(mrrReportPeriodSchema.shape),
	churn: Object.keys(churnReportPeriodSchema.shape),
	revenue: Object.keys(revenueReportPeriodSchema.shape),
} as const;

export const reportCsv = (
	columns: readonly string[],
	rows: ReadonlyArray<Record<string, number>>,
): string =>
	[
		columns.join(","),
		...rows.map((row) => columns.map((column) => row[column]).join(",")),
	]
		.map((line) => `${line}\r\n`)
		.join("");
