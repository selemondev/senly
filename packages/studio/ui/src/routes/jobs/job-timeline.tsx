import { Card } from "@senly/ui/react/card";
import type { ReactElement } from "react";

import type { JobDetail } from "../../../../src/lanes/jobs/contract";
import { isBacklogState } from "../../../../src/lanes/jobs/contract";
import { Field, FieldGrid } from "../../components/detail-fields";
import { TimeCell } from "../../components/time-cell";
import type { StatusTone } from "../../lib/domain-format";
import { useNow } from "../../lib/use-now";
import { formatDurationMs } from "./format";

type TimelineSpan = {
	id: "delayed" | "queued" | "run" | "retry";
	label: string;
	startMs: number;
	endMs: number;
	tone: StatusTone;
	open: boolean;
	outcome?: string;
};

type Timeline = {
	startMs: number;
	endMs: number;
	spans: TimelineSpan[];
	attempt: number;
};

const RUN_TONES: Partial<Record<JobDetail["state"], StatusTone>> = {
	completed: "positive",
	failed: "negative",
	active: "info",
};

const instant = (iso: string | null): number | null => {
	if (iso === null) return null;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? null : ms;
};

export const jobTimeline = (
	job: Pick<
		JobDetail,
		| "state"
		| "createdAt"
		| "processedAt"
		| "finishedAt"
		| "delayMs"
		| "runAt"
		| "attemptsMade"
	>,
	nowMs: number,
): Timeline => {
	const created = instant(job.createdAt) ?? nowMs;
	const started = instant(job.processedAt);
	const finished = instant(job.finishedAt);
	const attempt =
		job.state === "active"
			? job.attemptsMade + 1
			: Math.max(job.attemptsMade, 1);
	const waiting = isBacklogState(job.state);
	const spans: TimelineSpan[] = [];

	const delayEnd =
		job.delayMs !== null && job.delayMs > 0
			? (instant(job.runAt) ?? created + job.delayMs)
			: null;
	const retrying =
		started !== null &&
		finished === null &&
		(job.state === "delayed" || waiting);

	if (delayEnd !== null && !retrying) {
		spans.push({
			id: "delayed",
			label: "Delayed",
			startMs: created,
			endMs: Math.max(
				started === null ? delayEnd : Math.min(delayEnd, started),
				created,
			),
			tone: "neutral",
			open: false,
		});
	}

	const queuedFrom = retrying ? created : (delayEnd ?? created);
	const queuedTo = started ?? (waiting ? Math.max(nowMs, queuedFrom) : null);
	if (queuedTo !== null && queuedTo > queuedFrom) {
		spans.push({
			id: "queued",
			label: "Queued",
			startMs: queuedFrom,
			endMs: queuedTo,
			tone: "neutral",
			open: started === null,
		});
	}

	if (started !== null) {
		const running = finished === null && job.state === "active";
		const end = finished ?? (running ? Math.max(nowMs, started) : started);
		const failedAttempt = retrying && job.attemptsMade > 0;
		const span: TimelineSpan = {
			id: "run",
			label: attempt > 1 ? `Attempt ${attempt}` : "Run",
			startMs: started,
			endMs: end,
			tone: failedAttempt ? "negative" : (RUN_TONES[job.state] ?? "neutral"),
			open: running,
		};
		if (failedAttempt) span.outcome = "Failed";
		spans.push(span);
	}

	if (retrying && started !== null) {
		const retryEnd = delayEnd ?? (waiting ? Math.max(nowMs, started) : started);
		if (retryEnd > started) {
			spans.push({
				id: "retry",
				label:
					delayEnd === null
						? "Waiting to retry"
						: job.attemptsMade > 0
							? "Retry delay"
							: "Delayed",
				startMs: started,
				endMs: retryEnd,
				tone: "info",
				open: delayEnd === null,
			});
		}
	}

	const endMs = Math.max(created, ...spans.map((span) => span.endMs));
	return { startMs: created, endMs, spans, attempt };
};

export const JobTimeline = ({ job }: { job: JobDetail }): ReactElement => {
	const moving = job.state === "active" || isBacklogState(job.state);
	const now = useNow(moving ? 1_000 : 60_000);
	const timeline = jobTimeline(job, now.getTime());
	const total = Math.max(timeline.endMs - timeline.startMs, 1);

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Timeline</h2>
			{timeline.spans.length === 0 ? (
				<p className="domain-panel__empty">No run recorded.</p>
			) : (
				<FieldGrid>
					<Field label="Created" value={<TimeCell iso={job.createdAt} />} />
					{timeline.spans.map((span) => {
						const duration = formatDurationMs(span.endMs - span.startMs);
						return (
							<Field
								key={span.id}
								label={span.label}
								value={
									span.outcome ?? (span.open ? `${duration} so far` : duration)
								}
							/>
						);
					})}
					<Field label="Total" value={formatDurationMs(total)} />
				</FieldGrid>
			)}
		</Card>
	);
};
