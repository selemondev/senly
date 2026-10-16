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
import { Field, FieldDescription, FieldLabel } from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { toast } from "@senly/ui/toast";
import { LoaderCircle, Pause, Play } from "lucide-react";
import { useId, useState } from "react";
import type { FormEvent, ReactElement } from "react";
import * as z from "zod";

import type {
	CleanState,
	QueueSummary,
} from "../../../../src/lanes/jobs/contract";
import { DetailActions } from "../../components/detail-actions";
import type {
	DetailAction,
	DetailActionsSize,
	DetailMenuItem,
	MenuMutation,
} from "../../components/detail-actions";
import { READ_ONLY_REASON } from "../../lib/detail-copy";
import {
	useCleanQueue,
	usePauseQueue,
	useResumeQueue,
} from "../../lib/jobs-queries";
import { useConnection } from "../../shell/connection";
import { queueLabel } from "./format";

import "../domain.css";

type QueueActionsTarget = Pick<QueueSummary, "name" | "key" | "paused">;

const COUNT = new Intl.NumberFormat("en-US");

const CLEAN_STATES: ReadonlyArray<CleanState> = [
	"completed",
	"failed",
	"delayed",
	"waiting",
];

const graceSchema = z.enum(["0", "3600000", "86400000", "604800000"]);
type Grace = z.infer<typeof graceSchema>;

const GRACE_OPTIONS: Record<Grace, string> = {
	"0": "Any age",
	"3600000": "Older than 1 hour",
	"86400000": "Older than 1 day",
	"604800000": "Older than 7 days",
};

const GRACE_KEPT: Record<Exclude<Grace, "0">, string> = {
	"3600000": "Jobs from the last hour stay in the queue.",
	"86400000": "Jobs from the last day stay in the queue.",
	"604800000": "Jobs from the last 7 days stay in the queue.",
};

const cleanedToastTitle = (removed: number, state: CleanState): string =>
	removed === 1
		? `1 ${state} job removed`
		: `${COUNT.format(removed)} ${state} jobs removed`;

const CleanQueueDialog = ({
	queue,
	state,
	open,
	onOpenChange,
}: {
	queue: QueueActionsTarget;
	state: CleanState;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const clean = useCleanQueue();
	const formId = useId();
	const [grace, setGrace] = useState<Grace>("0");
	const label = queueLabel(queue.name, queue.key);

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (clean.isPending) return;
		clean.mutate(
			{ queue: queue.name, state, graceMs: Number(grace) },
			{
				onSuccess: (result) => {
					if (result.removed === 0) {
						toast.info({
							title: `No ${state} jobs to remove`,
							description: label,
						});
					} else {
						toast.success({
							title: cleanedToastTitle(result.removed, state),
							description: label,
						});
					}
					onOpenChange(false);
				},
			},
		);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{`Clean ${state} jobs?`}</AlertDialogTitle>
					<AlertDialogDescription>
						{`Removes ${state} jobs from the ${label} queue. This can't be undone.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<form id={formId} onSubmit={submit}>
					<Field name="grace">
						<FieldLabel>Job age</FieldLabel>
						<Select
							items={GRACE_OPTIONS}
							value={grace}
							disabled={clean.isPending}
							onValueChange={(next: unknown) => {
								const parsed = graceSchema.safeParse(next);
								if (parsed.success) setGrace(parsed.data);
							}}
						>
							<SelectTrigger aria-label="Job age">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{graceSchema.options.map((value) => (
									<SelectItem key={value} value={value}>
										{GRACE_OPTIONS[value]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<FieldDescription>
							{grace === "0"
								? `Every ${state} job is removed.`
								: GRACE_KEPT[grace]}
						</FieldDescription>
					</Field>
				</form>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						type="submit"
						form={formId}
						variant="destructive"
						size="sm"
						disabled={clean.isPending}
						aria-busy={clean.isPending}
					>
						{clean.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						{`Clean ${state} jobs`}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const QueueActionsMenu = ({
	queue,
	compact = false,
	size = "sm",
}: {
	queue: QueueActionsTarget;
	compact?: boolean;
	size?: DetailActionsSize;
}): ReactElement => {
	const { handshake } = useConnection();
	const pause = usePauseQueue(compact ? "caller" : "toast");
	const resume = useResumeQueue(compact ? "caller" : "toast");
	const [cleaning, setCleaning] = useState<CleanState | null>(null);
	const [lastCleaned, setLastCleaned] = useState<CleanState>("completed");
	const [openings, setOpenings] = useState(0);
	const label = queueLabel(queue.name, queue.key);
	const readOnly = handshake.readOnly ? READ_ONLY_REASON : null;
	const toggling = pause.isPending || resume.isPending;
	const write = queue.paused ? resume : pause;

	const toggle = (): void => {
		if (!toggling) write.mutate(queue.name);
	};

	const toggleMutation: MenuMutation = {
		run: async () => {
			await write.mutateAsync(queue.name);
		},
		pending: toggling,
		loading: {
			title: queue.paused ? "Resuming queue" : "Pausing queue",
			description: label,
		},
		success: {
			title: queue.paused ? "Queue resumed" : "Queue paused",
			description: label,
		},
		failure: queue.paused ? "Couldn't resume queue" : "Couldn't pause queue",
	};

	const toggleLabel = queue.paused ? "Resume queue" : "Pause queue";
	const toggleName = `${queue.paused ? "Resume" : "Pause"} ${label} queue`;

	const cleanItems: DetailMenuItem[] = CLEAN_STATES.map((state) => ({
		id: `clean-${state}`,
		label: `Clean ${state} jobs…`,
		destructive: true,
		disabledReason: readOnly,
		onSelect: () => {
			setLastCleaned(state);
			setCleaning(state);
			setOpenings((count) => count + 1);
		},
	}));

	const toggleAction: DetailAction = {
		id: "toggle",
		label: toggleLabel,
		name: toggleName,
		icon: queue.paused ? (
			<Play aria-hidden="true" data-icon="inline-start" />
		) : (
			<Pause aria-hidden="true" data-icon="inline-start" />
		),
		disabledReason: readOnly,
		pending: toggling,
		onSelect: toggle,
	};

	const menu: DetailMenuItem[] = compact
		? [
				{
					id: "toggle",
					label: toggleLabel,
					disabledReason: readOnly,
					mutation: toggleMutation,
				},
				...cleanItems,
			]
		: cleanItems;

	return (
		<>
			<DetailActions
				secondary={compact ? [] : [toggleAction]}
				menu={menu}
				menuLabel={`Actions for the ${label} queue`}
				size={size}
			/>
			<CleanQueueDialog
				key={openings}
				queue={queue}
				state={lastCleaned}
				open={cleaning !== null}
				onOpenChange={(open) => {
					if (!open) setCleaning(null);
				}}
			/>
		</>
	);
};
