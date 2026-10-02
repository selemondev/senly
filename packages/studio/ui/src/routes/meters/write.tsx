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
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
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
import { useLayoutEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import { meterAggregationSchema } from "../../../../src/lanes/domain/contract";
import type { MeterSummary } from "../../../../src/lanes/domain/contract";
import { useCreateMeter, useUpdateMeter } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { focusFirstInvalid } from "../invoices/write";
import { SubmitButton } from "../prices/write";
import {
	AGGREGATION_LABELS,
	emptyMeterForm,
	meterCreateDirty,
	validateMeterCreate,
	validateMeterRename,
	withMeterName,
	withMeterSlug,
} from "./write-form";
import type { MeterFormErrors, MeterFormValues } from "./write-form";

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
	/** An identifier: kept out of translation. */
	mono?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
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
		{description === undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/** Reading order of the boxes an invalid create can land in. */
const CREATE_ORDER: readonly string[] = [
	"name",
	"slug",
	"eventName",
	"aggregationProperty",
];

/**
 * Where focus goes when a meter sheet or dialog closes: back to its opener,
 * or to `landing` when there is none to return to. Opened with a key or from
 * the palette, focus was on the page body or on the palette, now gone.
 */
const useReturnFocus = (
	open: boolean,
	landing: RefObject<HTMLElement | null>,
): {
	moved: RefObject<boolean>;
	returnFocus: () => HTMLElement | null | true;
} => {
	const moved = useRef(false);
	const opener = useRef<Element | null>(null);
	// A layout effect, so it reads the focus from before the layer moves it in.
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

/**
 * Only the name changes: the event name, aggregation and property decide how
 * every price on the meter bills.
 */
export const MeterRenameSheet = ({
	meter,
	landing,
	open,
	onOpenChange,
}: {
	meter: MeterSummary;
	/** Where focus lands when the sheet was opened with a key or the palette. */
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const { returnFocus } = useReturnFocus(open, landing);
	const client = useDomainClient();
	const update = useUpdateMeter(client, meter.id);
	const [name, setName] = useState(meter.name);
	const [error, setError] = useState<string | undefined>(undefined);
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const body = useRef<HTMLDivElement>(null);

	// Seeded when the sheet opens, not on every render, so a refetch while the
	// reader types keeps their text.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setName(meter.name);
			setError(undefined);
		}
	}

	const submit = (): void => {
		if (update.isPending) return;
		const verdict = validateMeterRename(meter.name, name);
		if (verdict.state === "invalid") {
			setError(verdict.error);
			focusFirstInvalid(body, ["name"], { name: verdict.error });
			return;
		}
		setError(undefined);
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		update.mutate(verdict.input, {
			onSuccess: (next) => {
				toast({ title: "Meter renamed", description: next.name });
				onOpenChange(false);
			},
		});
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (name.trim() !== meter.name) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	const discard = (): void => {
		setDiscarding(false);
		onOpenChange(false);
	};

	const pending = update.isPending;

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent
				side="right"
				className="customer-sheet"
				finalFocus={returnFocus}
			>
				<SheetHeader>
					<SheetTitle>Rename meter</SheetTitle>
					<SheetDescription>
						Only the name changes. The event name and aggregation stay as they
						are.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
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
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Rename meter
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};

const COUNT = new Intl.NumberFormat("en-US");

/** What retiring stops: the prices billing on the meter stop accruing. */
const retireConsequence = (activePrices: number): string => {
	if (activePrices === 0) {
		return "It stops accepting new usage events. You can reactivate it later.";
	}
	if (activePrices === 1) {
		return "It stops accepting new usage events, so the 1 price that bills on it stops accruing. You can reactivate it later.";
	}
	return `It stops accepting new usage events, so the ${COUNT.format(activePrices)} prices that bill on it stop accruing. You can reactivate it later.`;
};

/** Retire and Reactivate change which events the SDK accepts, so each is confirmed. */
export const MeterActiveDialog = ({
	meter,
	activePrices,
	landing,
	open,
	onOpenChange,
}: {
	meter: MeterSummary;
	/** The active prices that bill on this meter; retiring stops them accruing. */
	activePrices: number;
	/** Where focus lands once the status moved: the button that opened it is gone. */
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateMeter(client, meter.id);
	const { moved, returnFocus } = useReturnFocus(open, landing);
	// Read once on open, so the copy does not flip when the refetched meter
	// arrives while the dialog closes.
	const [retiring, setRetiring] = useState(meter.active);
	useLayoutEffect(() => {
		if (open) setRetiring(meter.active);
	}, [open]);

	const submit = (): void => {
		update.mutate(
			{ active: !retiring },
			{
				onSuccess: (next) => {
					toast({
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
						{retiring ? "Retire this meter?" : "Reactivate this meter?"}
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
						variant="default"
						size="sm"
						disabled={update.isPending}
						aria-busy={update.isPending}
						onClick={submit}
					>
						{update.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						{retiring ? "Retire meter" : "Reactivate meter"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/**
 * A new meter, without a filter. A failed write leaves the sheet open with
 * the typed values intact; the toast the mutation cache raises explains it.
 */
export const MeterCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateMeter(client);
	const [values, setValues] = useState<MeterFormValues>(emptyMeterForm);
	const [errors, setErrors] = useState<MeterFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);

	const submit = (): void => {
		if (create.isPending) return;
		const verdict = validateMeterCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, CREATE_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (meter) => {
				toast({ title: "Meter created", description: meter.name });
				setValues(emptyMeterForm());
				onOpenChange(false);
				void navigate({ to: "/meters/$id", params: { id: meter.id } });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyMeterForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (meterCreateDirty(values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	const pending = create.isPending;

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create meter</SheetTitle>
					<SheetDescription>
						Creates a usage meter. Its event name and aggregation can't change
						later.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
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
							description="The event name your app sends with each usage event."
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
								placeholder="quantity"
								description="The numeric event property the meter aggregates."
								value={values.aggregationProperty}
								error={errors.aggregationProperty}
								disabled={pending}
								onChange={(aggregationProperty) =>
									setValues((current) => ({ ...current, aggregationProperty }))
								}
							/>
						)}
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Create meter
					</SubmitButton>
				</SheetFooter>
				<DiscardGuard
					open={discarding}
					onOpenChange={setDiscarding}
					onDiscard={discard}
				/>
			</SheetContent>
		</Sheet>
	);
};
