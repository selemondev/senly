import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { getRouteApi } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import { useMemo } from "react";
import type { ReactElement } from "react";

import type {
	ReportInterval,
	ReportPeriod,
} from "../../../../src/lanes/domain/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
import { formatMoney } from "../../lib/domain-format";
import { useDomainReports } from "../../lib/queries";
import { useRefresh } from "../../lib/use-refresh";
import { useDomainClient } from "../customers/client";
import { DomainErrorPanel } from "../customers/errors";
import { formatRate } from "../jobs/insights";
import {
	hasActivity,
	headlineStats,
	latestPeriod,
	newestFirst,
	periodLabel,
} from "./view";
import type { HeadlineStat, PeriodRow } from "./view";

import "../domain.css";
import "./reports.css";

const route = getRouteApi("/reports");

const COUNT = new Intl.NumberFormat("en-US");

const INTERVALS: ReadonlyArray<{ value: ReportInterval; label: string }> = [
	{ value: "month", label: "Month" },
	{ value: "week", label: "Week" },
	{ value: "day", label: "Day" },
];

const STAT_LABELS = [
	"MRR",
	"ARR",
	"Net new MRR",
	"Customer churn rate",
	"Net revenue",
	"VAT collected",
] as const;

const NO_ACTIVITY = (
	<DomainEmpty
		title="No billing activity yet"
		body="MRR and churn fill in as subscriptions start. Revenue and VAT fill in as payments arrive."
	/>
);

const moneyColumn = (
	id: string,
	header: string,
	currency: string,
	amount: (period: ReportPeriod) => number,
): DomainColumn<PeriodRow> => ({
	id,
	header,
	kind: "money",
	priority: 1,
	cell: (period) => formatMoney(amount(period), currency),
});

const periodColumns = (
	interval: ReportInterval,
	currency: string,
): ReadonlyArray<DomainColumn<PeriodRow>> => [
	{
		id: "period",
		header: "Period",
		kind: "text",
		priority: 1,
		className: "reports-rows__period",
		cell: (period) => periodLabel(period.periodStart, interval),
	},
	moneyColumn("mrr", "MRR", currency, (period) => period.mrr),
	moneyColumn("new", "New", currency, (period) => period.newMrr),
	moneyColumn(
		"expansion",
		"Expansion",
		currency,
		(period) => period.expansionMrr,
	),
	moneyColumn(
		"contraction",
		"Contraction",
		currency,
		(period) => period.contractionMrr,
	),
	moneyColumn("churned", "Churned", currency, (period) => period.churnedMrr),
	{
		id: "churn-rate",
		header: "Customer churn rate",
		kind: "count",
		priority: 1,
		cell: (period) => formatRate(period.customerChurnRate),
	},
	moneyColumn(
		"collected",
		"Collected",
		currency,
		(period) => period.paymentsCollected,
	),
	moneyColumn("refunded", "Refunded", currency, (period) => period.refunded),
	moneyColumn(
		"uncollectible",
		"Uncollectible",
		currency,
		(period) => period.uncollectible,
	),
	moneyColumn(
		"net-revenue",
		"Net revenue",
		currency,
		(period) => period.netRevenue,
	),
	moneyColumn(
		"vat",
		"VAT collected",
		currency,
		(period) => period.vatCollected,
	),
];

const Stats = ({
	stats,
}: {
	stats: ReadonlyArray<HeadlineStat> | undefined;
}): ReactElement => {
	const items: ReadonlyArray<{ label: string; value: string | undefined }> =
		stats ?? STAT_LABELS.map((label) => ({ label, value: undefined }));
	return (
		<Card className="reports-stats-card">
			<dl className="reports-stats" aria-busy={stats === undefined}>
				{items.map((stat) => (
					<div key={stat.label} className="reports-stat">
						<dt className="reports-stat__label">{stat.label}</dt>
						<dd className="reports-stat__value">
							{stat.value ?? <Skeleton className="reports-stat__skeleton" />}
						</dd>
					</div>
				))}
			</dl>
		</Card>
	);
};

const SectionHead = ({
	id,
	title,
	meta,
}: {
	id: string;
	title: string;
	meta: string | undefined;
}): ReactElement => (
	<div className="reports__head">
		<h2 id={id} className="reports__heading">
			{title}
		</h2>
		{meta === undefined ? null : <p className="reports__meta">{meta}</p>}
	</div>
);

export const ReportsPage = (): ReactElement => {
	const client = useDomainClient();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const query = useMemo(
		() => ({ interval: search.interval }),
		[search.interval],
	);
	const reports = useDomainReports(client, query);
	const { refresh, refreshing } = useRefresh(reports.refetch);
	const data = reports.data;
	const unavailable =
		reports.error instanceof DomainLaneError &&
		reports.error.code === "reports_unavailable"
			? explainDomainError(reports.error)
			: null;

	const rows = useMemo(
		() => (data === undefined ? [] : newestFirst(data)),
		[data],
	);
	const latest = data === undefined ? undefined : latestPeriod(data);
	const stats =
		data === undefined || latest === undefined
			? undefined
			: headlineStats(latest, data.currency);
	const columns = useMemo(
		() =>
			periodColumns(data?.interval ?? search.interval, data?.currency ?? "KES"),
		[data?.interval, data?.currency, search.interval],
	);
	const empty = data !== undefined && !hasActivity(data);

	return (
		<div className="reports">
			<div className="domain-list__head">
				<div className="domain-list__heading">
					<h1 className="domain-list__title">Reports</h1>
					<Tabs
						value={search.interval}
						onValueChange={(interval: ReportInterval) => {
							void navigate({ search: { interval }, replace: true });
						}}
					>
						<TabsList aria-label="Report interval">
							{INTERVALS.map((interval) => (
								<TabsTrigger key={interval.value} value={interval.value}>
									{interval.label}
								</TabsTrigger>
							))}
						</TabsList>
					</Tabs>
				</div>

				{unavailable !== null ? null : (
					<div className="domain-list__tools">
						<div className="domain-list__group">
							<Button
								variant="ghost"
								size="icon"
								aria-label="Refresh reports"
								pending={refreshing}
								onClick={refresh}
							>
								<RefreshCw aria-hidden="true" />
							</Button>
						</div>
					</div>
				)}
			</div>

			{unavailable !== null ? (
				<DomainEmpty title={unavailable.title} body={unavailable.body} />
			) : reports.error !== null ? (
				<DomainErrorPanel
					error={reports.error}
					showBack={false}
					onRetry={() => {
						void reports.refetch();
					}}
				/>
			) : empty ? (
				NO_ACTIVITY
			) : (
				<>
					<section
						className="reports__section"
						aria-labelledby="reports-latest"
					>
						<SectionHead
							id="reports-latest"
							title="Latest period"
							meta={
								data === undefined || latest === undefined
									? undefined
									: periodLabel(latest.periodStart, data.interval)
							}
						/>
						<Stats stats={stats} />
					</section>
					<section
						className="reports__section"
						aria-labelledby="reports-periods"
					>
						<SectionHead
							id="reports-periods"
							title="Periods"
							meta={
								data === undefined
									? undefined
									: rows.length === 1
										? "1 period"
										: `${COUNT.format(rows.length)} periods`
							}
						/>
						<DomainListTable
							label="Report periods"
							columns={columns}
							rows={rows}
							pending={reports.isPending}
							fetching={reports.isFetching && !reports.isPending}
							limit={12}
							empty={NO_ACTIVITY}
						/>
					</section>
				</>
			)}
		</div>
	);
};
