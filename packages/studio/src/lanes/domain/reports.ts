import type * as z from "zod";

import {
	type DomainReports,
	type ReportPeriod,
	type ReportsQuery,
	sdkChurnReportSchema,
	sdkMrrReportSchema,
	sdkRevenueReportSchema,
} from "./contract";
import { StudioDomainError, toDomainError } from "./errors";
import type { DomainWriteCallables } from "./write";

const isoFromUnix = (seconds: number): string =>
	new Date(seconds * 1000).toISOString();

const reportsOf = (
	api: DomainWriteCallables,
): NonNullable<DomainWriteCallables["reports"]> => {
	if (api.reports === undefined) {
		throw new StudioDomainError(
			"reports_unavailable",
			"This app's @senly/core has no reports. Upgrade @senly/core to see MRR, churn and revenue.",
		);
	}
	return api.reports;
};

const reportFrom = <S extends z.ZodType>(
	schema: S,
	value: unknown,
	name: string,
): z.infer<S> => {
	const parsed = schema.safeParse(value);
	if (!parsed.success) {
		throw new StudioDomainError(
			"domain_unavailable",
			`the instance answered the ${name} request with something that is not a ${name}.`,
		);
	}
	return parsed.data;
};

export const readReports = async (
	api: DomainWriteCallables,
	query: ReportsQuery,
	nowSeconds: number,
): Promise<DomainReports> => {
	const reports = reportsOf(api);
	const context = { query: { ...query, end: query.end ?? nowSeconds } };
	let answers: unknown[];
	try {
		answers = await Promise.all([
			reports.mrr(context),
			reports.churn(context),
			reports.revenue(context),
		]);
	} catch (error) {
		throw toDomainError(error);
	}
	const mrr = reportFrom(sdkMrrReportSchema, answers[0], "MRR report");
	const churn = reportFrom(sdkChurnReportSchema, answers[1], "churn report");
	const revenue = reportFrom(
		sdkRevenueReportSchema,
		answers[2],
		"revenue report",
	);
	const churnByStart = new Map(
		churn.data.map((period) => [period.period_start, period]),
	);
	const revenueByStart = new Map(
		revenue.data.map((period) => [period.period_start, period]),
	);
	const periods: ReportPeriod[] = [];
	for (const period of mrr.data) {
		const churned = churnByStart.get(period.period_start);
		const earned = revenueByStart.get(period.period_start);
		if (churned === undefined || earned === undefined) break;
		periods.push({
			periodStart: isoFromUnix(period.period_start),
			periodEnd: isoFromUnix(period.period_end),
			mrr: period.mrr,
			arr: period.arr,
			startingMrr: period.starting_mrr,
			newMrr: period.new_mrr,
			expansionMrr: period.expansion_mrr,
			contractionMrr: period.contraction_mrr,
			churnedMrr: period.churned_mrr,
			netNewMrr: period.net_new_mrr,
			activeCustomers: period.active_customers,
			newCustomers: period.new_customers,
			customersAtStart: churned.customers_at_start,
			churnedCustomers: churned.churned_customers,
			customerChurnRate: churned.customer_churn_rate,
			mrrChurnRate: churned.mrr_churn_rate,
			netMrrChurnRate: churned.net_mrr_churn_rate,
			paymentsCollected: earned.payments_collected,
			refunded: earned.refunded,
			netRevenue: earned.net_revenue,
			vatCollected: earned.vat_collected,
			invoiced: earned.invoiced,
			uncollectible: earned.uncollectible,
		});
	}
	if (
		periods.length !== mrr.data.length ||
		periods.length !== churn.data.length ||
		periods.length !== revenue.data.length
	) {
		throw new StudioDomainError(
			"domain_unavailable",
			"the instance answered the MRR, churn and revenue reports with different periods.",
		);
	}

	return {
		currency: mrr.currency,
		interval: mrr.interval,
		start: isoFromUnix(mrr.start),
		end: isoFromUnix(mrr.end),
		periods,
	};
};
