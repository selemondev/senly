import { Button } from "@senly/ui/react/button";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/react/dialog";
import {
	Field,
	FieldControl,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type { TestClockSummary } from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { useCreateTestClock, useDeleteTestClock } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { ConfirmDeleteDialog, DiscardGuard } from "../customers/write";
import { localDateTimeMs } from "../discounts/write-form";
import { localInputValue } from "./advance";

type CreateErrors = { name?: string; frozenTime?: string };

type CreateForm = { name: string; start: string; startedAt: string };

const blankCreateForm = (): CreateForm => {
	const now = localInputValue(new Date().toISOString());
	return { name: "", start: now, startedAt: now };
};

const NAME_REQUIRED = "Enter a name of up to 100 characters.";
const START_REQUIRED = "Enter the date and time the clock starts at.";

const validateCreate = (
	form: CreateForm,
):
	| { state: "invalid"; errors: CreateErrors }
	| { state: "ready"; input: { name: string; frozenTime: string } } => {
	const name = form.name.trim();
	const startMs = localDateTimeMs(form.start.trim());
	const errors: CreateErrors = {};
	if (name === "" || name.length > 100) errors.name = NAME_REQUIRED;
	if (startMs === null) errors.frozenTime = START_REQUIRED;
	if (startMs === null || errors.name !== undefined) {
		return { state: "invalid", errors };
	}
	return {
		state: "ready",
		input: { name, frozenTime: new Date(startMs).toISOString() },
	};
};

export const TestClockCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateTestClock(client, open ? "inline" : "toast");

	const startId = useId();
	const startErrorId = useId();
	const [form, setForm] = useState(blankCreateForm);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: form.name !== "" || form.start !== form.startedAt,
		values: form,
		check: (next) => verdictErrors(validateCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setForm(blankCreateForm()),
		clearForm: () => setForm(blankCreateForm()),
	});
	const { errors, setErrors, pending } = dialog;

	const submit = (): void => {
		const verdict = validateCreate(form);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(verdict.input, {
			onSuccess: (clock) => {
				toast.success({
					title: "Test clock created",
					description: clock.name,
				});
				dialog.succeeded(() => {
					void navigate({ to: "/test-clocks/$id", params: { id: clock.id } });
				});
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Dialog {...dialog.sheet}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>Create test clock</DialogTitle>
					<DialogDescription>
						Billing for customers on this clock moves only when you advance it.
					</DialogDescription>
				</DialogHeader>
				<WriteForm submit={submit}>
					<div className="domain-write__body">
						<Field name="name" invalid={errors.name !== undefined} required>
							<FieldLabel>Name</FieldLabel>
							<FieldControl
								value={form.name}
								disabled={pending}
								autoComplete="off"
								onChange={(event: ChangeEvent<HTMLInputElement>) => {
									const name = event.target.value;
									setForm((current) => ({ ...current, name }));
								}}
							/>
							<FieldError match={errors.name !== undefined}>
								{errors.name}
							</FieldError>
						</Field>
						<Field
							name="frozen_time"
							invalid={errors.frozenTime !== undefined}
							required
						>
							<FieldLabel htmlFor={startId}>Start time</FieldLabel>
							<DateTimePicker
								id={startId}
								value={form.start}
								disabled={pending}
								invalid={errors.frozenTime !== undefined}
								aria-describedby={
									errors.frozenTime === undefined ? undefined : startErrorId
								}
								onValueChange={(start) =>
									setForm((current) => ({ ...current, start }))
								}
							/>
							<FieldError
								id={startErrorId}
								match={errors.frozenTime !== undefined}
							>
								{errors.frozenTime}
							</FieldError>
						</Field>
						<SheetError error={create.error} />
					</div>
					<DialogFooter>
						<DialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</DialogClose>
						<Button type="submit" size="sm" pending={pending}>
							Create test clock
						</Button>
					</DialogFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</DialogContent>
		</Dialog>
	);
};

export const TestClockDeleteDialog = ({
	clock,
	open,
	onOpenChange,
	onDeleted,
}: {
	clock: TestClockSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteTestClock(client);

	return (
		<ConfirmDeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Delete this test clock?"
			description={`Deleting ${clock.name} also deletes every customer on it. This can't be undone.`}
			target={clock.name}
			action="Delete test clock"
			pending={remove.isPending}
			onDelete={() => {
				remove.mutate(clock.id, {
					onSuccess: () => {
						toast.success({
							title: "Test clock deleted",
							description: clock.name,
						});
						onOpenChange(false);
						onDeleted();
					},
				});
			}}
		/>
	);
};
