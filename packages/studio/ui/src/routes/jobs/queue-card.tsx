// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	JobListState,
	JobsOverview,
} from "../../../../src/lanes/jobs/contract";
import { StatusBadge } from "../../components/status-badge";
import { queueLabel } from "./format";
import { jobStateLabel } from "./state-badge";

export type OverviewQueue = JobsOverview["queues"][number];

type HourlyCounts = OverviewQueue["hourly"][number];

const COUNT = new Intl.NumberFormat("en-US");

const HOUR_MS = 3_600_000;

/** Jobs a worker could pick up once the queue runs; a paused queue holds its waiting jobs in `paused`. Delayed jobs are not counted. */
export const queueBacklog = (queue: OverviewQueue): number =>
	queue.counts.waiting +
	queue.counts.paused +
	queue.counts.prioritized +
	queue.counts["waiting-children"];

const BACKLOG_STATES = [
	"waiting",
	"paused",
	"prioritized",
	"waiting-children",
] as const satisfies ReadonlyArray<JobListState>;

/** The one state that holds the whole backlog, so a link to it lists every job the count promised. */
export const backlogState = (
	queue: OverviewQueue,
): JobListState | undefined => {
	const backlog = queueBacklog(queue);
	return BACKLOG_STATES.find((state) => queue.counts[state] === backlog);
};

export const sumHourly = (
	hourly: ReadonlyArray<HourlyCounts>,
): HourlyCounts => {
	let completed = 0;
	let failed = 0;
	for (const hour of hourly) {
		completed += hour.completed;
		failed += hour.failed;
	}
	return { completed, failed };
};

/** The start of the oldest of the 24 hourly buckets: the connector aligns buckets to the hour, so the window opens 23 hours before the current hour began. */
export const hourlyWindowStart = (iso: string): string => {
	const now = Date.parse(iso);
	return new Date(
		Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS,
	).toISOString();
};

export type AttentionItem = {
	id: string;
	queue: string;
	tone: "negative" | "warning";
	text: string;
	/** Runs filtered to this queue, narrowed to `state` when set. */
	state?: JobListState | undefined;
	linkLabel: string;
};

const jobs = (count: number): string =>
	count === 1 ? "1 job" : `${COUNT.format(count)} jobs`;

/** Stalled queues first, then paused ones, then failures, so the worst problem leads. */
export const buildAttention = (
	queues: ReadonlyArray<OverviewQueue>,
): AttentionItem[] => {
	const stalled: AttentionItem[] = [];
	const paused: AttentionItem[] = [];
	const failing: AttentionItem[] = [];
	for (const queue of queues) {
		const label = queueLabel(queue.name, queue.key);
		const backlog = queueBacklog(queue);
		const state = backlog > 0 ? backlogState(queue) : undefined;
		const backlogLink =
			state === undefined
				? `Open ${label} runs`
				: `Open ${jobStateLabel(state).toLowerCase()} runs`;
		if (queue.workers === 0 && backlog > 0 && !queue.paused) {
			stalled.push({
				id: `${queue.name}:workers`,
				queue: queue.name,
				tone: "negative",
				text: `${label} has ${jobs(backlog)} waiting and no workers.`,
				state,
				linkLabel: backlogLink,
			});
		}
		if (queue.paused) {
			paused.push({
				id: `${queue.name}:paused`,
				queue: queue.name,
				tone: "warning",
				text:
					backlog > 0
						? `${label} is paused with ${jobs(backlog)} waiting.`
						: `${label} is paused.`,
				state,
				linkLabel: backlogLink,
			});
		}
		if (queue.counts.failed > 0) {
			failing.push({
				id: `${queue.name}:failed`,
				queue: queue.name,
				tone: "warning",
				text:
					queue.counts.failed === 1
						? `${label} has 1 failed job.`
						: `${label} has ${COUNT.format(queue.counts.failed)} failed jobs.`,
				state: "failed",
				linkLabel: "Open failed runs",
			});
		}
	}
	return [...stalled, ...paused, ...failing];
};

const SPARK_BAR = 3;
const SPARK_GAP = 1;
const SPARK_HEIGHT = 20;

/** Completed stacked under failed, one bar per hour, scaled to the busiest hour of this queue. */
export const QueueSparkline = ({
	hourly,
	label,
}: {
	hourly: ReadonlyArray<HourlyCounts>;
	label: string;
}): ReactElement => {
	const width = Math.max(
		1,
		hourly.length * (SPARK_BAR + SPARK_GAP) - SPARK_GAP,
	);
	const peak = Math.max(
		1,
		...hourly.map((hour) => hour.completed + hour.failed),
	);
	const totals = sumHourly(hourly);
	const summary = `${label}, last 24 hours: ${COUNT.format(totals.completed)} completed, ${COUNT.format(totals.failed)} failed`;
	return (
		<svg
			className="jobs-spark"
			role="img"
			aria-label={summary}
			width={width}
			height={SPARK_HEIGHT}
			viewBox={`0 0 ${width} ${SPARK_HEIGHT}`}
		>
			<title>{summary}</title>
			<line
				className="jobs-spark__base"
				x1={0}
				x2={width}
				y1={SPARK_HEIGHT - 0.5}
				y2={SPARK_HEIGHT - 0.5}
			/>
			{hourly.map((hour, index) => {
				const x = index * (SPARK_BAR + SPARK_GAP);
				// A busy hour beside a quiet one still shows the quiet one: any job is at least one pixel.
				const done =
					hour.completed === 0
						? 0
						: Math.max(1, (hour.completed / peak) * SPARK_HEIGHT);
				const failed =
					hour.failed === 0
						? 0
						: Math.max(1, (hour.failed / peak) * SPARK_HEIGHT);
				return (
					<g key={index}>
						{done === 0 ? null : (
							<rect
								className="jobs-spark__completed"
								x={x}
								y={SPARK_HEIGHT - done}
								width={SPARK_BAR}
								height={done}
							/>
						)}
						{failed === 0 ? null : (
							<rect
								className="jobs-spark__failed"
								x={x}
								y={Math.max(0, SPARK_HEIGHT - done - failed)}
								width={SPARK_BAR}
								height={failed}
							/>
						)}
					</g>
				);
			})}
		</svg>
	);
};

export const QueueWorkers = ({
	queue,
}: {
	queue: OverviewQueue;
}): ReactElement => {
	if (queue.workers === null) {
		return (
			<span className="domain-cell--muted" title="Worker count unavailable">
				—
			</span>
		);
	}
	const backlog = queueBacklog(queue);
	// A paused queue is reported as paused, not as missing workers.
	if (queue.workers === 0 && backlog > 0 && !queue.paused) {
		return (
			<StatusBadge
				tone="warning"
				title={`No workers while ${jobs(backlog)} wait`}
			>
				0
			</StatusBadge>
		);
	}
	return <>{COUNT.format(queue.workers)}</>;
};

/** A count that opens Runs filtered to its queue and state. */
export const QueueCount = ({
	queue,
	state,
	count,
	from,
}: {
	queue: OverviewQueue;
	state: JobListState;
	count: number;
	from?: string;
}): ReactElement => {
	const label = queueLabel(queue.name, queue.key);
	return (
		<Link
			to="/jobs/runs"
			search={{ queue: queue.name, state, from }}
			className="jobs-overview__count"
			data-zero={count === 0}
			aria-label={`${COUNT.format(count)} ${state} ${count === 1 ? "job" : "jobs"} in ${label}`}
		>
			{COUNT.format(count)}
		</Link>
	);
};
