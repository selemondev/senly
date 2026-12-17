import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/react/alert-dialog";
import { Button } from "@senly/ui/react/button";
import { TOAST_AVOID_ATTRIBUTE, toast } from "@senly/ui/react/toast";
import { Play, RotateCcw, Trash2, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";

import type {
	BulkAction,
	BulkResult,
	RunRow,
} from "../../../../src/lanes/jobs/contract";
import {
	jobActionRefusal,
	JOBS_BULK_MAX,
} from "../../../../src/lanes/jobs/contract";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { useBulkJobs } from "../../lib/jobs-queries";

import "./runs.css";

export type BulkJob = Pick<RunRow, "queue" | "id" | "state" | "repeatJobKey">;

export const bulkTargets = (
	jobs: ReadonlyArray<BulkJob>,
): Record<BulkAction, BulkJob[]> => ({
	retry: jobs.filter((job) => jobActionRefusal("retry", job) === null),
	promote: jobs.filter((job) => jobActionRefusal("promote", job) === null),
	remove: jobs.filter((job) => jobActionRefusal("remove", job) === null),
});

const COUNT = new Intl.NumberFormat();

const jobCount = (count: number): string =>
	count === 1 ? "1 job" : `${COUNT.format(count)} jobs`;

type BulkCopy = {
	done: (jobs: string) => string;
	failed: (jobs: string) => string;
};

const COPY: Record<BulkAction, BulkCopy> = {
	retry: {
		done: (jobs) => `${jobs} retried`,
		failed: (jobs) => `Couldn't retry ${jobs}`,
	},
	promote: {
		done: (jobs) => `${jobs} set to run now`,
		failed: (jobs) => `Couldn't set ${jobs} to run now`,
	},
	remove: {
		done: (jobs) => `${jobs} removed`,
		failed: (jobs) => `Couldn't remove ${jobs}`,
	},
};

const REFRESH_HINT = "Refresh runs to see each job's current state.";

type BulkRun = {
	action: BulkAction;
	total: number;
	succeeded: number;
	failed: BulkResult["failed"];
	error: Error | null;
};

const failureText = (run: BulkRun): string => {
	const [first] = run.failed;
	if (first === undefined) {
		return run.error === null ? "" : explainDomainError(run.error).body;
	}
	const detail =
		run.succeeded === 0 && run.failed.length === run.total
			? run.failed.length === 1
				? first.message
				: `First failure: ${first.message}`
			: run.failed.length === 1
				? `1 job failed: ${first.message}`
				: `${COUNT.format(run.failed.length)} jobs failed. First failure: ${first.message}`;
	return `${detail} ${REFRESH_HINT}`;
};

const announceBulkRun = (run: BulkRun): void => {
	const copy = COPY[run.action];
	if (run.succeeded === run.total) {
		toast.success({ title: copy.done(jobCount(run.total)) });
		return;
	}
	if (run.succeeded === 0) {
		toast.error({
			title: copy.failed(jobCount(run.total)),
			description: failureText(run),
		});
		return;
	}
	toast.warning({
		title: copy.done(
			`${COUNT.format(run.succeeded)} of ${jobCount(run.total)}`,
		),
		description: failureText(run),
	});
};

const ActionButton = ({
	label,
	count,
	total,
	icon,
	pending,
	busy,
	disabledReason,
	destructive = false,
	tone,
	onClick,
}: {
	label: string;
	count: number;
	total: number;
	icon: ReactNode;
	pending: boolean;
	busy: boolean;
	disabledReason: string | null;
	destructive?: boolean;
	tone?: "info";
	onClick: () => void;
}): ReactElement => {
	const text = count === total ? label : `${label} (${COUNT.format(count)})`;
	return (
		<Button
			variant={destructive ? "destructive" : "outline"}
			data-action-tone={tone}
			size="sm"
			pending={pending}
			disabled={disabledReason !== null || busy}
			focusableWhenDisabled
			aria-label={
				disabledReason === null
					? undefined
					: disabledActionLabel(text, disabledReason)
			}
			onClick={onClick}
		>
			{icon}
			{text}
		</Button>
	);
};

export const JobsBulkBar = ({
	jobs,
	readOnly,
	onClear,
}: {
	jobs: ReadonlyArray<BulkJob>;
	readOnly: boolean;
	onClear: () => void;
}): ReactElement => {
	const bulk = useBulkJobs();
	const [running, setRunning] = useState<BulkAction | null>(null);
	const [confirming, setConfirming] = useState(false);

	const targets = bulkTargets(jobs);
	const busy = running !== null;
	const removeLabel =
		targets.remove.length === 1
			? "Remove 1 job"
			: `Remove ${COUNT.format(targets.remove.length)} jobs`;

	const run = async (
		action: BulkAction,
		targets: ReadonlyArray<BulkJob>,
	): Promise<void> => {
		setRunning(action);
		const outcome: BulkRun = {
			action,
			total: targets.length,
			succeeded: 0,
			failed: [],
			error: null,
		};
		try {
			for (let at = 0; at < targets.length; at += JOBS_BULK_MAX) {
				const result = await bulk.mutateAsync({
					action,
					jobs: targets
						.slice(at, at + JOBS_BULK_MAX)
						.map(({ queue, id }) => ({ queue, id })),
				});
				outcome.succeeded += result.succeeded;
				outcome.failed.push(...result.failed);
			}
		} catch (error) {
			outcome.error = error instanceof Error ? error : new Error(String(error));
		}
		setRunning(null);
		announceBulkRun(outcome);
		if (outcome.succeeded === 0) return;
		setConfirming(false);
		onClear();
	};

	return (
		<section
			className="job-bulk-bar"
			aria-label="Selected jobs"
			{...{ [TOAST_AVOID_ATTRIBUTE]: "" }}
		>
			<span className="job-bulk-bar__count">
				{`${COUNT.format(jobs.length)} selected`}
			</span>
			<ActionButton
				label="Retry"
				tone="info"
				count={targets.retry.length}
				total={jobs.length}
				icon={<RotateCcw aria-hidden="true" data-icon="inline-start" />}
				pending={running === "retry"}
				busy={busy}
				disabledReason={
					readOnly
						? READ_ONLY_REASON
						: targets.retry.length === 0
							? "no failed jobs selected"
							: null
				}
				onClick={() => void run("retry", targets.retry)}
			/>
			<ActionButton
				label="Run now"
				count={targets.promote.length}
				total={jobs.length}
				icon={<Play aria-hidden="true" data-icon="inline-start" />}
				pending={running === "promote"}
				busy={busy}
				disabledReason={
					readOnly
						? READ_ONLY_REASON
						: targets.promote.length === 0
							? "no delayed jobs selected"
							: null
				}
				onClick={() => void run("promote", targets.promote)}
			/>
			<ActionButton
				label="Remove"
				count={targets.remove.length}
				total={jobs.length}
				icon={<Trash2 aria-hidden="true" data-icon="inline-start" />}
				pending={running === "remove"}
				busy={busy}
				disabledReason={
					readOnly
						? READ_ONLY_REASON
						: targets.remove.length === 0
							? "every selected job is running or a scheduler's next run"
							: null
				}
				destructive
				onClick={() => setConfirming(true)}
			/>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label="Clear selection"
				onClick={onClear}
			>
				<X aria-hidden="true" />
			</Button>

			<AlertDialog open={confirming} onOpenChange={setConfirming}>
				<AlertDialogContent className="domain-write">
					<AlertDialogHeader>
						<AlertDialogTitle>{`${removeLabel}?`}</AlertDialogTitle>
						<AlertDialogDescription>
							Deletes the selected jobs, including their payloads, results and
							logs. This can't be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</AlertDialogClose>
						<Button
							variant="destructive"
							size="sm"
							pending={running === "remove"}
							disabled={busy}
							onClick={() => void run("remove", targets.remove)}
						>
							{removeLabel}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
};
