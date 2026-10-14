// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
import { Card } from "@senly/ui/card";
import type { ReactElement } from "react";

import type { JobDetail } from "../../../../src/lanes/jobs/contract";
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
	/** Still growing: the bar ends at "now", not at a recorded time. */
	open: boolean;
	/** Shown instead of the duration when the span's end was never recorded. */
	outcome?: string;
};

type Timeline = {
	startMs: number;
	endMs: number;
	spans: TimelineSpan[];
	/** The attempt the run span shows, when earlier attempts are folded into the queued span. */
	attempt: number;
};

const WAITING_STATES: Partial<Record<JobDetail["state"], true>> = {
	waiting: true,
	"waiting-children": true,
	prioritized: true,
	paused: true,
};

const RUN_TONES: Partial<Record<JobDetail["state"], StatusTone>> = {
	completed: "positive",
	failed: "negative",
	active: "warning",
};

const instant = (iso: string | null): number | null => {
	if (iso === null) return null;
	const ms = Date.parse(iso);
	return Number.isNaN(ms) ? null : ms;
};

/**
 * Created → delayed → queued → run, from the job's own stamps. BullMQ keeps only the latest
 * attempt's start, so after a retry the queued span also covers earlier attempts and their backoff.
 * A job waiting on a retry ends with that wait; its last attempt's end is not recorded.
 */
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
	const waiting = WAITING_STATES[job.state] === true;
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
		spans.push({
			id: "run",
			label: attempt > 1 ? `Attempt ${attempt}` : "Run",
			startMs: started,
			endMs: end,
			tone: failedAttempt ? "negative" : (RUN_TONES[job.state] ?? "neutral"),
			open: running,
			...(failedAttempt ? { outcome: "Failed" } : {}),
		});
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
				tone: "neutral",
				open: delayEnd === null,
			});
		}
	}

	const endMs = Math.max(created, ...spans.map((span) => span.endMs));
	return { startMs: created, endMs, spans, attempt };
};

/** A waterfall: every bar sits on one shared time axis that starts when the job was created. */
export const JobTimeline = ({ job }: { job: JobDetail }): ReactElement => {
	const moving = job.state === "active" || WAITING_STATES[job.state] === true;
	const now = useNow(moving ? 1_000 : 60_000);
	const timeline = jobTimeline(job, now.getTime());
	const total = Math.max(timeline.endMs - timeline.startMs, 1);

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Timeline</h2>
			{timeline.spans.length === 0 ? (
				<p className="domain-panel__empty">
					No run is recorded for this job yet.
				</p>
			) : (
				<div className="jobs-timeline">
					<div className="jobs-timeline__grid">
						<ol className="jobs-timeline__rows" aria-label="Job timeline">
							{timeline.spans.map((span) => {
								const offset = (span.startMs - timeline.startMs) / total;
								const width = (span.endMs - span.startMs) / total;
								const duration = formatDurationMs(span.endMs - span.startMs);
								return (
									<li key={span.id} className="jobs-timeline__row">
										<span className="jobs-timeline__label">{span.label}</span>
										<span className="jobs-timeline__track" aria-hidden="true">
											<span
												className="jobs-timeline__bar"
												data-tone={span.tone}
												data-open={span.open}
												style={{
													insetInlineStart: `${(offset * 100).toFixed(3)}%`,
													inlineSize: `${(width * 100).toFixed(3)}%`,
												}}
											/>
										</span>
										<span className="jobs-timeline__duration">
											{span.outcome ??
												(span.open ? `${duration} so far` : duration)}
										</span>
									</li>
								);
							})}
						</ol>
						<div className="jobs-timeline__axis">
							<span className="jobs-timeline__start">
								<TimeCell iso={job.createdAt} prefix="Created" />
							</span>
							<span className="jobs-timeline__total">
								{`Total ${formatDurationMs(total)}`}
							</span>
						</div>
					</div>
				</div>
			)}
			{timeline.attempt > 1 &&
			timeline.spans.some((span) => span.id === "queued") ? (
				<p className="domain-panel__empty">
					{`Queued time includes attempts 1–${String(timeline.attempt - 1)} and their backoff.`}
				</p>
			) : null}
		</Card>
	);
};
