import { Alert, AlertDescription } from "@senly/ui/react/alert";
import { Button } from "@senly/ui/react/button";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import { Kbd } from "@senly/ui/react/kbd";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/react/sheet";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import type { UseMutationResult } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Lock } from "lucide-react";
import { useId, useRef, useState } from "react";
import type {
	ChangeEvent,
	Dispatch,
	ReactElement,
	SetStateAction,
} from "react";
import * as z from "zod";

import type { EnqueueInput, JobRef } from "../../../../src/lanes/jobs/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import type { WriteDialog } from "../../components/use-write-dialog";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { formatRelativeTime } from "../../lib/domain-format";
import { useEnqueueJob, useJobsOverview } from "../../lib/jobs-queries";
import { useConnection } from "../../shell/connection";
import { DiscardGuard } from "../customers/write";
import { focusFirstInvalid, StepperField } from "../invoices/write";

import "./enqueue.css";
import type { JobDraft } from "./enqueue-context";
import { queueLabel } from "./format";
import { templateForJob, templatesForQueue } from "./templates";
import type { JobTemplate } from "./templates";

const CUSTOM = "custom";

const PRIORITY_MAX = 2_097_152;
const ATTEMPTS_MAX = 50;
const NAME_MAX = 200;

const SUBMIT_HOTKEY = "Mod+Enter";

type EnqueueValues = {
	queue: string;
	template: string | null;
	name: string;
	payload: string;
	delay: string;
	priority: string;
	attempts: string;
};

type EnqueueErrors = Partial<
	Record<
		"queue" | "name" | "payload" | "delay" | "priority" | "attempts",
		string
	>
>;

const FIELD_ORDER: readonly string[] = [
	"queue",
	"name",
	"payload",
	"delay",
	"priority",
	"attempts",
];

const COUNT = new Intl.NumberFormat("en-US");

const jsonPayloadSchema = z.record(z.string(), z.json());
type JsonPayload = z.infer<typeof jsonPayloadSchema>;

const payloadText = (data: Readonly<EnqueueInput["data"]>): string =>
	JSON.stringify(data, null, 2);

const enqueueFormFor = (draft: JobDraft | undefined): EnqueueValues => ({
	queue: draft?.queue ?? "",
	template: null,
	name: draft?.name ?? "",
	payload: payloadText(draft?.data ?? {}),
	delay:
		draft?.delayMs === undefined || draft.delayMs <= 0
			? ""
			: String(draft.delayMs / 1_000),
	priority: draft?.priority === undefined ? "" : String(draft.priority),
	attempts: draft?.attempts === undefined ? "" : String(draft.attempts),
});

const enqueueDirty = (
	values: EnqueueValues,
	draft: JobDraft | undefined,
): boolean => {
	const seeded = enqueueFormFor(draft);
	return (
		values.queue !== seeded.queue ||
		values.name !== seeded.name ||
		values.payload !== seeded.payload ||
		values.delay !== seeded.delay ||
		values.priority !== seeded.priority ||
		values.attempts !== seeded.attempts
	);
};

const parsePayload = (
	text: string,
): { data: JsonPayload } | { error: string } => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (cause) {
		const detail = cause instanceof Error ? ` ${cause.message}` : "";
		return { error: `Enter valid JSON.${detail}` };
	}
	const result = jsonPayloadSchema.safeParse(parsed);
	if (!result.success) {
		return { error: "Enter a JSON object, such as {}." };
	}
	return { data: result.data };
};

const wholeNumber = (
	text: string,
	min: number,
	max: number,
): number | undefined | null => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	const value = Number(trimmed);
	return Number.isInteger(value) && value >= min && value <= max ? value : null;
};

const validateEnqueue = (
	values: EnqueueValues,
):
	| { state: "valid"; input: EnqueueInput }
	| { state: "invalid"; errors: EnqueueErrors } => {
	const errors: EnqueueErrors = {};
	const name = values.name.trim();
	if (values.queue === "") errors.queue = "Choose a queue";
	if (name === "" || name.length > NAME_MAX) {
		errors.name = `Enter a job name of up to ${NAME_MAX} characters.`;
	}
	const payload = parsePayload(values.payload);
	if ("error" in payload) errors.payload = payload.error;

	const delayText = values.delay.trim();
	const delaySeconds = delayText === "" ? 0 : Number(delayText);
	if (!Number.isFinite(delaySeconds) || delaySeconds < 0) {
		errors.delay = "Enter a delay of 0 seconds or more.";
	}
	const priority = wholeNumber(values.priority, 1, PRIORITY_MAX);
	if (priority === null) {
		errors.priority = `Enter a whole number from 1 to ${COUNT.format(PRIORITY_MAX)}.`;
	}
	const attempts = wholeNumber(values.attempts, 1, ATTEMPTS_MAX);
	if (attempts === null) {
		errors.attempts = `Enter a whole number from 1 to ${ATTEMPTS_MAX}.`;
	}

	if (
		Object.keys(errors).length > 0 ||
		"error" in payload ||
		priority === null ||
		attempts === null
	) {
		return { state: "invalid", errors };
	}
	const input: EnqueueInput = { queue: values.queue, name, data: payload.data };
	const delayMs = Math.round(delaySeconds * 1_000);
	if (delayMs > 0) input.delayMs = delayMs;
	if (priority !== undefined) input.priority = priority;
	if (attempts !== undefined) input.attempts = attempts;
	return { state: "valid", input };
};

const selectedTemplate = (
	values: EnqueueValues,
	templates: readonly JobTemplate[],
	key: string | undefined,
): JobTemplate | undefined => {
	if (values.template === CUSTOM) return undefined;
	if (values.template !== null) {
		return templates.find((template) => template.id === values.template);
	}
	const parsed = parsePayload(values.payload);
	return templateForJob(
		key,
		values.name,
		"data" in parsed ? parsed.data : undefined,
	);
};

const EnqueueForm = ({
	values,
	setValues,
	dialog,
	enqueue,
}: {
	values: EnqueueValues;
	setValues: Dispatch<SetStateAction<EnqueueValues>>;
	dialog: WriteDialog<EnqueueErrors>;
	enqueue: UseMutationResult<JobRef, Error, EnqueueInput>;
}): ReactElement => {
	const { handshake } = useConnection();
	const readOnly = handshake.readOnly;
	const navigate = useNavigate();
	const overview = useJobsOverview();
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);
	const payloadId = useId();
	const payloadErrorId = useId();
	const payloadHelpId = useId();

	const queues = overview.data?.queues ?? [];
	const queueItems: Record<string, string> = Object.fromEntries(
		queues.map((queue) => [queue.name, queueLabel(queue.name, queue.key)]),
	);
	if (values.queue !== "" && queueItems[values.queue] === undefined) {
		queueItems[values.queue] = queueLabel(values.queue);
	}

	const key = queues.find((summary) => summary.name === values.queue)?.key;
	const templates = templatesForQueue(key);
	const template = selectedTemplate(values, templates, key);
	const templateValue = template?.id ?? CUSTOM;
	const templateItems = {
		...Object.fromEntries(templates.map((entry) => [entry.id, entry.label])),
		[CUSTOM]: "Custom job",
	} satisfies Record<string, string>;

	const change = (patch: Partial<EnqueueValues>): void =>
		setValues((current) => ({ ...current, ...patch }));

	const applyTemplate = (next: JobTemplate): void =>
		change({
			template: next.id,
			name: next.name,
			payload: payloadText(next.data),
		});

	const changeQueue = (queue: string): void => {
		const untouched =
			template === undefined
				? values.name.trim() === "" &&
					["", "{}"].includes(values.payload.trim())
				: values.name === template.name &&
					values.payload === payloadText(template.data);
		const first = templatesForQueue(
			queues.find((summary) => summary.name === queue)?.key,
		)[0];
		if (untouched && first !== undefined) {
			setValues((current) => ({
				...current,
				queue,
				template: first.id,
				name: first.name,
				payload: payloadText(first.data),
			}));
			return;
		}
		change({ queue, template: CUSTOM });
	};

	const checkPayload = (): void => {
		const parsed = parsePayload(values.payload);
		setErrors((current) => ({
			...current,
			payload: "error" in parsed ? parsed.error : undefined,
		}));
	};

	const submit = (): void => {
		if (readOnly || pending) return;
		const verdict = validateEnqueue(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, FIELD_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		const { input } = verdict;
		dialog.submitted();
		enqueue.mutate(input, {
			onSuccess: (ref) => {
				const now = new Date();
				const runAt =
					input.delayMs === undefined
						? undefined
						: new Date(now.getTime() + input.delayMs).toISOString();
				toast.success({
					title: runAt === undefined ? "Job enqueued" : "Job scheduled",
					description:
						runAt === undefined
							? `${input.name} · ${ref.id}`
							: `${input.name} runs ${formatRelativeTime(runAt, now)}`,
					action: {
						label: "Open job",
						onClick: () => {
							void navigate({
								to: "/jobs/runs/$queue/$id",
								params: { queue: ref.queue, id: ref.id },
							});
						},
					},
				});
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<>
			<SheetHeader>
				<SheetTitle>Enqueue job</SheetTitle>
				<SheetDescription>
					Adds one job to a queue, to run now or after a delay.
				</SheetDescription>
			</SheetHeader>
			<div
				className="customer-sheet__body"
				ref={body}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						event.preventDefault();
						submit();
					}
				}}
			>
				{readOnly ? (
					<Alert role="status">
						<Lock aria-hidden="true" />
						<AlertDescription>
							{`${READ_ONLY_REASON}, so this job can't be enqueued.`}
						</AlertDescription>
					</Alert>
				) : null}
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Job</h3>
					<div className="customer-sheet__grid">
						<Field name="queue" invalid={errors.queue !== undefined} required>
							<FieldLabel>Queue</FieldLabel>
							<Select
								items={queueItems}
								value={values.queue === "" ? null : values.queue}
								disabled={pending}
								onValueChange={(next: string | null) => {
									if (next !== null && next !== values.queue) changeQueue(next);
								}}
							>
								<SelectTrigger aria-label="Queue">
									<SelectValue
										placeholder={
											overview.isPending ? "Loading queues…" : "Choose a queue"
										}
									/>
								</SelectTrigger>
								<SelectContent>
									{Object.entries(queueItems).map(([name, label]) => (
										<SelectItem key={name} value={name}>
											{label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<FieldError match={errors.queue !== undefined}>
								{errors.queue}
							</FieldError>
						</Field>
						<Field name="template">
							<FieldLabel>Job type</FieldLabel>
							<Select
								key={values.queue}
								items={templateItems}
								value={templateValue}
								disabled={pending || values.queue === ""}
								onValueChange={(next: string | null) => {
									if (next === null || next === templateValue) return;
									const picked = templates.find((entry) => entry.id === next);
									if (picked === undefined) change({ template: CUSTOM });
									else applyTemplate(picked);
								}}
							>
								<SelectTrigger aria-label="Job type">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{templates.map((entry) => (
										<SelectItem key={entry.id} value={entry.id}>
											<span className="price-sheet__option">
												<span>{entry.label}</span>
												<span
													className="price-sheet__option-hint jobs-enqueue__job-name"
													translate="no"
												>
													{entry.name}
												</span>
											</span>
										</SelectItem>
									))}
									<SelectItem value={CUSTOM}>
										<span className="price-sheet__option">
											<span>{templateItems[CUSTOM]}</span>
											<span className="price-sheet__option-hint">
												Any job name and payload
											</span>
										</span>
									</SelectItem>
								</SelectContent>
							</Select>
							<FieldDescription>
								Fills the job name and payload.
							</FieldDescription>
						</Field>
						<Field name="name" invalid={errors.name !== undefined} required>
							<FieldLabel>Job name</FieldLabel>
							<FieldControl
								value={values.name}
								disabled={pending}
								spellCheck={false}
								autoComplete="off"
								translate="no"
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									change({ name: event.target.value })
								}
							/>
							<FieldError match={errors.name !== undefined}>
								{errors.name}
							</FieldError>
						</Field>
						<Field
							name="payload"
							invalid={errors.payload !== undefined}
							required
						>
							<FieldLabel htmlFor={payloadId}>Payload</FieldLabel>
							<Textarea
								id={payloadId}
								name="payload"
								className="jobs-enqueue__payload"
								rows={12}
								value={values.payload}
								disabled={pending}
								spellCheck={false}
								autoComplete="off"
								autoCapitalize="off"
								translate="no"
								aria-required
								aria-invalid={errors.payload !== undefined}
								aria-describedby={
									errors.payload === undefined ? payloadHelpId : payloadErrorId
								}
								onChange={(event) => change({ payload: event.target.value })}
								onBlur={checkPayload}
							/>
							{errors.payload === undefined ? (
								<FieldDescription id={payloadHelpId}>
									A JSON object the job receives as its data.
								</FieldDescription>
							) : null}
							<FieldError
								id={payloadErrorId}
								match={errors.payload !== undefined}
							>
								{errors.payload}
							</FieldError>
						</Field>
					</div>
				</div>
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Options</h3>
					<p className="jobs-enqueue__note">
						Empty fields keep the queue's defaults.
					</p>
					<div className="customer-sheet__grid">
						<StepperField
							name="delay"
							label="Delay in seconds"
							description="Empty or 0 runs the job now."
							min={0}
							placeholder="0"
							value={values.delay}
							error={errors.delay}
							disabled={pending}
							onChange={(delay) => change({ delay })}
						/>
						<StepperField
							name="priority"
							label="Priority"
							description="1 runs first; larger numbers wait longer."
							min={1}
							max={PRIORITY_MAX}
							value={values.priority}
							error={errors.priority}
							disabled={pending}
							onChange={(priority) => change({ priority })}
						/>
						<StepperField
							name="attempts"
							label="Attempts"
							description="Tries before the job is marked failed."
							min={1}
							max={ATTEMPTS_MAX}
							value={values.attempts}
							error={errors.attempts}
							disabled={pending}
							onChange={(attempts) => change({ attempts })}
						/>
					</div>
				</div>
				<SheetError error={enqueue.error} />
			</div>
			<SheetFooter>
				<span
					className="jobs-enqueue__shortcut studio-shortcut"
					aria-hidden="true"
				>
					<Kbd>{formatForDisplay(SUBMIT_HOTKEY)}</Kbd>
					enqueues the job
				</span>
				<SheetClose render={<Button variant="outline" size="sm" />}>
					Cancel
				</SheetClose>
				<Button
					size="sm"
					pending={pending}
					disabled={readOnly}
					focusableWhenDisabled
					aria-keyshortcuts="Meta+Enter Control+Enter"
					aria-label={
						readOnly
							? disabledActionLabel("Enqueue job", READ_ONLY_REASON)
							: undefined
					}
					title={`Enqueue job (${formatForDisplay(SUBMIT_HOTKEY)})`}
					onClick={submit}
				>
					Enqueue job
				</Button>
			</SheetFooter>
		</>
	);
};

export const EnqueueJobSheet = ({
	open,
	onOpenChange,
	draft,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	draft: JobDraft | undefined;
}): ReactElement => {
	const enqueue = useEnqueueJob(open ? "inline" : "toast");
	const [values, setValues] = useState<EnqueueValues>(() =>
		enqueueFormFor(draft),
	);
	const reseed = (): void => setValues(enqueueFormFor(draft));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: enqueueDirty(values, draft),
		values,
		check: (next) => verdictErrors(validateEnqueue(next), {}),
		noErrors: {},
		resetRequests: enqueue.reset,
		seed: reseed,
		clearForm: reseed,
	});

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<EnqueueForm
					values={values}
					setValues={setValues}
					dialog={dialog}
					enqueue={enqueue}
				/>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};
