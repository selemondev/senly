import { Button } from "@senly/ui/button";
import { DateTimePicker } from "@senly/ui/date-time-picker";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "@senly/ui/sheet";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement } from "react";

import type { TestClockSummary } from "../../../../src/lanes/domain/contract";
import { SheetError } from "../../components/sheet-error";
import { useResetOnOpen } from "../../components/use-reset-on-open";
import { useCreateTestClock, useDeleteTestClock } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { ConfirmDeleteDialog } from "../customers/write";
import { localDateTimeMs } from "../discounts/write-form";
import { localInputValue } from "./advance";

type CreateErrors = { name?: string; frozenTime?: string };

const NAME_REQUIRED = "Enter a name of up to 100 characters.";
const START_REQUIRED = "Enter the date and time the clock starts at.";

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
	const formId = useId();
	const startId = useId();
	const startErrorId = useId();
	const [name, setName] = useState("");
	const [start, setStart] = useState(() =>
		localInputValue(new Date().toISOString()),
	);
	const [errors, setErrors] = useState<CreateErrors>({});
	useResetOnOpen(open, create);

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		const trimmed = name.trim();
		const startMs = localDateTimeMs(start.trim());
		const next: CreateErrors = {};
		if (trimmed === "" || trimmed.length > 100) next.name = NAME_REQUIRED;
		if (startMs === null) next.frozenTime = START_REQUIRED;
		setErrors(next);
		if (startMs === null || next.name !== undefined) return;
		create.mutate(
			{ name: trimmed, frozenTime: new Date(startMs).toISOString() },
			{
				onSuccess: (clock) => {
					toast.success({
						title: "Test clock created",
						description: clock.name,
					});
					setName("");
					onOpenChange(false);
					void navigate({ to: "/test-clocks/$id", params: { id: clock.id } });
				},
			},
		);
	};

	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create test clock</SheetTitle>
					<SheetDescription>
						Customers created on this clock bill at its time, which moves only
						when the clock advances.
					</SheetDescription>
				</SheetHeader>
				<form id={formId} className="customer-sheet__body" onSubmit={submit}>
					<Field name="name" invalid={errors.name !== undefined}>
						<FieldLabel>Name</FieldLabel>
						<FieldControl
							value={name}
							disabled={create.isPending}
							autoComplete="off"
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								setName(event.target.value)
							}
						/>
						<FieldError match={errors.name !== undefined}>
							{errors.name}
						</FieldError>
					</Field>
					<Field name="frozen_time" invalid={errors.frozenTime !== undefined}>
						<FieldLabel htmlFor={startId}>Start time</FieldLabel>
						<DateTimePicker
							id={startId}
							value={start}
							disabled={create.isPending}
							invalid={errors.frozenTime !== undefined}
							aria-describedby={
								errors.frozenTime === undefined ? undefined : startErrorId
							}
							onValueChange={setStart}
						/>
						<FieldError
							id={startErrorId}
							match={errors.frozenTime !== undefined}
						>
							{errors.frozenTime}
						</FieldError>
					</Field>
					<SheetError error={create.error} />
				</form>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button
						type="submit"
						form={formId}
						size="sm"
						disabled={create.isPending}
						aria-busy={create.isPending}
					>
						{create.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Create test clock
					</Button>
				</SheetFooter>
			</SheetContent>
		</Sheet>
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
