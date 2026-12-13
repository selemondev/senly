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
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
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
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import { meterAggregationSchema } from "../../../../src/lanes/domain/contract";
import type { MeterSummary } from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { WriteForm } from "../../components/write-form";
import { useCreateMeter, useUpdateMeter } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import {
	AGGREGATION_LABELS,
	emptyMeterForm,
	meterCreateDirty,
	validateMeterCreate,
	validateMeterRename,
	withMeterName,
	withMeterSlug,
} from "./write-form";
import type { MeterFormValues } from "./write-form";

const TextField = ({
	name,
	label,
	value,
	error,
	disabled,
	placeholder,
	description,
	mono = false,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	placeholder?: string;
	description?: string;
	mono?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			translate={mono ? "no" : undefined}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(event.target.value)
			}
		/>
		{description === undefined || error !== undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

type ReturnFocus = {
	moved: RefObject<boolean>;
	returnFocus: () => HTMLElement | null | true;
};

const useReturnFocus = (
	open: boolean,
	landing: RefObject<HTMLElement | null>,
): ReturnFocus => {
	const moved = useRef(false);
	const opener = useRef<Element | null>(null);
	useLayoutEffect(() => {
		if (!open) return;
		moved.current = false;
		opener.current = document.activeElement;
	}, [open]);
	const returnFocus = (): HTMLElement | null | true => {
		const back = opener.current;
		const returnable =
			back instanceof HTMLElement && back.isConnected && back !== document.body;
		return moved.current || !returnable ? landing.current : true;
	};
	return { moved, returnFocus };
};

export const MeterRenameSheet = ({
	meter,
	landing,
	open,
	onOpenChange,
}: {
	meter: MeterSummary;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const { returnFocus } = useReturnFocus(open, landing);
	const client = useDomainClient();
	const update = useUpdateMeter(client, meter.id, open ? "inline" : "toast");
	const [name, setName] = useState(meter.name);
	const reseed = (): void => setName(meter.name);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: name.trim() !== meter.name,
		values: name,
		check: (next): string | undefined => {
			const verdict = validateMeterRename(meter.name, next);
			return verdict.state === "invalid" ? verdict.error : undefined;
		},
		noErrors: undefined,
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors: error, setErrors: setError, pending } = dialog;

	const submit = (): void => {
		if (pending) return;
		const verdict = validateMeterRename(meter.name, name);
		if (verdict.state === "invalid") {
			setError(verdict.error);
			return;
		}
		setError(undefined);
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (!dialog.submitted()) return;
		update.mutate(verdict.input, {
			onSuccess: (next) => {
				toast.success({ title: "Meter renamed", description: next.name });
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Dialog {...dialog.sheet}>
			<DialogContent className="domain-write" finalFocus={returnFocus}>
				<DialogHeader>
					<DialogTitle>Rename meter</DialogTitle>
					<DialogDescription>
						The event name and aggregation stay unchanged.
					</DialogDescription>
				</DialogHeader>
				<WriteForm submit={submit}>
					<div className="domain-write__body">
						<div className="customer-sheet__grid">
							<TextField
								name="name"
								label="Name"
								value={name}
								error={error}
								disabled={pending}
								onChange={setName}
							/>
						</div>
						<SheetError error={update.error} />
					</div>
					<DialogFooter>
						<DialogClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</DialogClose>
						<Button
							size="sm"
							disabled={!dialog.dirty}
							pending={pending}
							type="submit"
						>
							Rename meter
						</Button>
					</DialogFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</DialogContent>
		</Dialog>
	);
};

const COUNT = new Intl.NumberFormat("en-US");

const retireConsequence = (activePrices: number): string => {
	if (activePrices === 0) {
		return "It stops accepting new usage events. You can reactivate it later.";
	}
	if (activePrices === 1) {
		return "It stops accepting new usage events, so the 1 price that bills on it stops accruing. You can reactivate it later.";
	}
	return `It stops accepting new usage events, so the ${COUNT.format(activePrices)} prices that bill on it stop accruing. You can reactivate it later.`;
};

export const MeterActiveDialog = ({
	meter,
	activePrices,
	landing,
	open,
	onOpenChange,
}: {
	meter: MeterSummary;
	activePrices: number;
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateMeter(client, meter.id, "toast");
	const { moved, returnFocus } = useReturnFocus(open, landing);
	const [retiring, setRetiring] = useState(meter.active);
	useLayoutEffect(() => {
		if (open) setRetiring(meter.active);
	}, [open]);

	const submit = (): void => {
		update.mutate(
			{ active: !retiring },
			{
				onSuccess: (next) => {
					toast.success({
						title: next.active ? "Meter reactivated" : "Meter retired",
						description: next.name,
					});
					moved.current = true;
					onOpenChange(false);
				},
			},
		);
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write" finalFocus={returnFocus}>
				<AlertDialogHeader>
					<AlertDialogTitle>
						{retiring ? "Retire meter?" : "Reactivate meter?"}
					</AlertDialogTitle>
					<AlertDialogDescription>
						{retiring
							? retireConsequence(activePrices)
							: "It accepts new usage events again."}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant={retiring ? "destructive" : "default"}
						data-action-tone={retiring ? undefined : "success"}
						size="sm"
						pending={update.isPending}
						onClick={submit}
					>
						{retiring ? "Retire meter" : "Reactivate meter"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const MeterCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateMeter(client, open ? "inline" : "toast");
	const [values, setValues] = useState<MeterFormValues>(emptyMeterForm);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: meterCreateDirty(values),
		values,
		check: (next) => verdictErrors(validateMeterCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(emptyMeterForm()),
	});
	const { errors, setErrors, pending } = dialog;

	const submit = (): void => {
		if (pending) return;
		const verdict = validateMeterCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			return;
		}
		setErrors({});
		if (!dialog.submitted()) return;
		create.mutate(verdict.input, {
			onSuccess: (meter) => {
				toast.success({ title: "Meter created", description: meter.name });
				dialog.succeeded(() => {
					void navigate({ to: "/meters/$id", params: { id: meter.id } });
				});
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create meter</SheetTitle>
					<SheetDescription>
						You can't change the event name or aggregation later.
					</SheetDescription>
				</SheetHeader>
				<WriteForm submit={submit}>
					<div className="customer-sheet__body">
						<div className="customer-sheet__grid">
							<TextField
								name="name"
								label="Name"
								value={values.name}
								error={errors.name}
								disabled={pending}
								onChange={(name) =>
									setValues((current) => withMeterName(current, name))
								}
							/>
							<TextField
								name="slug"
								label="Slug"
								mono
								description="Filled in from the name until you edit it."
								value={values.slug}
								error={errors.slug}
								disabled={pending}
								onChange={(slug) =>
									setValues((current) => withMeterSlug(current, slug))
								}
							/>
							<TextField
								name="eventName"
								label="Event name"
								mono
								placeholder="api.call"
								description="Usage events with this name count toward the meter."
								value={values.eventName}
								error={errors.eventName}
								disabled={pending}
								onChange={(eventName) =>
									setValues((current) => ({ ...current, eventName }))
								}
							/>
							<Field name="aggregation">
								<FieldLabel>Aggregation</FieldLabel>
								<Select
									items={AGGREGATION_LABELS}
									value={values.aggregation}
									disabled={pending}
									onValueChange={(next: unknown) => {
										const parsed = meterAggregationSchema.safeParse(next);
										if (parsed.success) {
											setValues((current) => ({
												...current,
												aggregation: parsed.data,
											}));
										}
									}}
								>
									<SelectTrigger aria-label="Aggregation">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{meterAggregationSchema.options.map((option) => (
											<SelectItem key={option} value={option}>
												{AGGREGATION_LABELS[option]}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</Field>
							{values.aggregation === "COUNT" ? null : (
								<TextField
									name="aggregationProperty"
									label="Property"
									mono
									placeholder={
										values.aggregation === "UNIQUE_COUNT"
											? "user_id"
											: "quantity"
									}
									description={
										values.aggregation === "UNIQUE_COUNT"
											? "The event property whose distinct values the meter counts."
											: "The numeric event property the meter aggregates."
									}
									value={values.aggregationProperty}
									error={errors.aggregationProperty}
									disabled={pending}
									onChange={(aggregationProperty) =>
										setValues((current) => ({
											...current,
											aggregationProperty,
										}))
									}
								/>
							)}
						</div>
						<SheetError error={create.error} />
					</div>
					<SheetFooter>
						<SheetClose render={<Button variant="outline" size="sm" />}>
							Cancel
						</SheetClose>
						<Button size="sm" pending={pending} type="submit">
							Create meter
						</Button>
					</SheetFooter>
				</WriteForm>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};
