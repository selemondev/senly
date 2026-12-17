import {
	churnReportPeriodSchema,
	mrrReportPeriodSchema,
	revenueReportPeriodSchema,
	usageRevenueReportPeriodSchema,
} from "@/core/schemas";

export const REPORT_CSV_COLUMNS = {
	mrr: Object.keys(mrrReportPeriodSchema.shape),
	churn: Object.keys(churnReportPeriodSchema.shape),
	revenue: Object.keys(revenueReportPeriodSchema.shape),
	usage_revenue: Object.keys(usageRevenueReportPeriodSchema.shape),
} as const;

const csvCell = (value: string | number | null | undefined): string => {
	if (value === null || value === undefined) return "";
	const text = String(value);
	return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const reportCsv = (
	columns: readonly string[],
	rows: ReadonlyArray<Record<string, string | number | null>>,
): string =>
	[
		columns.join(","),
		...rows.map((row) =>
			columns.map((column) => csvCell(row[column])).join(","),
		),
	]
		.map((line) => `${line}\r\n`)
		.join("");
