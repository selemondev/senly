// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import { Badge } from "@senly/ui/badge";
import { buttonVariants } from "@senly/ui/button";
import { Card, CardContent } from "@senly/ui/card";
import { Skeleton } from "@senly/ui/skeleton";
import { Link, useNavigate } from "@tanstack/react-router";
import {
	ArrowRight,
	CircleCheck,
	CirclePause,
	CircleX,
	TriangleAlert,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
	lazy,
	Suspense,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ReactElement, ReactNode } from "react";

import type { JobListState } from "../../../../src/lanes/jobs/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { useJobsOverview } from "../../lib/jobs-queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";
import { queueLabel } from "./format";
import { formatRate } from "./insights";
import { QueueActionsMenu } from "./queue-actions";
import {
	buildAttention,
	hourlyPeak,
	hourlyWindowStart,
	overviewStats,
	QueueCount,
	QueueSparkline,
	QueueStatusLabel,
	queueStatusDetail,
	QueueWorkers,
	sumHourly,
	throughputHours,
} from "./queue-card";
import type {
	AttentionGroup,
	OverviewQueue,
	OverviewStats,
	ThroughputHour,
} from "./queue-card";

import "./overview.css";

const FinishedJobsChart = lazy(() =>
	import("./metrics-charts").then((module) => ({
		default: module.FinishedJobsChart,
	})),
);

const COUNT = new Intl.NumberFormat("en-US");
const PER_HOUR = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

type QueueRow = OverviewQueue & { id: string; from: string; peak: number };

const countColumn = (
	state: JobListState,
	header: string,
	priority: 1 | 2 | 3,
): DomainColumn<QueueRow> => ({
	id: state,
	header,
	kind: "count",
	priority,
	cell: (queue) => (
		<QueueCount queue={queue} state={state} count={queue.counts[state]} />
	),
});

const COLUMNS: ReadonlyArray<DomainColumn<QueueRow>> = [
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 1,
		title: (queue) => queue.name,
		cell: (queue) => {
			const label = queueLabel(queue.name, queue.key);
			return (
				<span className="jobs-queue">
					<Link
						to="/jobs/runs"
						search={{ queue: queue.name }}
						className="domain-rows__link domain-rows__name"
					>
						{label}
					</Link>
					{label === queue.name ? null : (
						<span className="jobs-queue__id" translate="no">
							{queue.name}
						</span>
					)}
					<span className="jobs-queue__status" title={queueStatusDetail(queue)}>
						<QueueStatusLabel queue={queue} />
					</span>
				</span>
			);
		},
	},
	{
		id: "status",
		header: "Status",
		kind: "status",
		className: "jobs-queue__status-cell",
		priority: 1,
		title: queueStatusDetail,
		cell: (queue) => <QueueStatusLabel queue={queue} />,
	},
	{
		id: "workers",
		header: "Workers",
		kind: "count",
		priority: 2,
		cell: (queue) => <QueueWorkers queue={queue} />,
	},
	{
		id: "trend",
		header: "Last 24 hours",
		kind: "text",
		priority: 3,
		cell: (queue) => (
			<QueueSparkline
				hourly={queue.hourly}
				label={queueLabel(queue.name, queue.key)}
				peak={queue.peak}
			/>
		),
	},
	countColumn("active", "Active", 2),
	{
		id: "waiting",
		header: "Waiting",
		kind: "count",
		priority: 1,
		// A paused queue holds its waiting jobs under `paused`; they still wait.
		cell: (queue) => (
			<QueueCount
				queue={queue}
				state={queue.paused ? "paused" : "waiting"}
				count={queue.counts.waiting + queue.counts.paused}
			/>
		),
		title: (queue) =>
			queue.counts.prioritized + queue.counts["waiting-children"] === 0
				? undefined
				: `Also waiting: ${COUNT.format(queue.counts.prioritized)} prioritized, ${COUNT.format(queue.counts["waiting-children"])} on child jobs`,
	},
	countColumn("delayed", "Delayed", 2),
	countColumn("failed", "Failed", 1),
	{
		id: "completed",
		header: "Completed (24h)",
		kind: "count",
		priority: 2,
		cell: (queue) => (
			<QueueCount
				queue={queue}
				state="completed"
				count={sumHourly(queue.hourly).completed}
				from={queue.from}
			/>
		),
	},
	{
		id: "actions",
		header: "Actions",
		kind: "text",
		priority: 1,
		hideHeader: true,
		className: "domain-cell--actions",
		cell: (queue) => (
			// The row follows its queue link on click and React bubbles portal events through the tree,
			// so clicks inside the menu or its dialog stop here.
			// oxlint-disable-next-line jsx-a11y/no-static-element-interactions, jsx-a11y/click-events-have-key-events -- only stops bubbling; the controls inside handle input
			<span
				className="domain-cell__actions"
				onClick={(event) => event.stopPropagation()}
			>
				<QueueActionsMenu queue={queue} compact />
			</span>
		),
	},
];

const inQueues = (count: number): string =>
	count === 1 ? "in 1 queue" : `in ${COUNT.format(count)} queues`;

const workerCount = (workers: number | null): string => {
	if (workers === null) return "Worker count unavailable";
	if (workers === 0) return "No workers";
	return workers === 1 ? "1 worker" : `${COUNT.format(workers)} workers`;
};

const Stat = ({
	label,
	state,
	value,
	from,
	context,
}: {
	label: string;
	state: JobListState;
	value: number | undefined;
	from?: string | undefined;
	context: ReactNode;
}): ReactElement => (
	<div className="jobs-stat">
		<dt className="jobs-stat__label">{label}</dt>
		<dd className="jobs-stat__value">
			{value === undefined ? (
				<Skeleton className="jobs-stat__value-skeleton" />
			) : (
				<Link
					to="/jobs/runs"
					search={{ state, from }}
					className="jobs-overview__count"
					data-zero={value === 0}
					data-state={state}
					aria-label={`${COUNT.format(value)} ${label.toLowerCase()}`}
				>
					{COUNT.format(value)}
				</Link>
			)}
		</dd>
		<dd className="jobs-stat__context">
			{value === undefined ? (
				<Skeleton className="jobs-stat__context-skeleton" />
			) : (
				context
			)}
		</dd>
	</div>
);

const Stats = ({
	stats,
	from,
}: {
	stats: OverviewStats | undefined;
	from: string | undefined;
}): ReactElement => (
	<Card className="jobs-stats-card">
		<dl className="jobs-stats" aria-busy={stats === undefined}>
			<Stat
				label="Active"
				state="active"
				value={stats?.active}
				context={stats === undefined ? null : workerCount(stats.workers)}
			/>
			<Stat
				label="Waiting"
				state="waiting"
				value={stats?.waiting}
				context={
					stats === undefined ? null : (
						<>
							{stats.waitingQueues === 0
								? "Nothing waiting"
								: inQueues(stats.waitingQueues)}
							{stats.paused > 0 ? (
								<>
									{" · "}
									<Link
										to="/jobs/runs"
										search={{ state: "paused" }}
										className="jobs-stat__link"
									>
										{`${COUNT.format(stats.paused)} paused`}
									</Link>
								</>
							) : null}
						</>
					)
				}
			/>
			<Stat
				label="Delayed"
				state="delayed"
				value={stats?.delayed}
				context={
					stats === undefined
						? null
						: stats.delayedQueues === 0
							? "Nothing scheduled"
							: inQueues(stats.delayedQueues)
				}
			/>
			<Stat
				label="Failed"
				state="failed"
				value={stats?.failed}
				context={
					stats === undefined
						? null
						: stats.errorRate === null
							? "No jobs finished in 24h"
							: `${formatRate(stats.errorRate)} error rate in 24h`
				}
			/>
			<Stat
				label="Completed (24h)"
				state="completed"
				value={stats?.completed}
				from={from}
				context={
					stats === undefined
						? null
						: stats.completed === 0
							? "None in 24h"
							: `≈${PER_HOUR.format(stats.completed / 24)} per hour`
				}
			/>
		</dl>
	</Card>
);

const SectionHead = ({
	id,
	title,
	meta,
}: {
	id: string;
	title: string;
	meta?: string | undefined;
}): ReactElement => (
	<div className="jobs-overview__head">
		<h2 id={id} className="jobs-overview__heading">
			{title}
		</h2>
		{meta === undefined ? null : <p className="jobs-overview__meta">{meta}</p>}
	</div>
);

/** Grouping keeps each row short; past this many queues a row collapses the rest behind "+N". */
const CHIPS_SHOWN = 4;

const ATTENTION_ICON: Record<AttentionGroup["id"], LucideIcon> = {
	stalled: TriangleAlert,
	failed: CircleX,
	paused: CirclePause,
};

const ATTENTION_ACTION: Partial<
	Record<AttentionGroup["id"], { label: string; state: JobListState }>
> = {
	failed: { label: "View failed runs", state: "failed" },
};

const AttentionRow = ({ group }: { group: AttentionGroup }): ReactElement => {
	const [expanded, setExpanded] = useState(false);
	const chipsRef = useRef<HTMLUListElement>(null);
	const Icon = ATTENTION_ICON[group.id];
	const action = ATTENTION_ACTION[group.id];
	const shown = expanded ? group.queues : group.queues.slice(0, CHIPS_SHOWN);
	const hidden = group.queues.length - shown.length;

	// The "+N" button unmounts on click, so focus moves to the first queue it revealed.
	useEffect(() => {
		if (!expanded) return;
		chipsRef.current
			?.querySelectorAll<HTMLAnchorElement>("a")
			[CHIPS_SHOWN]?.focus();
	}, [expanded]);

	return (
		<li className="jobs-attention__row" data-tone={group.tone}>
			<Icon className="jobs-attention__icon" size={16} aria-hidden="true" />
			<div className="jobs-attention__body">
				<span className="jobs-attention__text">{group.text}</span>
				<ul
					ref={chipsRef}
					className="jobs-attention__chips"
					aria-label={group.text}
				>
					{shown.map((queue) => (
						<li key={queue.name}>
							<Link
								to="/jobs/runs"
								search={{ queue: queue.name, state: queue.state }}
								className={buttonVariants({ variant: "outline", size: "xs" })}
								aria-label={`${queue.label}, ${queue.detail}`}
								title={queue.detail}
							>
								{queue.label}
							</Link>
						</li>
					))}
					{hidden > 0 ? (
						<li>
							<button
								type="button"
								className={buttonVariants({ variant: "ghost", size: "xs" })}
								aria-label={`+${COUNT.format(hidden)} more ${hidden === 1 ? "queue" : "queues"}`}
								onClick={() => setExpanded(true)}
							>
								{`+${COUNT.format(hidden)}`}
							</button>
						</li>
					) : null}
				</ul>
			</div>
			{action === undefined ? null : (
				<Link
					to="/jobs/runs"
					search={{ state: action.state }}
					className={buttonVariants({
						variant: "link",
						size: "sm",
						className: "jobs-attention__action",
					})}
				>
					{action.label}
					<ArrowRight aria-hidden="true" />
				</Link>
			)}
		</li>
	);
};

const Attention = ({
	groups,
}: {
	groups: ReadonlyArray<AttentionGroup>;
}): ReactElement => {
	const titleId = useId();
	if (groups.length === 0) {
		return (
			<Card className="jobs-attention">
				<p className="jobs-attention__row jobs-attention__row--only">
					<CircleCheck
						className="jobs-attention__icon"
						data-tone="positive"
						size={16}
						aria-hidden="true"
					/>
					<span className="jobs-attention__text">All queues are healthy</span>
				</p>
			</Card>
		);
	}
	return (
		<Card className="jobs-attention" role="region" aria-labelledby={titleId}>
			<div className="jobs-attention__head">
				<h2 id={titleId} className="jobs-overview__heading">
					Needs attention
				</h2>
				<Badge variant="secondary" className="jobs-attention__count">
					{COUNT.format(groups.length)}
				</Badge>
			</div>
			<ul className="jobs-attention__rows">
				{groups.map((group) => (
					<AttentionRow key={group.id} group={group} />
				))}
			</ul>
		</Card>
	);
};

const Throughput = ({
	hours,
}: {
	hours: ReadonlyArray<ThroughputHour> | undefined;
}): ReactElement => {
	const totals = hours === undefined ? undefined : sumHourly(hours);
	const summary =
		totals === undefined
			? undefined
			: `Finished jobs per hour, last 24 hours: ${COUNT.format(totals.completed)} completed, ${COUNT.format(totals.failed)} failed`;
	return (
		<section
			className="jobs-overview__section"
			aria-labelledby="jobs-throughput"
		>
			<SectionHead
				id="jobs-throughput"
				title="Throughput"
				meta="Last 24 hours, all queues"
			/>
			<Card>
				<CardContent>
					{hours === undefined || totals === undefined ? (
						<Skeleton className="jobs-overview__plot" />
					) : totals.completed + totals.failed === 0 ? (
						<p className="jobs-overview__plot-empty">
							No jobs finished in the last 24 hours.
						</p>
					) : (
						<Suspense fallback={<Skeleton className="jobs-overview__plot" />}>
							<figure aria-label={summary} className="jobs-overview__plot">
								<FinishedJobsChart hours={hours} />
							</figure>
						</Suspense>
					)}
				</CardContent>
			</Card>
		</section>
	);
};

export const JobsOverviewPage = (): ReactElement => {
	const overview = useJobsOverview();
	const navigate = useNavigate();
	const data = overview.data;
	const from =
		data === undefined ? undefined : hourlyWindowStart(data.computedAt);

	const rows = useMemo<QueueRow[]>(() => {
		if (data === undefined) return [];
		const peak = hourlyPeak(data.queues);
		const start = hourlyWindowStart(data.computedAt);
		return data.queues.map((queue) => ({
			...queue,
			id: queue.name,
			from: start,
			peak,
		}));
	}, [data]);

	const stats = useMemo(
		() => (data === undefined ? undefined : overviewStats(data)),
		[data],
	);

	const hours = useMemo(
		() =>
			data === undefined
				? undefined
				: throughputHours(data.queues, data.computedAt),
		[data],
	);

	const attention = useMemo(
		() => (data === undefined ? [] : buildAttention(data.queues)),
		[data],
	);

	const rowsRef = useListHotkeys({
		resource: "jobs_queues",
		hasRows: overview.error === null && rows.length > 0,
	});

	// Keyed on names, not data, so a poll every few seconds leaves the palette's actions untouched.
	const queueKeys = rows
		.map((queue) => `${queue.name}\u0000${queue.key}`)
		.join("\u0001");
	const actions = useMemo<StudioAction[]>(
		() =>
			queueKeys === ""
				? []
				: queueKeys.split("\u0001").map((entry) => {
						const [name = "", key = ""] = entry.split("\u0000");
						const label = queueLabel(name, key);
						return {
							id: `jobs.open_runs.${name}`,
							label: `Open ${label} runs`,
							group: "This page",
							keywords: ["queue", "jobs", name],
							run: () => {
								void navigate({ to: "/jobs/runs", search: { queue: name } });
							},
						};
					}),
		[queueKeys, navigate],
	);
	useRegisterActions(actions);

	if (overview.error !== null) {
		return (
			<DomainErrorPanel
				error={overview.error}
				showBack={false}
				onRetry={() => {
					void overview.refetch();
				}}
			/>
		);
	}

	const empty = data !== undefined && data.queues.length === 0;

	return (
		<div className="jobs-overview">
			{empty ? null : <Stats stats={stats} from={from} />}
			{data === undefined || empty ? null : <Attention groups={attention} />}
			{empty ? null : <Throughput hours={hours} />}
			<section className="jobs-overview__section" aria-labelledby="jobs-queues">
				<SectionHead
					id="jobs-queues"
					title="Queues"
					meta={
						data === undefined || empty
							? undefined
							: data.queues.length === 1
								? "1 queue"
								: `${COUNT.format(data.queues.length)} queues`
					}
				/>
				<DomainListTable
					label="Queues"
					columns={COLUMNS}
					rows={rows}
					pending={overview.isPending}
					fetching={false}
					limit={6}
					rowsRef={rowsRef}
					empty={
						<DomainEmpty
							title="No queues"
							body="Queues appear here once the app defines them."
						/>
					}
				/>
			</section>
		</div>
	);
};
