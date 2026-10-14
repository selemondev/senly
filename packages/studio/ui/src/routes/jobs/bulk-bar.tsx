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
import { Button } from "@senly/ui/button";
import { toast } from "@senly/ui/toast";
import { LoaderCircle, Play, RotateCcw, Trash2, X } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { useState } from "react";

import type {
	BulkAction,
	BulkResult,
	RunRow,
} from "../../../../src/lanes/jobs/contract";
import { JOBS_BULK_MAX } from "../../../../src/lanes/jobs/contract";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { useBulkJobs } from "../../lib/jobs-queries";

import "./runs.css";

export type BulkJob = Pick<RunRow, "queue" | "id" | "state">;

const COUNT = new Intl.NumberFormat();

const DONE: Record<BulkAction, (count: number) => string> = {
	retry: (count) =>
		count === 1 ? "1 job retried" : `${COUNT.format(count)} jobs retried`,
	promote: (count) =>
		count === 1
			? "1 job set to run now"
			: `${COUNT.format(count)} jobs set to run now`,
	remove: (count) =>
		count === 1 ? "1 job removed" : `${COUNT.format(count)} jobs removed`,
};

type BulkToast = { title: string; description?: string };

/** The success count leads, then the first failure's reason. */
const bulkResultToast = (action: BulkAction, result: BulkResult): BulkToast => {
	const [first] = result.failed;
	if (first === undefined) return { title: DONE[action](result.succeeded) };
	const failed = result.failed.length;
	const reason =
		failed === 1
			? `1 job failed: ${first.message}`
			: `${COUNT.format(failed)} jobs failed. First: ${first.message}`;
	return { title: DONE[action](result.succeeded), description: reason };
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
	onClick,
}: {
	label: string;
	count: number;
	total: number;
	icon: ReactNode;
	pending: boolean;
	/** Another bulk action is running. */
	busy: boolean;
	disabledReason: string | null;
	destructive?: boolean;
	onClick: () => void;
}): ReactElement => {
	// Shows how many the action reaches only when that differs from the selection.
	const text = count === total ? label : `${label} (${COUNT.format(count)})`;
	return (
		<Button
			variant={destructive ? "destructive" : "outline"}
			size="sm"
			disabled={disabledReason !== null || busy}
			focusableWhenDisabled
			aria-busy={pending}
			aria-label={
				disabledReason === null
					? undefined
					: disabledActionLabel(text, disabledReason)
			}
			onClick={onClick}
		>
			{pending ? (
				<LoaderCircle
					className="domain-spin"
					aria-hidden="true"
					data-icon="inline-start"
				/>
			) : (
				icon
			)}
			{text}
		</Button>
	);
};

/** Acts on the selected jobs: retry reaches failed ones, run now reaches delayed ones, remove reaches all. */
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

	const failed = jobs.filter((job) => job.state === "failed");
	const delayed = jobs.filter((job) => job.state === "delayed");
	const busy = running !== null;
	const removeLabel =
		jobs.length === 1
			? "Remove 1 job"
			: `Remove ${COUNT.format(jobs.length)} jobs`;

	const run = async (
		action: BulkAction,
		targets: ReadonlyArray<BulkJob>,
	): Promise<void> => {
		setRunning(action);
		const total: BulkResult = { succeeded: 0, failed: [] };
		try {
			// The lane takes at most JOBS_BULK_MAX jobs per request.
			for (let at = 0; at < targets.length; at += JOBS_BULK_MAX) {
				const result = await bulk.mutateAsync({
					action,
					jobs: targets
						.slice(at, at + JOBS_BULK_MAX)
						.map(({ queue, id }) => ({ queue, id })),
				});
				total.succeeded += result.succeeded;
				total.failed.push(...result.failed);
			}
		} catch {
			// The global mutation toast explains the error; jobs already handled still count below.
			if (total.succeeded === 0 && total.failed.length === 0) {
				setRunning(null);
				return;
			}
		}
		setRunning(null);
		setConfirming(false);
		toast(bulkResultToast(action, total));
		onClear();
	};

	return (
		<section className="job-bulk-bar" aria-label="Selected jobs">
			<span className="job-bulk-bar__count">
				{`${COUNT.format(jobs.length)} selected`}
			</span>
			<ActionButton
				label="Retry"
				count={failed.length}
				total={jobs.length}
				icon={<RotateCcw aria-hidden="true" data-icon="inline-start" />}
				pending={running === "retry"}
				busy={busy}
				disabledReason={
					readOnly
						? READ_ONLY_REASON
						: failed.length === 0
							? "no failed jobs selected"
							: null
				}
				onClick={() => void run("retry", failed)}
			/>
			<ActionButton
				label="Run now"
				count={delayed.length}
				total={jobs.length}
				icon={<Play aria-hidden="true" data-icon="inline-start" />}
				pending={running === "promote"}
				busy={busy}
				disabledReason={
					readOnly
						? READ_ONLY_REASON
						: delayed.length === 0
							? "no delayed jobs selected"
							: null
				}
				onClick={() => void run("promote", delayed)}
			/>
			<ActionButton
				label="Remove"
				count={jobs.length}
				total={jobs.length}
				icon={<Trash2 aria-hidden="true" data-icon="inline-start" />}
				pending={running === "remove"}
				busy={busy}
				disabledReason={readOnly ? READ_ONLY_REASON : null}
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
							Removed jobs leave their queues with their payloads, results and
							logs. This can’t be undone.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</AlertDialogClose>
						<Button
							variant="destructive"
							size="sm"
							disabled={busy}
							aria-busy={running === "remove"}
							onClick={() => void run("remove", jobs)}
						>
							{running === "remove" ? (
								<LoaderCircle
									className="domain-spin"
									aria-hidden="true"
									data-icon="inline-start"
								/>
							) : null}
							{removeLabel}
						</Button>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</section>
	);
};
