import { commonHeaders } from "@/core/api/constant";
import { requestIdMiddleware } from "@/core/api/middlewares/request-id";
import { versionMiddleware } from "@/core/api/middlewares/version";
import { openapi } from "@/core/api/utils/openapi";
import {
	errorSchema,
	internalErrorResponse,
	rateLimitResponse,
} from "@/core/api/utils/openapi-responses";
import { now } from "@/core/context/clock";
import {
	buildChurnReport,
	buildMrrReport,
	buildRevenueReport,
	buildUsageRevenueReport,
} from "@/core/reports/build";
import { REPORT_CSV_COLUMNS, reportCsv } from "@/core/reports/csv";
import type { ReportRequest } from "@/core/schemas";
import { reportRequestSchema } from "@/core/schemas";
import type { RateLimiters } from "@/core/types/redis";

import { createPaymentEndpoint } from "../..";

const reportQueryParameters = [
	{
		name: "start",
		in: "query",
		required: false,
		schema: { type: "integer" },
		description:
			"Unix time the first period starts. Defaults to 12 months, 12 weeks or 30 days before end.",
	},
	{
		name: "end",
		in: "query",
		required: false,
		schema: { type: "integer" },
		description: "Unix time the last period ends. Defaults to now.",
	},
	{
		name: "interval",
		in: "query",
		required: false,
		schema: {
			type: "string",
			enum: ["day", "week", "month"],
			default: "month",
		},
		description:
			"Length of each period. A report holds at most 366 periods. A day is 86,400 seconds and a week is 604,800 seconds, counted from start. They do not follow UTC days or Monday weeks, so a report that starts at 10:00 gives day periods from 10:00 to 10:00. A month starts on the day and time of start.",
	},
	{
		name: "currency",
		in: "query",
		required: false,
		schema: { type: "string", pattern: "^[A-Z]{3}$" },
		description:
			"Optional 3-letter uppercase ISO currency code to limit rows to a single currency.",
	},
];

const reportEndpoint =
	(input: {
		path: string;
		operationId: string;
		summary: string;
		description: string;
		component: string;
		build:
			| typeof buildMrrReport
			| typeof buildChurnReport
			| typeof buildRevenueReport
			| typeof buildUsageRevenueReport;
	}) =>
	(rateLimiter: RateLimiters) =>
		createPaymentEndpoint(
			input.path,
			{
				method: "GET",
				operationId: input.operationId,
				use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
				query: reportRequestSchema,
				metadata: {
					$Infer: { query: {} as ReportRequest },
					openapi: openapi({
						summary: input.summary,
						description: input.description,
						tags: ["Reports"],
						parameters: reportQueryParameters,
						responses: {
							"200": {
								description: `${input.summary} returned`,
								headers: { ...commonHeaders },
								content: {
									"application/json": {
										schema: {
											$ref: `#/components/schemas/${input.component}`,
										},
									},
								},
							},
							"400": {
								description:
									"start is not earlier than end, or the range holds more than 366 periods",
								headers: { ...commonHeaders },
								content: {
									"application/json": {
										schema: errorSchema(
											"invalid_request_error",
											["VALIDATION_ERROR", "REPORT_RANGE_TOO_LARGE"],
											{ includeParam: true },
										),
									},
								},
							},
							"429": rateLimitResponse,
							"500": internalErrorResponse,
						},
					}),
				},
			},
			async (ctx) =>
				ctx.json(
					await input.build(
						ctx.context.adapter,
						ctx.query,
						Math.floor(now().getTime() / 1000),
					),
					{ status: 200 },
				),
		);

export const retrieveMrrReport = reportEndpoint({
	path: "/reports/mrr",
	operationId: "retrieveMrrReport",
	summary: "Retrieve the MRR report",
	description:
		"Monthly recurring revenue at the end of each period and currency, with ARR and the new, expansion, contraction and churned MRR inside it. Amounts are minor units of each row's currency.",
	component: "MrrReport",
	build: buildMrrReport,
});

export const retrieveChurnReport = reportEndpoint({
	path: "/reports/churn",
	operationId: "retrieveChurnReport",
	summary: "Retrieve the churn report",
	description:
		"Customer churn rate and MRR churn rate for each period and currency. Rates are fractions of the customers or MRR at the period start.",
	component: "ChurnReport",
	build: buildChurnReport,
});

export const retrieveRevenueReport = reportEndpoint({
	path: "/reports/revenue",
	operationId: "retrieveRevenueReport",
	summary: "Retrieve the revenue report",
	description:
		"Payments collected, refunds, net revenue and VAT collected from the ledger for each period and currency. invoiced is the total of invoices finalized in the period, voided the uncredited total of finalized invoices voided in the period, credit_notes the credit notes issued in the period less those voided in it, net_invoiced is invoiced less voided and credit_notes, and uncollectible is the amount due of invoices marked uncollectible in the period. Amounts are minor units of each row's currency.",
	component: "RevenueReport",
	build: buildRevenueReport,
});

const reportExportEndpoint =
	(input: {
		path: string;
		operationId: string;
		summary: string;
		description: string;
		filename: string;
		columns: readonly string[];
		build:
			| typeof buildMrrReport
			| typeof buildChurnReport
			| typeof buildRevenueReport
			| typeof buildUsageRevenueReport;
	}) =>
	(rateLimiter: RateLimiters) =>
		createPaymentEndpoint(
			input.path,
			{
				method: "GET",
				operationId: input.operationId,
				use: [versionMiddleware, requestIdMiddleware, rateLimiter.read],
				query: reportRequestSchema,
				metadata: {
					$Infer: { query: {} as ReportRequest },
					openapi: openapi({
						summary: input.summary,
						description: input.description,
						tags: ["Reports"],
						parameters: reportQueryParameters,
						responses: {
							"200": {
								description: "CSV file with one row per period and currency",
								headers: { ...commonHeaders },
								content: { "text/csv": { schema: { type: "string" } } },
							},
							"400": {
								description:
									"start is not earlier than end, or the range holds more than 366 periods",
								headers: { ...commonHeaders },
								content: {
									"application/json": {
										schema: errorSchema(
											"invalid_request_error",
											["VALIDATION_ERROR", "REPORT_RANGE_TOO_LARGE"],
											{ includeParam: true },
										),
									},
								},
							},
							"429": rateLimitResponse,
							"500": internalErrorResponse,
						},
					}),
				},
			},
			async (ctx) => {
				const report = await input.build(
					ctx.context.adapter,
					ctx.query,
					Math.floor(now().getTime() / 1000),
				);
				return new Response(reportCsv(input.columns, report.data), {
					status: 200,
					headers: {
						"Content-Type": "text/csv; charset=utf-8",
						"Content-Disposition": `attachment; filename="${input.filename}"`,
					},
				});
			},
		);

export const exportMrrReport = reportExportEndpoint({
	path: "/reports/mrr/export",
	operationId: "exportMrrReport",
	summary: "Export the MRR report as CSV",
	description:
		"The MRR report as a CSV file with a header row and one row per period and currency. The columns are the fields of each row in the JSON report, in the same order. Amounts are minor units of each row's currency; times are unix seconds.",
	filename: "mrr-report.csv",
	columns: REPORT_CSV_COLUMNS.mrr,
	build: buildMrrReport,
});

export const exportChurnReport = reportExportEndpoint({
	path: "/reports/churn/export",
	operationId: "exportChurnReport",
	summary: "Export the churn report as CSV",
	description:
		"The churn report as a CSV file with a header row and one row per period and currency. The columns are the fields of each row in the JSON report, in the same order. Rates are fractions; times are unix seconds.",
	filename: "churn-report.csv",
	columns: REPORT_CSV_COLUMNS.churn,
	build: buildChurnReport,
});

export const exportRevenueReport = reportExportEndpoint({
	path: "/reports/revenue/export",
	operationId: "exportRevenueReport",
	summary: "Export the revenue report as CSV",
	description:
		"The revenue report as a CSV file with a header row and one row per period and currency. The columns are the fields of each row in the JSON report, in the same order. Amounts are minor units of each row's currency; times are unix seconds.",
	filename: "revenue-report.csv",
	columns: REPORT_CSV_COLUMNS.revenue,
	build: buildRevenueReport,
});

export const exportUsageRevenueReport = reportExportEndpoint({
	path: "/reports/usage-revenue/export",
	operationId: "exportUsageRevenueReport",
	summary: "Export the usage revenue report as CSV",
	description:
		"The usage revenue report as a CSV file with a header row and one row per period, currency and meter. The columns are the fields of each row in the JSON report, in the same order. Amounts are minor units of each row's currency; times are unix seconds.",
	filename: "usage-revenue-report.csv",
	columns: REPORT_CSV_COLUMNS.usage_revenue,
	build: buildUsageRevenueReport,
});

export const retrieveUsageRevenueReport = reportEndpoint({
	path: "/reports/usage-revenue",
	operationId: "retrieveUsageRevenueReport",
	summary: "Retrieve the usage revenue report",
	description:
		"For each period, currency and meter, the units and the amount billed on the usage lines of invoices finalized in the period, after credits. Threshold invoices and renewal invoices both count; void and draft invoices do not. Amounts are minor units of each row's currency before discounts and tax.",
	component: "UsageRevenueReport",
	build: buildUsageRevenueReport,
});
