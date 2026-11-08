import type {
	DomainReports,
	ReportInterval,
	ReportPeriod,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import { formatRate } from "../jobs/insights";

export type PeriodRow = ReportPeriod & { id: string };

export type HeadlineStat = { label: string; value: string };

const byStart = (left: ReportPeriod, right: ReportPeriod): number =>
	Date.parse(left.periodStart) - Date.parse(right.periodStart);

export const latestPeriod = (
	reports: DomainReports,
): ReportPeriod | undefined => reports.periods.toSorted(byStart).at(-1);

export const newestFirst = (reports: DomainReports): PeriodRow[] =>
	reports.periods
		.toSorted((left, right) => byStart(right, left))
		.map((period) => ({ ...period, id: period.periodStart }));

export const hasActivity = (reports: DomainReports): boolean =>
	reports.periods.some(
		(period) =>
			period.mrr !== 0 ||
			period.startingMrr !== 0 ||
			period.churnedMrr !== 0 ||
			period.activeCustomers !== 0 ||
			period.churnedCustomers !== 0 ||
			period.paymentsCollected !== 0 ||
			period.refunded !== 0 ||
			period.invoiced !== 0 ||
			period.uncollectible !== 0,
	);

const MONTH = new Intl.DateTimeFormat("en-US", {
	month: "short",
	year: "numeric",
	timeZone: "UTC",
});

const DAY = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	year: "numeric",
	timeZone: "UTC",
});

export const periodLabel = (iso: string, interval: ReportInterval): string => {
	const at = new Date(iso);
	if (interval === "month") return MONTH.format(at);
	return interval === "week" ? `Week of ${DAY.format(at)}` : DAY.format(at);
};

export const headlineStats = (
	period: ReportPeriod,
	currency: string,
): HeadlineStat[] => [
	{ label: "MRR", value: formatMoney(period.mrr, currency) },
	{ label: "ARR", value: formatMoney(period.arr, currency) },
	{ label: "Net new MRR", value: formatMoney(period.netNewMrr, currency) },
	{ label: "Customer churn rate", value: formatRate(period.customerChurnRate) },
	{ label: "Net revenue", value: formatMoney(period.netRevenue, currency) },
	{ label: "VAT collected", value: formatMoney(period.vatCollected, currency) },
];
