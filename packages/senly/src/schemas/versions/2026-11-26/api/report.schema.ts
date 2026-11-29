import * as z from "zod";

const TimestampSchema = z.coerce.number().int().nonnegative();
const AmountSchema = z.number().int();
const RateSchema = z.number().min(0);
const ReportIntervalSchema = z.enum(["day", "week", "month"]);
const CurrencyCodeSchema = z.string().regex(/^[A-Z]{3}$/);

export const reportRequestSchema = z
	.object({
		start: TimestampSchema.optional().describe(
			"Unix time the first period starts. Defaults to 12 months, 12 weeks or 30 days before end.",
		),
		end: TimestampSchema.optional().describe(
			"Unix time the last period ends. Defaults to now.",
		),
		interval: ReportIntervalSchema.default("month").describe(
			"Length of each period. A report holds at most 366 periods. A day is 86,400 seconds and a week is 604,800 seconds, counted from start. They do not follow UTC days or Monday weeks, so a report that starts at 10:00 gives day periods from 10:00 to 10:00. A month starts on the day and time of start.",
		),
		currency: CurrencyCodeSchema.optional().describe(
			"Optional 3-letter uppercase ISO currency code to limit rows to a single currency.",
		),
	})
	.refine(
		(data) =>
			data.start === undefined ||
			data.end === undefined ||
			data.start < data.end,
		{ message: "start must be earlier than end", path: ["start"] },
	);

const reportPeriodSchema = {
	period_start: z.number().int(),
	period_end: z.number().int(),
	currency: CurrencyCodeSchema,
};

const reportEnvelope = <T extends z.ZodType>(object: string, period: T) =>
	z.object({
		object: z.literal(object),
		interval: ReportIntervalSchema,
		start: z.number().int(),
		end: z.number().int(),
		data: z.array(period),
	});

export const mrrReportPeriodSchema = z.object({
	...reportPeriodSchema,
	mrr: AmountSchema,
	arr: AmountSchema,
	starting_mrr: AmountSchema,
	new_mrr: AmountSchema,
	expansion_mrr: AmountSchema,
	contraction_mrr: AmountSchema,
	churned_mrr: AmountSchema,
	net_new_mrr: AmountSchema,
	active_customers: z.number().int(),
	new_customers: z.number().int(),
});

export const mrrReportResponseSchema = reportEnvelope(
	"mrr_report",
	mrrReportPeriodSchema,
);

export const churnReportPeriodSchema = z.object({
	...reportPeriodSchema,
	customers_at_start: z.number().int(),
	churned_customers: z.number().int(),
	customer_churn_rate: RateSchema,
	starting_mrr: AmountSchema,
	churned_mrr: AmountSchema,
	contraction_mrr: AmountSchema,
	expansion_mrr: AmountSchema,
	mrr_churn_rate: RateSchema,
	net_mrr_churn_rate: z.number(),
});

export const churnReportResponseSchema = reportEnvelope(
	"churn_report",
	churnReportPeriodSchema,
);

export const revenueReportPeriodSchema = z.object({
	...reportPeriodSchema,
	payments_collected: AmountSchema,
	refunded: AmountSchema,
	net_revenue: AmountSchema,
	vat_collected: AmountSchema,
	vat_due: AmountSchema,
	vat_due_cash: AmountSchema,
	vat_due_accrual: AmountSchema,
	rounding_differences: AmountSchema,
	invoiced: AmountSchema,
	voided: AmountSchema,
	credit_notes: AmountSchema,
	net_invoiced: AmountSchema,
	uncollectible: AmountSchema,
});

export const revenueReportResponseSchema = reportEnvelope(
	"revenue_report",
	revenueReportPeriodSchema,
);

export const usageRevenueReportPeriodSchema = z.object({
	...reportPeriodSchema,
	meter_id: z.string(),
	meter_name: z.string().nullable(),
	billed_units: z.number().int(),
	billed_amount: AmountSchema,
});

export const usageRevenueReportResponseSchema = reportEnvelope(
	"usage_revenue_report",
	usageRevenueReportPeriodSchema,
);

export type ReportRequest = z.infer<typeof reportRequestSchema>;
export type MrrReportPeriod = z.infer<typeof mrrReportPeriodSchema>;
export type MrrReportResponse = z.infer<typeof mrrReportResponseSchema>;
export type ChurnReportPeriod = z.infer<typeof churnReportPeriodSchema>;
export type ChurnReportResponse = z.infer<typeof churnReportResponseSchema>;
export type RevenueReportPeriod = z.infer<typeof revenueReportPeriodSchema>;
export type RevenueReportResponse = z.infer<typeof revenueReportResponseSchema>;
export type UsageRevenueReportPeriod = z.infer<
	typeof usageRevenueReportPeriodSchema
>;
export type UsageRevenueReportResponse = z.infer<
	typeof usageRevenueReportResponseSchema
>;
