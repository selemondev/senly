// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.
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
import { Button } from "@senly/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@senly/ui/tabs";
import { toast } from "@senly/ui/toast";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { CalendarClock, LoaderCircle, Play, Repeat } from "lucide-react";
import { useMemo, useState } from "react";
import type { ReactElement } from "react";

import type {
	DelayedJob,
	JobRef,
	RepeatableScheduler,
} from "../../../../src/lanes/jobs/contract";
import type { DomainColumn } from "../../components/domain-columns";
import {
	DomainEmpty,
	DomainListTable,
} from "../../components/domain-list-table";
import { StatusBadge, StatusCell } from "../../components/status-badge";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatRelativeTime, listTimeTitle } from "../../lib/domain-format";
import {
	useJobSchedulers,
	usePromoteJob,
	useRunScheduler,
} from "../../lib/jobs-queries";
import { useNow } from "../../lib/use-now";
import { useConnection } from "../../shell/connection";
import { DomainErrorPanel } from "../customers/errors";
import { useListHotkeys } from "../use-list-hotkeys";

import "./schedulers.css";
import { formatDurationMs, queueLabel } from "./format";
import { JOB_SCHEDULER_TABS } from "./search";
import type { JobSchedulerTab } from "./search";
import { JobStateBadge } from "./state-badge";

const route = getRouteApi("/jobs/schedulers");

const COUNT = new Intl.NumberFormat();

/** Senly registers 13 schedulers at most, so the skeleton matches a full list. */
const SKELETON_ROWS = 13;

const SECONDS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** Largest unit first; a unit is used only from two of it, so 60 000 ms reads `Every 60s`, not `Every 1m`. */
const EVERY_UNITS: ReadonlyArray<[string, number]> = [
	["d", 86_400_000],
	["h", 3_600_000],
	["m", 60_000],
	["s", 1_000],
];

const formatEvery = (ms: number): string => {
	const unit = EVERY_UNITS.find(
		([, size]) => ms >= 2 * size && ms % size === 0,
	);
	return unit === undefined
		? `Every ${SECONDS.format(ms / 1_000)}s`
		: `Every ${COUNT.format(ms / unit[1])}${unit[0]}`;
};

type RepeatableRow = RepeatableScheduler & { id: string };
type DelayedRow = { id: string; job: DelayedJob };

/** Opens the job page from a toast, which renders outside the router's link context. */
type OpenJob = (ref: JobRef) => void;

/** Plain text for the line under the name, where a chip would double the row's height. */
const scheduleText = (scheduler: RepeatableScheduler): string => {
	if (scheduler.pattern !== null) {
		return scheduler.tz === null
			? scheduler.pattern
			: `${scheduler.pattern} · ${scheduler.tz}`;
	}
	return scheduler.every === null ? "—" : formatEvery(scheduler.every);
};

const ScheduleCell = ({
	scheduler,
}: {
	scheduler: RepeatableScheduler;
}): ReactElement => {
	if (scheduler.pattern !== null) {
		return (
			<span className="schedulers__schedule">
				<Badge variant="outline" translate="no">
					<CalendarClock aria-hidden="true" />
					<span className="schedulers__pattern">{scheduler.pattern}</span>
				</Badge>
				{scheduler.tz === null ? null : (
					<span className="domain-cell--muted">{scheduler.tz}</span>
				)}
			</span>
		);
	}
	if (scheduler.every === null) {
		return <span className="domain-cell--muted">—</span>;
	}
	return (
		<Badge variant="outline">
			<Repeat aria-hidden="true" />
			{formatEvery(scheduler.every)}
		</Badge>
	);
};

/** A run a few seconds late is a worker mid-poll; beyond that nothing is processing the queue. */
const OVERDUE_GRACE_MS = 10_000;

/** When a job runs next: relative while upcoming, an Overdue badge once it is past due. */
const RunTimeCell = ({
	at,
	now,
}: {
	at: string | null;
	now: Date;
}): ReactElement => {
	if (at === null) {
		return <span className="domain-cell--muted">—</span>;
	}
	const late = now.getTime() - new Date(at).getTime();
	if (late <= OVERDUE_GRACE_MS) {
		return (
			<time dateTime={at} title={listTimeTitle(at)}>
				{late > 0 ? "now" : formatRelativeTime(at, now)}
			</time>
		);
	}
	return (
		<span className="schedulers__next">
			<StatusCell
				note={
					<time dateTime={at} title={listTimeTitle(at)}>
						{formatRelativeTime(at, now)}
					</time>
				}
			>
				<StatusBadge tone="warning" title={`Due ${listTimeTitle(at)}`}>
					Overdue
				</StatusBadge>
			</StatusCell>
		</span>
	);
};

const LastRunCell = ({
	scheduler,
}: {
	scheduler: RepeatableScheduler;
}): ReactElement => {
	const run = scheduler.lastRun;
	if (run === null) return <span className="domain-cell--muted">—</span>;
	return (
		<Link
			to="/jobs/runs/$queue/$id"
			params={{ queue: scheduler.queue, id: run.id }}
			className="schedulers__last-run"
			title={run.finishedAt === null ? run.id : listTimeTitle(run.finishedAt)}
		>
			<JobStateBadge state={run.state} />
			<span className="schedulers__duration">
				{formatDurationMs(run.durationMs)}
			</span>
		</Link>
	);
};

const RunNowButton = ({
	label,
	readOnly,
	pending,
	onClick,
}: {
	label: string;
	readOnly: boolean;
	pending: boolean;
	onClick: () => void;
}): ReactElement => {
	const icon = pending ? (
		<LoaderCircle
			className="domain-spin"
			aria-hidden="true"
			data-icon="inline-start"
		/>
	) : (
		<Play aria-hidden="true" data-icon="inline-start" />
	);
	const shared = {
		variant: "outline",
		disabled: readOnly || pending,
		focusableWhenDisabled: true,
		"aria-busy": pending,
		"aria-label": readOnly
			? disabledActionLabel(label, READ_ONLY_REASON)
			: label,
		onClick,
	} as const;
	// The narrow table shows the icon-only button; CSS keeps exactly one of the two displayed.
	return (
		<div className="schedulers__run">
			<Button {...shared} size="xs" className="schedulers__run-full">
				{icon}
				Run now
			</Button>
			<Button
				{...shared}
				size="icon-xs"
				className="schedulers__run-icon"
				title={label}
			>
				{icon}
			</Button>
		</div>
	);
};

const repeatableColumns = ({
	now,
	readOnly,
	onRun,
}: {
	now: Date;
	readOnly: boolean;
	onRun: (scheduler: RepeatableScheduler) => void;
}): ReadonlyArray<DomainColumn<RepeatableRow>> => [
	{
		id: "name",
		header: "Name",
		kind: "id",
		priority: 1,
		className: "domain-rows__name schedulers__name",
		title: (scheduler) => `${scheduler.name} · ${scheduler.key}`,
		cell: (scheduler) => (
			<span className="schedulers__ident">
				<span className="schedulers__name-text" translate="no">
					{scheduler.name}
				</span>
				{scheduler.key === scheduler.name ? null : (
					<span className="schedulers__sub schedulers__key" translate="no">
						{scheduler.key}
					</span>
				)}
				{/* Shown only where the Schedule column is hidden, so narrow screens keep the schedule. */}
				<span className="schedulers__sub schedulers__name-schedule">
					{scheduleText(scheduler)}
				</span>
			</span>
		),
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 2,
		title: (scheduler) => scheduler.queue,
		cell: (scheduler) => queueLabel(scheduler.queue),
	},
	{
		id: "schedule",
		header: "Schedule",
		kind: "text",
		priority: 2,
		cell: (scheduler) => <ScheduleCell scheduler={scheduler} />,
	},
	{
		id: "next",
		header: "Next run",
		kind: "datetime",
		priority: 1,
		cell: (scheduler) => <RunTimeCell at={scheduler.nextRunAt} now={now} />,
	},
	{
		id: "last",
		header: "Last run",
		kind: "status",
		priority: 2,
		cell: (scheduler) => <LastRunCell scheduler={scheduler} />,
	},
	{
		id: "run",
		header: "Actions",
		hideHeader: true,
		kind: "text",
		priority: 1,
		cell: (scheduler) => (
			<RunNowButton
				label={`Run ${scheduler.name} now`}
				readOnly={readOnly}
				pending={false}
				onClick={() => onRun(scheduler)}
			/>
		),
	},
];

const delayedColumns = ({
	now,
	readOnly,
	promoting,
	onPromote,
}: {
	now: Date;
	readOnly: boolean;
	promoting: ReadonlySet<string>;
	onPromote: (job: DelayedJob) => void;
}): ReadonlyArray<DomainColumn<DelayedRow>> => [
	{
		id: "name",
		header: "Name",
		kind: "id",
		priority: 1,
		className: "domain-rows__name schedulers__job-name",
		title: ({ job }) => job.name,
		cell: ({ job }) => (
			<Link
				to="/jobs/runs/$queue/$id"
				params={{ queue: job.queue, id: job.id }}
				className="domain-rows__link"
				translate="no"
			>
				{job.name}
			</Link>
		),
	},
	{
		id: "type",
		header: "Type",
		kind: "id",
		priority: 2,
		cell: ({ job }) =>
			job.type === null ? (
				<span className="domain-cell__empty">—</span>
			) : (
				<span translate="no">{job.type}</span>
			),
	},
	{
		id: "queue",
		header: "Queue",
		kind: "text",
		priority: 2,
		title: ({ job }) => job.queue,
		cell: ({ job }) => queueLabel(job.queue),
	},
	{
		id: "runs-at",
		header: "Runs",
		kind: "datetime",
		priority: 1,
		cell: ({ job }) => <RunTimeCell at={job.runAt} now={now} />,
	},
	{
		id: "delay",
		header: "Delay",
		kind: "count",
		priority: 3,
		cell: ({ job }) => formatDurationMs(job.delayMs),
	},
	{
		id: "run",
		header: "Actions",
		hideHeader: true,
		kind: "text",
		priority: 1,
		cell: ({ id, job }) => (
			<RunNowButton
				label={`Run ${job.name} now`}
				readOnly={readOnly}
				pending={promoting.has(id)}
				onClick={() => onPromote(job)}
			/>
		),
	},
];

/** Runs a scheduler's job once; the schedule itself keeps its next run. */
const RunSchedulerDialog = ({
	scheduler,
	open,
	onOpenChange,
	openJob,
}: {
	scheduler: RepeatableScheduler | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	openJob: OpenJob;
}): ReactElement => {
	const run = useRunScheduler();
	const name = scheduler?.name ?? "";

	const submit = (): void => {
		if (scheduler === null || run.isPending) return;
		run.mutate(
			{ queue: scheduler.queue, key: scheduler.key },
			{
				onSuccess: (ref) => {
					toast({
						title: `${name} enqueued`,
						description: ref.id,
						actionProps: { children: "Open job", onClick: () => openJob(ref) },
					});
					onOpenChange(false);
				},
			},
		);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{`Run ${name} now`}</AlertDialogTitle>
					<AlertDialogDescription>
						{scheduler === null
							? null
							: `Adds one ${name} job to the ${queueLabel(scheduler.queue)} queue now. The schedule and its next run stay unchanged.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						size="sm"
						disabled={run.isPending}
						aria-busy={run.isPending}
						onClick={submit}
					>
						{run.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Run now
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

const TAB_LABELS: Record<JobSchedulerTab, string> = {
	repeatable: "Repeatable",
	delayed: "Delayed",
};

export const JobSchedulersPage = (): ReactElement => {
	const search = route.useSearch();
	const navigate = useNavigate();
	const tab: JobSchedulerTab = search.tab ?? "repeatable";
	const { handshake } = useConnection();
	const readOnly = handshake.readOnly;
	const schedulers = useJobSchedulers();
	const promote = usePromoteJob();
	const now = useNow(1_000);
	const [running, setRunning] = useState<{
		open: boolean;
		scheduler: RepeatableScheduler | null;
	}>({ open: false, scheduler: null });
	const [promoting, setPromoting] = useState<ReadonlySet<string>>(
		() => new Set(),
	);

	const openJob: OpenJob = (ref) => {
		void navigate({
			to: "/jobs/runs/$queue/$id",
			params: { queue: ref.queue, id: ref.id },
		});
	};

	const repeatable = useMemo<RepeatableRow[]>(
		() =>
			(schedulers.data?.repeatable ?? []).map((scheduler) => ({
				...scheduler,
				id: `${scheduler.queue}:${scheduler.key}`,
			})),
		[schedulers.data],
	);
	const delayed = useMemo<DelayedRow[]>(
		() =>
			(schedulers.data?.delayed ?? []).map((job) => ({
				id: `${job.queue}:${job.id}`,
				job,
			})),
		[schedulers.data],
	);

	const rowsRef = useListHotkeys({
		resource: "job_schedulers",
		hasRows:
			schedulers.error === null && tab === "delayed" && delayed.length > 0,
	});

	const promoteJob = (job: DelayedJob): void => {
		const rowId = `${job.queue}:${job.id}`;
		if (promoting.has(rowId)) return;
		setPromoting((current) => new Set(current).add(rowId));
		// `mutate` callbacks fire only for the latest call, so concurrent rows each await their own promise.
		promote
			.mutateAsync({ queue: job.queue, id: job.id })
			.then(() => {
				toast({
					title: `${job.name} queued to run now`,
					description: job.id,
					actionProps: {
						children: "Open job",
						onClick: () => openJob({ queue: job.queue, id: job.id }),
					},
				});
			})
			.catch(() => {
				// The mutation cache's error toast explains the failure.
			})
			.finally(() => {
				setPromoting((current) => {
					const next = new Set(current);
					next.delete(rowId);
					return next;
				});
			});
	};

	const counts: Record<JobSchedulerTab, number | undefined> = {
		repeatable: schedulers.data?.repeatable.length,
		delayed: schedulers.data?.delayed.length,
	};

	return (
		<>
			<Tabs
				className="schedulers__tabs"
				value={tab}
				onValueChange={(next: JobSchedulerTab) => {
					if (next === tab) return;
					void navigate({
						to: "/jobs/schedulers",
						search: next === "repeatable" ? {} : { tab: next },
						replace: true,
					});
				}}
			>
				<TabsList aria-label="Scheduled job views">
					{JOB_SCHEDULER_TABS.map((value) => {
						const count = counts[value];
						return (
							<TabsTrigger key={value} value={value}>
								{TAB_LABELS[value]}
								{count === undefined ? null : (
									<Badge variant="outline" className="schedulers__count">
										{COUNT.format(count)}
									</Badge>
								)}
							</TabsTrigger>
						);
					})}
				</TabsList>
			</Tabs>

			{schedulers.error !== null ? (
				<DomainErrorPanel
					error={schedulers.error}
					showBack={false}
					onRetry={() => {
						void schedulers.refetch();
					}}
				/>
			) : tab === "repeatable" ? (
				<DomainListTable
					label="Repeatable schedulers"
					columns={repeatableColumns({
						now,
						readOnly,
						onRun: (scheduler) => setRunning({ open: true, scheduler }),
					})}
					rows={repeatable}
					pending={schedulers.isPending}
					fetching={schedulers.isFetching}
					limit={SKELETON_ROWS}
					rowsRef={rowsRef}
					empty={
						<DomainEmpty
							title="No schedulers registered"
							body="Repeatable jobs appear here with their schedule, next run and last run."
						/>
					}
				/>
			) : (
				<DomainListTable
					label="Delayed jobs"
					columns={delayedColumns({
						now,
						readOnly,
						promoting,
						onPromote: promoteJob,
					})}
					rows={delayed}
					pending={schedulers.isPending}
					fetching={schedulers.isFetching}
					limit={SKELETON_ROWS}
					rowsRef={rowsRef}
					empty={
						<DomainEmpty
							title="No delayed jobs"
							body="A job enqueued with a delay waits here until its run time."
						/>
					}
				/>
			)}

			<RunSchedulerDialog
				scheduler={running.scheduler}
				open={running.open}
				onOpenChange={(open) => {
					setRunning((current) => ({ ...current, open }));
				}}
				openJob={openJob}
			/>
		</>
	);
};
