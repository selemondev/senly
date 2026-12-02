import { Button, buttonVariants } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Skeleton } from "@senly/ui/react/skeleton";
import { Link } from "@tanstack/react-router";
import { RefreshCw } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { lazy, memo, Suspense } from "react";

import type {
	HourlyBucket,
	JobsMetrics,
} from "../../../../src/lanes/jobs/contract";
import { JOBS_SAMPLE_CAP } from "../../../../src/lanes/jobs/contract";
import type { DomainColumn } from "../../components/domain-columns";
import { DomainEmpty } from "../../components/domain-list-table";
import { RelatedCard } from "../../components/related-cards";
import { TimeCell } from "../../components/time-cell";
import { useJobsMetrics } from "../../lib/jobs-queries";
import { useRefresh } from "../../lib/use-refresh";
import { DomainErrorPanel } from "../customers/errors";
import { formatDurationMs, queueLabel } from "./format";
import {
	failedRunsSearch,
	failureRate,
	formatRate,
	jobNameSearchWords,
} from "./insights";

import "./insights.css";

const FinishedJobsChart = lazy(() =>
	import("./metrics-charts").then((module) => ({
		default: module.FinishedJobsChart,
	})),
);
const DurationChart = lazy(() =>
	import("./metrics-charts").then((module) => ({
		default: module.DurationChart,
	})),
);

const COUNT = new Intl.NumberFormat("en-US");
const PER_HOUR = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const SAMPLE_CAP = COUNT.format(JOBS_SAMPLE_CAP);

const Stat = ({
	label,
	value,
	context,
	contextLines = 1,
	negative = false,
}: {
	label: string;
	value: string | undefined;
	context: string | undefined;
	contextLines?: 1 | 2;
	negative?: boolean;
}): ReactElement => (
	<div className="jobs-insights__stat">
		<dt className="jobs-insights__stat-label">{label}</dt>
		<dd
			className="jobs-insights__stat-value"
			data-tone={negative ? "negative" : undefined}
		>
			{value === undefined ? (
				<Skeleton className="jobs-insights__stat-skeleton" />
			) : (
				value
			)}
		</dd>
		<dd className="jobs-insights__stat-context" data-lines={contextLines}>
			{context === undefined ? (
				<Skeleton className="jobs-insights__stat-context-skeleton" />
			) : (
				context
			)}
		</dd>
	</div>
);

const Summary = ({
	summary,
}: {
	summary: JobsMetrics["summary"] | undefined;
}): ReactElement => {
	const finished =
		summary === undefined ? 0 : summary.completed + summary.failed;
	return (
		<dl className="jobs-insights__stats" aria-busy={summary === undefined}>
			<Stat
				label="Jobs per hour"
				value={
					summary === undefined
						? undefined
						: PER_HOUR.format(summary.throughputPerHour)
				}
				context={
					summary === undefined
						? undefined
						: `${COUNT.format(finished)} finished in 24h`
				}
			/>
			<Stat
				label="Error rate"
				negative={summary !== undefined && summary.failed > 0}
				value={
					summary === undefined ? undefined : formatRate(summary.errorRate)
				}
				context={
					summary === undefined
						? undefined
						: `${COUNT.format(summary.failed)} of ${COUNT.format(finished)} failed`
				}
			/>
			<Stat
				label="Median run time"
				value={
					summary === undefined
						? undefined
						: formatDurationMs(summary.p50DurationMs)
				}
				context={
					summary === undefined
						? undefined
						: `p95 ${formatDurationMs(summary.p95DurationMs)} · average ${formatDurationMs(summary.avgDurationMs)}`
				}
				contextLines={2}
			/>
			<Stat
				label="Average wait"
				value={
					summary === undefined
						? undefined
						: formatDurationMs(summary.avgWaitMs)
				}
				context={
					summary === undefined
						? undefined
						: `p95 ${formatDurationMs(summary.p95WaitMs)}`
				}
			/>
		</dl>
	);
};

const ChartCard = memo(
	({
		title,
		label,
		buckets,
		meta,
		wide = false,
		chart,
	}: {
		title: string;
		label: string;
		buckets: readonly HourlyBucket[] | undefined;
		meta: string;
		wide?: boolean;
		chart: (buckets: readonly HourlyBucket[]) => ReactNode;
	}): ReactElement => (
		<Card className="domain-card jobs-insights__card" data-wide={wide}>
			<div className="jobs-insights__card-head">
				<h3 className="domain-card__title">{title}</h3>
				<p className="jobs-insights__window">{meta}</p>
			</div>
			{buckets === undefined ? (
				<Skeleton className="jobs-insights__plot" />
			) : (
				<Suspense fallback={<Skeleton className="jobs-insights__plot" />}>
					<figure aria-label={label} className="jobs-insights__plot">
						{chart(buckets)}
					</figure>
				</Suspense>
			)}
		</Card>
	),
);

const throughputChart = (buckets: readonly HourlyBucket[]): ReactNode => (
	<FinishedJobsChart hours={buckets} />
);
const runTimeChart = (buckets: readonly HourlyBucket[]): ReactNode => (
	<DurationChart buckets={buckets} series="run" />
);
const waitTimeChart = (buckets: readonly HourlyBucket[]): ReactNode => (
	<DurationChart buckets={buckets} series="wait" />
);

const Figure = ({
	muted,
	children,
}: {
	muted: boolean;
	children: ReactNode;
}): ReactElement => (
	<span className="jobs-insights__figure" data-muted={muted}>
		{children}
	</span>
);

type QueueRow = JobsMetrics["queues"][number] & { id: string };

const QUEUE_COLUMNS: ReadonlyArray<DomainColumn<QueueRow>> = [
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 1,
		title: (row) => row.queue,
		cell: (row) => (
			<Link
				to="/jobs/runs"
				search={{ queue: row.queue }}
				className="domain-field__link"
			>
				{queueLabel(row.queue)}
			</Link>
		),
	},
	{
		id: "completed",
		header: "Completed",
		kind: "count",
		priority: 1,
		cell: (row) => (
			<Figure muted={row.completed === 0}>{COUNT.format(row.completed)}</Figure>
		),
	},
	{
		id: "failed",
		header: "Failed",
		kind: "count",
		priority: 1,
		cell: (row) => (
			<Figure muted={row.failed === 0}>{COUNT.format(row.failed)}</Figure>
		),
	},
	{
		id: "rate",
		header: "Error rate",
		kind: "count",
		priority: 2,
		cell: (row) => (
			<Figure muted={row.failed === 0}>
				{formatRate(failureRate(row.failed, row.completed + row.failed))}
			</Figure>
		),
	},
	{
		id: "p95",
		header: "p95 run time",
		kind: "count",
		priority: 2,
		cell: (row) => (
			<Figure muted={row.p95DurationMs === null}>
				{formatDurationMs(row.p95DurationMs)}
			</Figure>
		),
	},
];

type SlowRow = Omit<JobsMetrics["slowest"][number], "id"> & {
	id: string;
	jobId: string;
};

const SLOW_COLUMNS: ReadonlyArray<DomainColumn<SlowRow>> = [
	{
		id: "name",
		header: "Job",
		kind: "id",
		priority: 1,
		className: "jobs-insights__fill",
		title: (row) => `${row.name} · ${row.jobId}`,
		cell: (row) => (
			<Link
				to="/jobs/runs/$queue/$id"
				params={{ queue: row.queue, id: row.jobId }}
				className="domain-field__link jobs-insights__truncate"
				translate="no"
			>
				{row.name}
			</Link>
		),
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 2,
		title: (row) => row.queue,
		cell: (row) => queueLabel(row.queue),
	},
	{
		id: "duration",
		header: "Run time",
		kind: "count",
		priority: 1,
		cell: (row) => formatDurationMs(row.durationMs),
	},
	{
		id: "finished",
		header: "Finished",
		kind: "datetime",
		priority: 2,
		cell: (row) => <TimeCell iso={row.finishedAt} />,
	},
];

type FailingRow = JobsMetrics["failingNames"][number] & {
	id: string;
	from: string;
};

const FAILING_COLUMNS: ReadonlyArray<DomainColumn<FailingRow>> = [
	{
		id: "name",
		header: "Job name",
		kind: "id",
		priority: 1,
		className: "jobs-insights__fill",
		title: (row) => row.name,
		cell: (row) => (
			<span className="jobs-insights__truncate" translate="no">
				{row.name}
			</span>
		),
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 2,
		title: (row) => row.queue,
		cell: (row) => queueLabel(row.queue),
	},
	{
		id: "failed",
		header: "Failed",
		kind: "count",
		priority: 1,
		cell: (row) => (
			<>
				{COUNT.format(row.failed)}
				<span className="jobs-insights__of">{` of ${COUNT.format(row.total)}`}</span>
			</>
		),
	},
	{
		id: "rate",
		header: "Error rate",
		kind: "count",
		priority: 2,
		cell: (row) => formatRate(row.errorRate),
	},
	{
		id: "links",
		header: "Actions",
		kind: "text",
		priority: 1,
		hideHeader: true,
		className: "domain-cell--actions",
		cell: (row) => (
			<span className="jobs-insights__links">
				<Link
					to="/jobs/runs/$queue/$id"
					params={{ queue: row.latest.queue, id: row.latest.id }}
					search={{ tab: "error" }}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					Open latest job
				</Link>
				<Link
					to="/jobs/runs"
					search={failedRunsSearch(
						row.queue,
						jobNameSearchWords(row.name),
						row.from,
					)}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					Show runs
				</Link>
			</span>
		),
	},
];

export const JobMetricsPage = (): ReactElement => {
	const metrics = useJobsMetrics();
	const { refresh, refreshing } = useRefresh(metrics.refetch);
	const data = metrics.data;
	const finished =
		data === undefined ? null : data.summary.completed + data.summary.failed;
	const charted = metrics.error === null && finished !== 0;

	return (
		<section
			className={
				charted ? "jobs-insights jobs-insights--metrics" : "jobs-insights"
			}
			aria-labelledby="jobs-metrics-title"
		>
			<div className="jobs-insights__intro">
				<div className="jobs-insights__head">
					<h2 id="jobs-metrics-title" className="jobs-insights__title">
						Metrics
					</h2>
					<p className="jobs-insights__window">
						{finished === null || finished === 0
							? "Last 24 hours"
							: `Last 24 hours · ${COUNT.format(finished)} finished jobs`}
					</p>
					<Button
						variant="ghost"
						size="icon"
						aria-label="Refresh metrics"
						pending={refreshing}
						onClick={refresh}
					>
						<RefreshCw aria-hidden="true" />
					</Button>
				</div>

				{data?.sampled === true ? (
					<p className="jobs-insights__note">
						{`Run times, waits and job lists cover the newest ${SAMPLE_CAP} completed and failed jobs in each queue.`}
					</p>
				) : null}

				{charted ? <Summary summary={data?.summary} /> : null}
			</div>

			{metrics.error !== null ? (
				<DomainErrorPanel
					error={metrics.error}
					showBack={false}
					onRetry={() => {
						void metrics.refetch();
					}}
				/>
			) : finished === 0 ? (
				<Card className="domain-card">
					<DomainEmpty
						title="No jobs finished in the last 24 hours"
						body="Metrics shows throughput, run times and wait times per hour."
					/>
				</Card>
			) : (
				<>
					<div className="jobs-insights__charts">
						<ChartCard
							title="Throughput"
							label="Completed and failed jobs per hour"
							meta="Jobs per hour, all queues"
							buckets={data?.buckets}
							wide
							chart={throughputChart}
						/>
						<ChartCard
							title="Run time"
							label="Average and p95 run time per hour"
							meta="Per hour, all queues"
							buckets={data?.buckets}
							chart={runTimeChart}
						/>
						<ChartCard
							title="Wait time"
							label="Average wait before a run starts, per hour"
							meta="Per hour, all queues"
							buckets={data?.buckets}
							chart={waitTimeChart}
						/>
					</div>
					{data === undefined ? (
						<Skeleton className="jobs-insights__table-skeleton" />
					) : (
						<div className="jobs-insights__tables">
							<RelatedCard
								title="Queues"
								columns={QUEUE_COLUMNS}
								rows={data.queues.map((row) => ({ ...row, id: row.queue }))}
								empty="No queues finished jobs in the last 24 hours."
							/>
							<RelatedCard
								title="Most failing jobs"
								columns={FAILING_COLUMNS}
								rows={data.failingNames.map((row) => ({
									...row,
									id: `${row.queue}:${row.name}`,
									from: data.from,
								}))}
								empty="No jobs failed in the last 24 hours."
							/>
							<RelatedCard
								title="Slowest jobs"
								columns={SLOW_COLUMNS}
								rows={data.slowest.map((row) => ({
									...row,
									id: `${row.queue}:${row.id}`,
									jobId: row.id,
								}))}
								empty="No jobs completed in the last 24 hours."
							/>
						</div>
					)}
				</>
			)}
		</section>
	);
};
