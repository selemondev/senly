import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import type {
	JobCounts,
	JobListState,
	JobsOverview,
} from "../../../../src/lanes/jobs/contract";
import { JOB_BACKLOG_STATES } from "../../../../src/lanes/jobs/contract";
import { StatusBadge } from "../../components/status-badge";
import type { StatusTone } from "../../lib/domain-format";
import { queueLabel } from "./format";
import { jobStateLabel } from "./state-badge";

export type OverviewQueue = JobsOverview["queues"][number];

type HourlyCounts = OverviewQueue["hourly"][number];

const COUNT = new Intl.NumberFormat("en-US");

const HOUR_MS = 3_600_000;

const backlogCount = (counts: JobCounts): number => {
	let backlog = 0;
	for (const state of JOB_BACKLOG_STATES) backlog += counts[state];
	return backlog;
};

export const queueBacklog = (queue: OverviewQueue): number =>
	backlogCount(queue.counts);

export const backlogState = (
	queue: OverviewQueue,
): JobListState | undefined => {
	const backlog = queueBacklog(queue);
	return JOB_BACKLOG_STATES.find((state) => queue.counts[state] === backlog);
};

export const backlogBreakdown = (queue: OverviewQueue): string | undefined =>
	backlogState(queue) === undefined
		? JOB_BACKLOG_STATES.filter((state) => queue.counts[state] > 0)
				.map(
					(state) =>
						`${COUNT.format(queue.counts[state])} ${jobStateLabel(state).toLowerCase()}`,
				)
				.join(", ")
		: undefined;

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

export const hourlyWindowStart = (iso: string): string => {
	const now = Date.parse(iso);
	return new Date(
		Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS,
	).toISOString();
};

export type ThroughputHour = HourlyCounts & { start: string };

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

export const hourlyPeak = (queues: ReadonlyArray<OverviewQueue>): number => {
	let peak = 1;
	for (const queue of queues)
		for (const hour of queue.hourly)
			peak = Math.max(peak, hour.completed + hour.failed);
	return peak;
};

export type OverviewStats = {
	active: number;
	workers: number | null;
	waiting: number;
	paused: number;
	waitingQueues: number;
	delayed: number;
	delayedQueues: number;
	failed: number;
	completed: number;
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
		if (queueBacklog(queue) > 0) waitingQueues += 1;
		if (queue.counts.delayed > 0) delayedQueues += 1;
		const finished = sumHourly(queue.hourly);
		completed += finished.completed;
		failedLastDay += finished.failed;
	}
	const finished = completed + failedLastDay;
	return {
		active: overview.totals.active,
		workers,
		waiting: backlogCount(overview.totals),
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
	stalled: { label: "No workers", tone: "warning" },
	failing: { label: "Failing", tone: "negative" },
	running: { label: "Running", tone: "positive" },
	idle: { label: "Idle", tone: "neutral" },
};

const isStalled = (queue: OverviewQueue): boolean =>
	queue.workers === 0 && queueBacklog(queue) > 0 && !queue.paused;

const failedThisHour = (queue: OverviewQueue): number =>
	queue.hourly.at(-1)?.failed ?? 0;

const jobs = (count: number): string =>
	count === 1 ? "1 job" : `${COUNT.format(count)} jobs`;

export const queueStatus = (queue: OverviewQueue): QueueStatus => {
	if (queue.paused) return "paused";
	if (isStalled(queue)) return "stalled";
	if (failedThisHour(queue) > 0) return "failing";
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
		case "failing":
			return `${jobs(failedThisHour(queue))} failed this hour`;
		default:
			return undefined;
	}
};

export type AttentionQueue = {
	name: string;
	label: string;
	state?: JobListState | undefined;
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
		`${queueCount(count)} ${count === 1 ? "has" : "have"} failed jobs this hour`,
};

const GROUP_TONE: Record<AttentionGroup["id"], AttentionGroup["tone"]> = {
	stalled: "warning",
	paused: "warning",
	failed: "negative",
};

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
		const failed = failedThisHour(queue);
		if (failed > 0) {
			groups.failed.push({
				name: queue.name,
				label,
				state: "failed",
				detail: `${jobs(failed)} failed this hour`,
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
	return <StatusBadge tone={tone}>{label}</StatusBadge>;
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

export const QueueCount = ({
	queue,
	state,
	count,
	from,
}: {
	queue: OverviewQueue;
	state: JobListState | undefined;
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
			data-state={state}
			aria-label={`${COUNT.format(count)} ${state === undefined ? "waiting" : jobStateLabel(state).toLowerCase()} ${count === 1 ? "job" : "jobs"} in ${label}`}
		>
			{COUNT.format(count)}
		</Link>
	);
};
