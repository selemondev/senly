// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	JobListState,
	JobsOverview,
} from "../../../../src/lanes/jobs/contract";
import type { StatusTone } from "../../lib/domain-format";
import { queueLabel } from "./format";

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

export type ThroughputHour = HourlyCounts & { start: string };

/** Finished jobs per hour across every queue, oldest first; a shorter series lines up with the current hour. */
export const throughputHours = (
	queues: ReadonlyArray<OverviewQueue>,
	computedAt: string,
): ThroughputHour[] => {
	const length = Math.max(0, ...queues.map((queue) => queue.hourly.length));
	const current = Math.floor(Date.parse(computedAt) / HOUR_MS) * HOUR_MS;
	return Array.from({ length }, (_, index) => {
		let completed = 0;
		let failed = 0;
		for (const queue of queues) {
			const hour = queue.hourly[queue.hourly.length - length + index];
			if (hour === undefined) continue;
			completed += hour.completed;
			failed += hour.failed;
		}
		return {
			start: new Date(current - (length - 1 - index) * HOUR_MS).toISOString(),
			completed,
			failed,
		};
	});
};

/** The busiest hour of any queue, so every sparkline shares one scale. */
export const hourlyPeak = (queues: ReadonlyArray<OverviewQueue>): number => {
	let peak = 1;
	for (const queue of queues)
		for (const hour of queue.hourly)
			peak = Math.max(peak, hour.completed + hour.failed);
	return peak;
};

export type OverviewStats = {
	active: number;
	/** `null` when no queue reports a worker count. */
	workers: number | null;
	/** Waiting plus paused: a paused queue's jobs still wait. */
	waiting: number;
	paused: number;
	waitingQueues: number;
	delayed: number;
	delayedQueues: number;
	failed: number;
	completed: number;
	/** Failed share of the jobs that finished in the last 24 hours; `null` when none finished. */
	errorRate: number | null;
};

export const overviewStats = (overview: JobsOverview): OverviewStats => {
	let workers: number | null = null;
	let waitingQueues = 0;
	let delayedQueues = 0;
	let completed = 0;
	let failedLastDay = 0;
	for (const queue of overview.queues) {
		if (queue.workers !== null) workers = (workers ?? 0) + queue.workers;
		if (queue.counts.waiting + queue.counts.paused > 0) waitingQueues += 1;
		if (queue.counts.delayed > 0) delayedQueues += 1;
		const finished = sumHourly(queue.hourly);
		completed += finished.completed;
		failedLastDay += finished.failed;
	}
	const finished = completed + failedLastDay;
	return {
		active: overview.totals.active,
		workers,
		waiting: overview.totals.waiting + overview.totals.paused,
		paused: overview.totals.paused,
		waitingQueues,
		delayed: overview.totals.delayed,
		delayedQueues,
		failed: overview.totals.failed,
		completed,
		errorRate: finished === 0 ? null : failedLastDay / finished,
	};
};

export type QueueStatus = "paused" | "stalled" | "failing" | "running" | "idle";

export const QUEUE_STATUS: Record<
	QueueStatus,
	{ label: string; tone: StatusTone }
> = {
	paused: { label: "Paused", tone: "warning" },
	stalled: { label: "No workers", tone: "negative" },
	failing: { label: "Failing", tone: "negative" },
	running: { label: "Running", tone: "positive" },
	idle: { label: "Idle", tone: "neutral" },
};

const isStalled = (queue: OverviewQueue): boolean =>
	queue.workers === 0 && queueBacklog(queue) > 0 && !queue.paused;

const jobs = (count: number): string =>
	count === 1 ? "1 job" : `${COUNT.format(count)} jobs`;

/**
 * Worst condition first: a paused queue is paused whatever else holds, waiting jobs with no worker outrank
 * failures, and "Failing" means failures in the current hour, not old failed jobs still kept.
 */
export const queueStatus = (queue: OverviewQueue): QueueStatus => {
	if (queue.paused) return "paused";
	if (isStalled(queue)) return "stalled";
	if ((queue.hourly.at(-1)?.failed ?? 0) > 0) return "failing";
	if (queue.counts.active > 0 || (queue.workers ?? 0) > 0) return "running";
	return "idle";
};

export const queueStatusDetail = (queue: OverviewQueue): string | undefined => {
	switch (queueStatus(queue)) {
		case "paused": {
			const backlog = queueBacklog(queue);
			return backlog === 0 ? undefined : `${jobs(backlog)} waiting`;
		}
		case "stalled":
			return `${jobs(queueBacklog(queue))} waiting`;
		case "failing": {
			const failed = queue.hourly.at(-1)?.failed ?? 0;
			return `${jobs(failed)} failed this hour`;
		}
		default:
			return undefined;
	}
};

export type AttentionQueue = {
	name: string;
	label: string;
	/** Runs filtered to this queue, narrowed to `state` when set. */
	state?: JobListState | undefined;
	/** What the link opens, read after the queue label: `2 jobs waiting`. */
	detail: string;
};

export type AttentionGroup = {
	id: "stalled" | "failed" | "paused";
	tone: "negative" | "warning";
	text: string;
	queues: AttentionQueue[];
};

const queueCount = (count: number): string =>
	count === 1 ? "1 queue" : `${COUNT.format(count)} queues`;

const GROUP_TEXT: Record<AttentionGroup["id"], (count: number) => string> = {
	stalled: (count) =>
		`${queueCount(count)} ${count === 1 ? "has" : "have"} waiting jobs and no workers`,
	paused: (count) =>
		`${queueCount(count)} ${count === 1 ? "is" : "are"} paused`,
	failed: (count) =>
		`${queueCount(count)} ${count === 1 ? "has" : "have"} failed jobs`,
};

const GROUP_TONE: Record<AttentionGroup["id"], AttentionGroup["tone"]> = {
	stalled: "negative",
	paused: "warning",
	failed: "negative",
};

/** One row per condition by severity: waiting jobs with no worker, then failed jobs, then paused queues; empty groups drop. */
export const buildAttention = (
	queues: ReadonlyArray<OverviewQueue>,
): AttentionGroup[] => {
	const groups: Record<AttentionGroup["id"], AttentionQueue[]> = {
		stalled: [],
		paused: [],
		failed: [],
	};
	for (const queue of queues) {
		const label = queueLabel(queue.name, queue.key);
		const backlog = queueBacklog(queue);
		const state = backlog > 0 ? backlogState(queue) : undefined;
		if (isStalled(queue)) {
			groups.stalled.push({
				name: queue.name,
				label,
				state,
				detail: `${jobs(backlog)} waiting`,
			});
		}
		if (queue.paused) {
			groups.paused.push({
				name: queue.name,
				label,
				state,
				detail: backlog > 0 ? `${jobs(backlog)} waiting` : "no jobs waiting",
			});
		}
		if (queue.counts.failed > 0) {
			groups.failed.push({
				name: queue.name,
				label,
				state: "failed",
				detail:
					queue.counts.failed === 1
						? "1 failed job"
						: `${COUNT.format(queue.counts.failed)} failed jobs`,
			});
		}
	}
	return (["stalled", "failed", "paused"] as const).flatMap((id) =>
		groups[id].length === 0
			? []
			: [
					{
						id,
						tone: GROUP_TONE[id],
						text: GROUP_TEXT[id](groups[id].length),
						queues: groups[id],
					},
				],
	);
};

const SPARK_BAR = 4;
const SPARK_GAP = 1;
const SPARK_HEIGHT = 24;

/** Completed stacked under failed, one bar per hour, scaled to `peak` so rows compare. */
export const QueueSparkline = ({
	hourly,
	label,
	peak,
}: {
	hourly: ReadonlyArray<HourlyCounts>;
	label: string;
	peak: number;
}): ReactElement => {
	const width = Math.max(
		1,
		hourly.length * (SPARK_BAR + SPARK_GAP) - SPARK_GAP,
	);
	const scale = Math.max(1, peak);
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
						: Math.max(1, (hour.completed / scale) * SPARK_HEIGHT);
				const failed =
					hour.failed === 0
						? 0
						: Math.max(1, (hour.failed / scale) * SPARK_HEIGHT);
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

export const QueueStatusLabel = ({
	queue,
}: {
	queue: OverviewQueue;
}): ReactElement => {
	const { label, tone } = QUEUE_STATUS[queueStatus(queue)];
	return (
		<span className="jobs-status" data-tone={tone}>
			<span className="jobs-status__dot" aria-hidden="true" />
			{label}
		</span>
	);
};

export const QueueWorkers = ({
	queue,
}: {
	queue: OverviewQueue;
}): ReactElement =>
	queue.workers === null ? (
		<span className="domain-cell--muted" title="Worker count unavailable">
			—
		</span>
	) : (
		<span className="jobs-overview__plain" data-zero={queue.workers === 0}>
			{COUNT.format(queue.workers)}
		</span>
	);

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
