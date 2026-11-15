import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Badge } from "@senly/ui/badge";
import { Button, buttonVariants } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { CopyButton } from "@senly/ui/copy-button";
import { Progress } from "@senly/ui/progress";
import { Skeleton } from "@senly/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { toast } from "@senly/ui/toast";
import type { RawHotkey } from "@tanstack/react-hotkeys";
import { useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
	ChevronRight,
	CircleAlert,
	CopyPlus,
	Download,
	Play,
	RotateCw,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import * as z from "zod";

import type { JobDetail } from "../../../../src/lanes/jobs/contract";
import { jobActionRefusal } from "../../../../src/lanes/jobs/contract";
import { DetailActions } from "../../components/detail-actions";
import { Field, FieldGrid, timeValue } from "../../components/detail-fields";
import { AttentionBanner, RawDataCard } from "../../components/detail-layout";
import {
	DetailBackLink,
	DetailHeader,
	DetailPage,
	DetailSkeleton,
	DetailStamp,
	useDocumentTitle,
} from "../../components/detail-page";
import type { SkeletonCard } from "../../components/detail-page";
import { JsonCard } from "../../components/json-card";
import { StatusBadge } from "../../components/status-badge";
import { jsonText, READ_ONLY_REASON } from "../../lib/detail-copy";
import { DETAIL_LABELS } from "../../lib/detail-vocabulary";
import { formatDateTime } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import { download } from "../../lib/download";
import { JobsLaneError } from "../../lib/jobs-client";
import {
	jobsKeys,
	useJob,
	useJobLogs,
	useJobsClient,
	usePromoteJob,
	useRemoveJob,
	useRetryJob,
} from "../../lib/jobs-queries";
import { useRegisterActions } from "../../shell/action-registry";
import type { StudioAction } from "../../shell/action-registry";
import { useConnection } from "../../shell/connection";
import { DomainErrorPanel } from "../customers/errors";
import { LiveControl } from "../live-control";
import { useEnqueueSheet } from "./enqueue-context";
import type { JobDraft } from "./enqueue-context";
import { formatDurationMs, queueLabel } from "./format";
import { JobTimeline } from "./job-timeline";
import { RelatedRecords } from "./related-records";
import { initialJobRunsSearch, JOB_DETAIL_TABS } from "./search";
import type { JobDetailTab } from "./search";
import {
	attemptHistory,
	EditorSelect,
	errorHeadline,
	StackTrace,
	traceMessageLines,
	useEditorPreference,
} from "./stack-trace";
import type { Attempt, EditorId } from "./stack-trace";
import { JobStateBadge, jobStateLabel } from "./state-badge";

import "../domain.css";
import "./jobs.css";
import "./detail.css";

const route = getRouteApi("/jobs/runs/$queue/$id");

const RETRY_HOTKEY: RawHotkey = { key: "R" };
const PROMOTE_HOTKEY: RawHotkey = { key: "P" };
const CLONE_HOTKEY: RawHotkey = { key: "C" };
const EXPORT_HOTKEY: RawHotkey = { key: "E" };

const COUNT = new Intl.NumberFormat("en-US");

const SKELETON: ReadonlyArray<SkeletonCard> = [
	{ kind: "fields", title: "Details", count: 6 },
	{ kind: "json", title: "Payload" },
];

const TAB_LABELS: Record<JobDetailTab, string> = {
	payload: "Payload",
	output: "Output",
	error: "Error",
	attempts: "Attempts",
	timeline: "Timeline",
	logs: "Logs",
};

const ATTEMPT_OUTCOMES: Record<
	Attempt["outcome"],
	{ label: string; tone: StatusTone }
> = {
	failed: { label: "Failed", tone: "negative" },
	succeeded: { label: "Succeeded", tone: "positive" },
	running: { label: "Running", tone: "info" },
};

export const jobExportFileName = (queue: string, id: string): string =>
	`job-${queue}-${id}.json`.replace(/[^\w.-]+/g, "-");

const payloadObjectSchema = z.record(z.string(), z.unknown());

export const cloneDraft = (
	job: Pick<JobDetail, "queue" | "name" | "data" | "maxAttempts" | "priority">,
): JobDraft => {
	const payload = payloadObjectSchema.safeParse(job.data);
	const draft: JobDraft = { queue: job.queue, name: job.name };
	if (payload.success) draft.data = payload.data;
	if (job.maxAttempts !== null) draft.attempts = job.maxAttempts;
	if (job.priority !== null && job.priority !== 0) {
		draft.priority = job.priority;
	}
	return draft;
};

const EmptyCard = ({
	title,
	children,
}: {
	title: string;
	children: ReactNode;
}): ReactElement => (
	<Card className="domain-card">
		<div className="jobs-panel__head">
			<h2 className="domain-card__title">{title}</h2>
		</div>
		<p className="domain-panel__empty">{children}</p>
	</Card>
);

const ErrorPanel = ({
	job,
	editor,
	onEditor,
}: {
	job: JobDetail;
	editor: EditorId;
	onEditor: (next: EditorId) => void;
}): ReactElement => {
	const latest = job.stacktrace.at(-1) ?? null;
	if (latest === null && job.failedReason === null) {
		return (
			<EmptyCard title="Error">The job has no recorded failure.</EmptyCard>
		);
	}
	const headline = errorHeadline(latest, job.failedReason);
	const copySubject = latest === null ? "error message" : "stack trace";
	return (
		<Card className="domain-card">
			<div className="jobs-panel__head">
				<h2 className="domain-card__title">
					{job.state === "failed" ? "Error" : "Last error"}
				</h2>
				<div className="jobs-panel__tools">
					{latest === null ? null : (
						<EditorSelect editor={editor} onChange={onEditor} />
					)}
					<CopyButton
						value={latest ?? headline.message}
						subject={copySubject}
						aria-label={`Copy ${copySubject}`}
					>
						Copy
					</CopyButton>
				</div>
			</div>
			<Alert variant="destructive" role="note">
				<CircleAlert aria-hidden="true" />
				{headline.name === null ? (
					<AlertTitle className="jobs-error__message">
						{headline.message === "" ? "No message" : headline.message}
					</AlertTitle>
				) : (
					<>
						<AlertTitle>
							<code className="jobs-error__class" translate="no">
								{headline.name}
							</code>
						</AlertTitle>
						<AlertDescription className="jobs-error__message">
							{headline.message === "" ? "No message" : headline.message}
						</AlertDescription>
					</>
				)}
			</Alert>
			{latest === null ? null : (
				<StackTrace stack={latest} editor={editor} showMessage={false} />
			)}
		</Card>
	);
};

const AttemptsPanel = ({
	job,
	attempts,
	editor,
	onEditor,
}: {
	job: JobDetail;
	attempts: ReadonlyArray<Attempt>;
	editor: EditorId;
	onEditor: (next: EditorId) => void;
}): ReactElement => {
	if (attempts.length === 0) {
		return (
			<EmptyCard title="Attempts">
				The job has not run yet, so it has no attempts.
			</EmptyCard>
		);
	}
	const max = job.maxAttempts ?? 1;
	const traced = attempts.some((attempt) => attempt.stack !== null);
	return (
		<Card className="domain-card">
			<div className="jobs-panel__head">
				<h2 className="domain-card__title">Attempts</h2>
				<span className="jobs-panel__note">
					{`${COUNT.format(job.attemptsMade)} of ${COUNT.format(max)} made`}
				</span>
				{traced ? (
					<div className="jobs-panel__tools">
						<EditorSelect editor={editor} onChange={onEditor} />
					</div>
				) : null}
			</div>
			<ol className="jobs-attempts">
				{attempts.map((attempt, index) => {
					const outcome = ATTEMPT_OUTCOMES[attempt.outcome];
					const headline =
						attempt.stack === null ? null : errorHeadline(attempt.stack, null);
					const message = headline?.message ?? "";
					const errorName = headline?.name ?? null;
					return (
						<li key={attempt.number} className="jobs-attempts__item">
							<details className="jobs-attempt" open={index === 0}>
								<summary className="jobs-attempt__summary">
									<ChevronRight
										className="jobs-attempt__chevron"
										size={14}
										aria-hidden="true"
									/>
									<span className="jobs-attempt__number">
										{`Attempt ${String(attempt.number)}`}
									</span>
									<StatusBadge tone={outcome.tone}>{outcome.label}</StatusBadge>
									{message === "" ? null : (
										<span className="jobs-attempt__message" title={message}>
											{message}
										</span>
									)}
								</summary>
								<div className="jobs-attempt__body">
									{attempt.stack === null ? (
										<p className="domain-panel__empty">
											{attempt.outcome === "failed"
												? "The queue kept no stack trace for this attempt."
												: attempt.outcome === "running"
													? "This attempt is still running."
													: "This attempt finished without an error."}
										</p>
									) : (
										<>
											<div className="jobs-attempt__tools">
												{errorName === null ? null : (
													<code className="jobs-error__class" translate="no">
														{errorName}
													</code>
												)}
												<CopyButton
													value={attempt.stack}
													subject={`attempt ${String(attempt.number)} stack trace`}
													aria-label={`Copy attempt ${String(attempt.number)} stack trace`}
												>
													Copy
												</CopyButton>
											</div>
											<StackTrace
												stack={attempt.stack}
												editor={editor}
												showMessage={
													errorName === null ||
													traceMessageLines(attempt.stack) > 1
												}
											/>
										</>
									)}
								</div>
							</details>
						</li>
					);
				})}
			</ol>
		</Card>
	);
};

const LogsPanel = ({
	job,
	enabled,
}: {
	job: JobDetail;
	enabled: boolean;
}): ReactElement => {
	const [paused, setPaused] = useState(false);
	const active = job.state === "active";
	const logs = useJobLogs(job.queue, job.id, {
		enabled,
		live: active && !paused,
	});
	const lines = logs.data?.logs ?? [];
	const count = logs.data?.count ?? job.logCount;

	return (
		<Card className="domain-card" aria-busy={logs.isPending}>
			<div className="jobs-panel__head">
				<h2 className="domain-card__title">Logs</h2>
				{count === 0 ? null : (
					<span className="jobs-panel__note">
						{count === 1 ? "1 line" : `${COUNT.format(count)} lines`}
					</span>
				)}
				<div className="jobs-panel__tools">
					{active ? (
						<LiveControl
							live={!paused}
							state="open"
							subject="logs"
							onToggle={() => setPaused(!paused)}
						/>
					) : null}
					{lines.length === 0 ? null : (
						<CopyButton
							value={() => lines.join("\n")}
							subject="log lines"
							aria-label="Copy log lines"
						>
							Copy
						</CopyButton>
					)}
				</div>
			</div>
			{logs.error !== null ? (
				<DomainErrorPanel
					error={logs.error}
					onRetry={() => void logs.refetch()}
				/>
			) : logs.isPending ? (
				<div className="domain-skeleton-rows" aria-hidden="true">
					<Skeleton className="domain-line domain-line--row" />
					<Skeleton className="domain-line domain-line--row" />
				</div>
			) : lines.length === 0 ? (
				<p className="domain-panel__empty">
					{active ? "No log lines yet." : "This job has no log lines."}
				</p>
			) : (
				<>
					<ol className="jobs-logs" translate="no">
						{lines.map((line, index) => (
							<li key={`${String(index)}-${line}`} className="jobs-logs__line">
								{line}
							</li>
						))}
					</ol>
					{count > lines.length ? (
						<p className="domain-panel__empty">
							{`Showing ${COUNT.format(lines.length)} of ${COUNT.format(count)} lines.`}
						</p>
					) : null}
				</>
			)}
		</Card>
	);
};

const RemoveJobDialog = ({
	job,
	open,
	pending,
	onOpenChange,
	onRemove,
}: {
	job: JobDetail;
	open: boolean;
	pending: boolean;
	onOpenChange: (open: boolean) => void;
	onRemove: () => void;
}): ReactElement => (
	<AlertDialog open={open} onOpenChange={onOpenChange}>
		<AlertDialogContent className="domain-write">
			<AlertDialogHeader>
				<AlertDialogTitle>Remove this job?</AlertDialogTitle>
				<AlertDialogDescription>
					{`Removing ${job.name} (${job.id}) deletes it and its logs from the ${queueLabel(job.queue)} queue. This can't be undone.`}
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogClose render={<Button variant="outline" size="sm" />}>
					Cancel
				</AlertDialogClose>
				<Button
					variant="destructive"
					size="sm"
					pending={pending}
					onClick={onRemove}
				>
					Remove job
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);

const JobDetailError = ({
	back,
	error,
	onRetry,
}: {
	back: ReactNode;
	error: Error;
	onRetry: () => void;
}): ReactElement => {
	const rootRef = useRef<HTMLDivElement>(null);
	const notFound =
		error instanceof JobsLaneError &&
		(error.code === "unknown_job" || error.code === "unknown_queue");
	useDocumentTitle(null, "Jobs", notFound);
	useEffect(() => {
		if (document.activeElement?.id !== "main") return;
		rootRef.current
			?.querySelector<HTMLElement>("[data-landing]")
			?.focus({ preventScroll: true });
	}, [error]);
	return (
		<div className="domain-detail" ref={rootRef}>
			<div className="domain-detail__header">{back}</div>
			<DomainErrorPanel
				error={error}
				onRetry={notFound ? undefined : onRetry}
				headingLevel={1}
				showBack={false}
			>
				{notFound ? (
					<Link
						to="/jobs/runs"
						search={initialJobRunsSearch}
						className={buttonVariants({ variant: "outline", size: "sm" })}
					>
						Back to runs
					</Link>
				) : undefined}
			</DomainErrorPanel>
		</div>
	);
};

export const JobDetailPage = (): ReactElement => {
	const { queue, id } = route.useParams();
	const search = route.useSearch();
	const navigate = route.useNavigate();
	const { handshake } = useConnection();
	const [removed, setRemoved] = useState(false);
	const remove = useRemoveJob();
	const jobsClient = useJobsClient();
	const queryClient = useQueryClient();
	const detail = useJob(queue, id, !removed && !remove.isPending);
	const retry = useRetryJob();
	const promote = usePromoteJob();
	const { mutate: retryJob, isPending: retrying } = retry;
	const { mutate: promoteJob, isPending: promoting } = promote;
	const enqueue = useEnqueueSheet();
	const [removing, setRemoving] = useState(false);
	const [editor, setEditor] = useEditorPreference();
	const heading = useRef<HTMLHeadingElement>(null);

	const job = detail.data;
	const readOnly = handshake.readOnly;
	const retryable =
		job !== undefined && jobActionRefusal("retry", job) === null;
	const promotable =
		job !== undefined && jobActionRefusal("promote", job) === null;
	const removeBlocked =
		job === undefined ? null : jobActionRefusal("remove", job);

	const actions = useMemo<StudioAction[]>(() => {
		if (job === undefined) return [];
		const ref = { queue: job.queue, id: job.id };
		const list: StudioAction[] = [
			{
				id: "job.export",
				label: "Export job as JSON",
				group: "This page",
				hotkey: EXPORT_HOTKEY,
				keywords: ["download", "save"],
				run: () =>
					download(
						`${JSON.stringify(job, null, 2)}\n`,
						jobExportFileName(job.queue, job.id),
						"application/json",
					),
			},
		];
		if (readOnly) return list;
		list.push({
			id: "job.clone",
			label: "Clone job",
			group: "This page",
			hotkey: CLONE_HOTKEY,
			keywords: ["duplicate", "copy", "enqueue"],
			run: () => enqueue.open(cloneDraft(job)),
		});
		if (retryable) {
			list.push({
				id: "job.retry",
				label: "Retry job",
				group: "This page",
				hotkey: RETRY_HOTKEY,
				keywords: ["rerun", "requeue"],
				run: () => {
					if (retrying) return;
					retryJob(ref, {
						onSuccess: (next) =>
							toast.success({
								title: "Job retried",
								description: `${next.name} is ${jobStateLabel(next.state).toLowerCase()}.`,
							}),
					});
				},
			});
		}
		if (promotable) {
			list.push({
				id: "job.promote",
				label: "Run job now",
				group: "This page",
				hotkey: PROMOTE_HOTKEY,
				keywords: ["promote", "skip delay"],
				run: () => {
					if (promoting) return;
					promoteJob(ref, {
						onSuccess: (next) =>
							toast.success({
								title: "Job set to run now",
								description: `${next.name} is ${jobStateLabel(next.state).toLowerCase()}.`,
							}),
					});
				},
			});
		}
		if (removeBlocked === null) {
			list.push({
				id: "job.remove",
				label: "Remove job…",
				group: "This page",
				keywords: ["delete"],
				run: () => setRemoving(true),
			});
		}
		return list;
	}, [
		job,
		readOnly,
		retryable,
		promotable,
		removeBlocked,
		enqueue,
		retryJob,
		retrying,
		promoteJob,
		promoting,
	]);
	useRegisterActions(actions);

	const back = (
		<DetailBackLink to="/jobs/runs" search={initialJobRunsSearch}>
			Runs
		</DetailBackLink>
	);

	if (detail.error !== null) {
		return (
			<JobDetailError
				back={back}
				error={detail.error}
				onRetry={() => void detail.refetch()}
			/>
		);
	}
	if (job === undefined) {
		return (
			<div className="jobs-detail-loading">
				<DetailSkeleton back={back} cards={SKELETON} />
			</div>
		);
	}

	const runAction = (actionId: string): void => {
		actions.find((action) => action.id === actionId)?.run();
	};
	const writeReason = readOnly ? READ_ONLY_REASON : null;
	const tab: JobDetailTab =
		search.tab ?? (job.state === "failed" ? "error" : "payload");
	const attempts = attemptHistory(job);
	const delayed = job.state === "delayed";
	const queueLink = (
		<Link
			to="/jobs/runs"
			search={{ queue: job.queue }}
			className="domain-field__link"
			title={job.queue}
		>
			{queueLabel(job.queue)}
		</Link>
	);
	const failureText = (() => {
		const headline = errorHeadline(
			job.stacktrace.at(-1) ?? null,
			job.failedReason,
		);
		const text = [headline.name, headline.message]
			.filter((part) => part !== null && part !== "")
			.join(": ");
		return text === "" ? "No error message was recorded" : text;
	})();

	return (
		<DetailPage title={job.name} section="Jobs">
			<DetailHeader
				back={back}
				headingRef={heading}
				recordType="Job"
				title={job.name}
				status={<JobStateBadge state={job.state} />}
				statusReason={
					job.state === "failed"
						? { text: failureText, tone: "negative" }
						: delayed && job.runAt !== null
							? {
									text: `Runs at ${formatDateTime(job.runAt)}${job.testClockId === null ? "" : " (test clock time)"}.`,
								}
							: null
				}
				meta={[
					<DetailStamp key="queue" title={`Queue ${job.queue}`}>
						<Link
							to="/jobs/runs"
							search={{ queue: job.queue }}
							className="domain-field__link"
						>
							{`${queueLabel(job.queue)} queue`}
						</Link>
					</DetailStamp>,
				]}
				createdAt={job.createdAt}
				testClock={job.testClockId === null ? null : { id: job.testClockId }}
				id={job.id}
				idSubject="job ID"
				actions={
					<DetailActions
						menuLabel="More job actions"
						primary={
							retryable
								? {
										id: "retry",
										label: "Retry job",
										icon: (
											<RotateCw aria-hidden="true" data-icon="inline-start" />
										),
										disabledReason: writeReason,
										pending: retry.isPending,
										onSelect: () => runAction("job.retry"),
									}
								: promotable
									? {
											id: "promote",
											label: "Run now",
											name: "Run job now",
											icon: (
												<Play aria-hidden="true" data-icon="inline-start" />
											),
											disabledReason: writeReason,
											pending: promote.isPending,
											onSelect: () => runAction("job.promote"),
										}
									: undefined
						}
						secondary={[
							{
								id: "clone",
								label: "Clone job",
								icon: <CopyPlus aria-hidden="true" data-icon="inline-start" />,
								disabledReason: writeReason,
								onSelect: () => runAction("job.clone"),
							},
							{
								id: "export",
								label: "Export JSON",
								name: "Export job as JSON",
								icon: <Download aria-hidden="true" data-icon="inline-start" />,
								onSelect: () => runAction("job.export"),
							},
						]}
						menu={[
							{
								id: "remove",
								label: "Remove job…",
								destructive: true,
								disabledReason: writeReason ?? removeBlocked,
								onSelect: () => setRemoving(true),
							},
						]}
					/>
				}
			/>

			{job.state === "failed" ? (
				<AttentionBanner
					title="The job failed"
					action={
						tab === "error" ? undefined : (
							<Link
								to="/jobs/runs/$queue/$id"
								params={{ queue: job.queue, id: job.id }}
								search={{ tab: "error" }}
								className="domain-field__link"
							>
								Show the error
							</Link>
						)
					}
				>
					{`Attempt ${COUNT.format(job.attemptsMade)} of ${COUNT.format(job.maxAttempts ?? 1)} failed: ${failureText}.${retryable ? " Retry the job once the cause is fixed." : ""}`}
				</AttentionBanner>
			) : null}

			<Card className="domain-card jobs-details">
				<h2 className="domain-card__title">Details</h2>
				<div className="jobs-details__groups">
					<FieldGrid>
						<Field label="Queue" value={queueLink} title={job.queue} />
						<Field label="Type" value={job.type} mono hideWhenNull />
						<Field
							label="Attempts"
							value={`${COUNT.format(job.attemptsMade)} of ${COUNT.format(job.maxAttempts ?? 1)}`}
						/>
						<Field
							label="Progress"
							value={
								job.state === "active" && typeof job.progress === "number" ? (
									<span className="jobs-details__progress">
										<Progress
											value={Math.min(Math.max(job.progress, 0), 100)}
											aria-label="Job progress"
										/>
										{`${String(Math.round(job.progress))}%`}
									</span>
								) : null
							}
							hideWhenNull
						/>
						<Field
							label="Priority"
							value={
								job.priority === null || job.priority === 0
									? null
									: COUNT.format(job.priority)
							}
							hideWhenNull
						/>
						<Field
							label="Scheduler"
							mono
							truncate
							title={job.repeatJobKey ?? undefined}
							value={
								job.repeatJobKey === null ? null : (
									<Link to="/jobs/schedulers" className="domain-field__link">
										{job.repeatJobKey}
									</Link>
								)
							}
							hideWhenNull
						/>
						<Field
							label="Parent job"
							mono
							truncate
							title={job.parent?.id}
							value={
								job.parent === null ? null : (
									<Link
										to="/jobs/runs/$queue/$id"
										params={{ queue: job.parent.queue, id: job.parent.id }}
										className="domain-field__link"
									>
										{job.parent.id}
									</Link>
								)
							}
							hideWhenNull
						/>
					</FieldGrid>
					<FieldGrid>
						<Field label="Created" value={timeValue(job.createdAt)} />
						<Field
							label="Runs at"
							value={delayed ? timeValue(job.runAt) : null}
							hideWhenNull
						/>
						<Field
							label="Started"
							value={timeValue(job.processedAt)}
							hideWhenNull
						/>
						<Field
							label={DETAIL_LABELS.completed}
							value={timeValue(job.finishedAt)}
							hideWhenNull
						/>
						<Field
							label="Delay"
							value={
								delayed && job.delayMs !== null
									? formatDurationMs(job.delayMs)
									: null
							}
							hideWhenNull
						/>
						<Field
							label="Queue wait"
							value={job.waitMs === null ? null : formatDurationMs(job.waitMs)}
							hideWhenNull
						/>
						<Field
							label="Duration"
							value={
								job.durationMs === null
									? null
									: formatDurationMs(job.durationMs)
							}
							hideWhenNull
						/>
					</FieldGrid>
				</div>
			</Card>

			<RelatedRecords data={job.data} />

			<Tabs
				className="jobs-detail-tabs"
				value={tab}
				onValueChange={(next: unknown) => {
					const picked = JOB_DETAIL_TABS.find((entry) => entry === next);
					if (picked === undefined || picked === tab) return;
					void navigate({
						search: { tab: picked },
						replace: true,
						resetScroll: false,
					});
				}}
			>
				<TabsList aria-label="Job sections">
					{JOB_DETAIL_TABS.map((entry) => {
						const count =
							entry === "attempts"
								? attempts.length
								: entry === "logs"
									? job.logCount
									: null;
						return (
							<TabsTrigger key={entry} value={entry}>
								{TAB_LABELS[entry]}
								{count === null || count === 0 ? null : (
									<Badge variant="outline" className="jobs-tab-count">
										{COUNT.format(count)}
									</Badge>
								)}
							</TabsTrigger>
						);
					})}
				</TabsList>
				<TabsContent value="payload">
					{jsonText(job.data) === null ? (
						<EmptyCard title="Payload">The job carries no payload.</EmptyCard>
					) : (
						<JsonCard
							title="Payload"
							sections={[{ label: "Payload", value: job.data }]}
						/>
					)}
				</TabsContent>
				<TabsContent value="output">
					{jsonText(job.returnValue) === null ? (
						<EmptyCard title="Output">
							{job.state === "completed"
								? "The job finished without a return value."
								: job.state === "failed"
									? "The job failed, so it has no return value."
									: "The job's return value appears here once it completes."}
						</EmptyCard>
					) : (
						<JsonCard
							title="Output"
							sections={[{ label: "Output", value: job.returnValue }]}
						/>
					)}
				</TabsContent>
				<TabsContent value="error">
					<ErrorPanel job={job} editor={editor} onEditor={setEditor} />
				</TabsContent>
				<TabsContent value="attempts">
					<AttemptsPanel
						job={job}
						attempts={attempts}
						editor={editor}
						onEditor={setEditor}
					/>
				</TabsContent>
				<TabsContent value="timeline">
					<JobTimeline job={job} />
				</TabsContent>
				<TabsContent value="logs">
					<LogsPanel job={job} enabled={!removed && !remove.isPending} />
				</TabsContent>
			</Tabs>

			<RawDataCard record={job} id={job.id} />

			<RemoveJobDialog
				job={job}
				open={removing}
				pending={remove.isPending}
				onOpenChange={setRemoving}
				onRemove={() => {
					const keys = [
						jobsKeys.job(jobsClient.id, job.queue, job.id),
						jobsKeys.logs(jobsClient.id, job.queue, job.id),
					];
					for (const queryKey of keys) {
						void queryClient.cancelQueries({ queryKey });
					}
					remove.mutate(
						{ queue: job.queue, id: job.id },
						{
							onSuccess: () => {
								toast.success({ title: "Job removed", description: job.name });
								setRemoving(false);
								setRemoved(true);
								void navigate({
									to: "/jobs/runs",
									search: initialJobRunsSearch,
								});
							},
						},
					);
				}}
			/>
		</DetailPage>
	);
};
