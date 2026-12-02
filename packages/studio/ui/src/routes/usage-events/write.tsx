import { Button } from "@senly/ui/react/button";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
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
import { Plus, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { CustomerSelect } from "../../components/catalog-pickers";
import { verdictErrors } from "../../components/field-errors";
import { ACTIVE_METERS, EventNamePicker } from "../../components/meter-picker";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { useCreateUsageEvent, useMeterList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import {
	addMetadataRow,
	editMetadataRow,
	removeMetadataRow,
	withoutRowError,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { focusFirstInvalid } from "../invoices/write";
import {
	emptyUsageEventForm,
	usageEventDirty,
	validateUsageEventCreate,
	withEventName,
} from "./write-form";
import type { UsageEventFormErrors, UsageEventFormValues } from "./write-form";

const propertyName = (id: string, part: "key" | "value"): string =>
	`property.${id}.${part}`;

const countedErrorId = "usage-event-counted-property-error";

const PropertiesEditor = ({
	rows,
	errors,
	valueErrors,
	countedError,
	disabled,
	onProperties,
	onRemoved,
}: {
	rows: MetadataRow[];
	errors: Record<string, string> | undefined;
	valueErrors: Record<string, string> | undefined;
	countedError: string | undefined;
	disabled: boolean;
	onProperties: (rows: MetadataRow[]) => void;
	onRemoved: (id: string) => void;
}): ReactElement => (
	<div className="customer-sheet__meta">
		{rows.length === 0 ? null : (
			<div className="customer-sheet__meta-row" aria-hidden="true">
				<span className="customer-sheet__meta-head">Key</span>
				<span className="customer-sheet__meta-head">Value</span>
			</div>
		)}
		{rows.map((row, index) => {
			const error = errors?.[row.id];
			const valueError = valueErrors?.[row.id];
			const named = row.key === "" ? `entry ${index + 1}` : row.key;
			return (
				<div key={row.id} className="customer-sheet__meta-row">
					<Field
						name={propertyName(row.id, "key")}
						invalid={error !== undefined}
					>
						<FieldControl
							value={row.key}
							aria-label={`Property key, ${named}`}
							disabled={disabled}
							autoComplete="off"
							spellCheck={false}
							translate="no"
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								onProperties(
									editMetadataRow(rows, row.id, { key: event.target.value }),
								)
							}
						/>
						<FieldError match={error !== undefined}>{error}</FieldError>
					</Field>
					<Field
						name={propertyName(row.id, "value")}
						invalid={valueError !== undefined}
					>
						<FieldControl
							value={row.value}
							aria-label={`Property value for ${named}`}
							disabled={disabled}
							autoComplete="off"
							spellCheck={false}
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								onProperties(
									editMetadataRow(rows, row.id, { value: event.target.value }),
								)
							}
						/>
						<FieldError match={valueError !== undefined}>
							{valueError}
						</FieldError>
					</Field>
					<Button
						variant="ghost"
						size="icon"
						aria-label={`Remove property ${named}`}
						disabled={disabled}
						onClick={() => {
							onProperties(removeMetadataRow(rows, row.id));
							onRemoved(row.id);
						}}
					>
						<X aria-hidden="true" />
					</Button>
				</div>
			);
		})}
		<Button
			variant="outline"
			size="sm"
			className="customer-sheet__meta-add"
			name="property-add"
			disabled={disabled}
			aria-describedby={countedError === undefined ? undefined : countedErrorId}
			onClick={() => onProperties(addMetadataRow(rows))}
		>
			<Plus aria-hidden="true" data-icon="inline-start" />
			Add property
		</Button>
		{countedError === undefined ? null : (
			<Field name="countedProperty" invalid>
				<FieldError id={countedErrorId} match>
					{countedError}
				</FieldError>
			</Field>
		)}
	</div>
);

const invalidBoxes = (
	rows: readonly MetadataRow[],
	errors: UsageEventFormErrors,
): [name: string, error: string | undefined][] => [
	["customer", errors.customer],
	["eventName", errors.eventName],
	...rows.flatMap((row): [string, string | undefined][] => [
		[propertyName(row.id, "key"), errors.properties?.[row.id]],
		[propertyName(row.id, "value"), errors.propertyValues?.[row.id]],
	]),
	["property-add", errors.countedProperty],
	["timestamp", errors.timestamp],
];

export const UsageEventRecordSheet = ({
	open,
	onOpenChange,
	eventName,
	customerId = null,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	eventName?: string;
	customerId?: string | null;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateUsageEvent(client, open ? "inline" : "toast");
	const meterList = useMeterList(client, ACTIVE_METERS).data?.data;
	const meters = meterList ?? [];
	const start = useMemo(() => {
		const blank = { ...emptyUsageEventForm(), customerId };
		return eventName === undefined || meterList === undefined
			? blank
			: withEventName(blank, eventName, meterList);
	}, [eventName, customerId, meterList]);
	const [values, setValues] =
		useState<UsageEventFormValues>(emptyUsageEventForm);
	const opened = useRef(start);
	useEffect(() => {
		if (!open) return;
		const previous = opened.current;
		opened.current = start;
		setValues((current) =>
			usageEventDirty(current) && usageEventDirty(current, previous)
				? current
				: start,
		);
	}, [open, start]);
	const checked = useMemo(() => ({ values, meters }), [values, meters]);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: usageEventDirty(values, start),
		values: checked,
		check: (next) =>
			verdictErrors(validateUsageEventCreate(next.values, next.meters), {}),
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(emptyUsageEventForm()),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);
	const propertiesTitle = useId();
	const timestampId = useId();
	const timestampHintId = useId();
	const timestampErrorId = useId();

	const change = (
		next: (current: UsageEventFormValues) => UsageEventFormValues,
	): void => {
		setValues(next);
		dialog.edited();
	};

	const submit = (): void => {
		if (pending) return;
		const verdict = validateUsageEventCreate(values, meters);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			const boxes = invalidBoxes(values.properties, verdict.errors);
			focusFirstInvalid(
				body,
				boxes.map(([name]) => name),
				Object.fromEntries(boxes),
			);
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(
			{ ...verdict.input, idempotencyKey: dialog.idempotencyKey },
			{
				onSuccess: (event) => {
					toast.success({
						title: "Usage event recorded",
						description: event.id,
					});
					dialog.succeeded();
				},
				onError: () => dialog.failed(),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Record usage event</SheetTitle>
					<SheetDescription>
						{eventName === undefined ? (
							"Records one usage event for a customer."
						) : (
							<>
								Records one <code translate="no">{eventName}</code> event for a
								customer.
							</>
						)}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<Field
							name="customer"
							invalid={errors.customer !== undefined}
							required
						>
							<FieldLabel>Customer</FieldLabel>
							<CustomerSelect
								name="customer"
								label="Customer"
								placeholder="Search by name, email or phone"
								requireExternalId
								value={values.customerId}
								invalid={errors.customer !== undefined}
								disabled={pending}
								onValueChange={(customerId) =>
									change((current) => ({ ...current, customerId }))
								}
							/>
							<FieldError match={errors.customer !== undefined}>
								{errors.customer}
							</FieldError>
						</Field>
						<Field
							name="eventName"
							invalid={errors.eventName !== undefined}
							required
						>
							<FieldLabel>Event name</FieldLabel>
							<EventNamePicker
								name="eventName"
								value={values.eventName}
								invalid={errors.eventName !== undefined}
								disabled={pending}
								onValueChange={(eventName) =>
									change((current) => withEventName(current, eventName, meters))
								}
							/>
							<FieldError match={errors.eventName !== undefined}>
								{errors.eventName}
							</FieldError>
						</Field>
					</div>
					<div
						className="customer-sheet__section"
						role="group"
						aria-labelledby={propertiesTitle}
					>
						<h3 id={propertiesTitle} className="customer-sheet__section-title">
							Properties
						</h3>
						<PropertiesEditor
							rows={values.properties}
							errors={errors.properties}
							valueErrors={errors.propertyValues}
							countedError={errors.countedProperty}
							disabled={pending}
							onProperties={(properties) =>
								change((current) => ({ ...current, properties }))
							}
							onRemoved={(id) =>
								setErrors((current) => ({
									...current,
									properties: withoutRowError(current.properties, id),
									propertyValues: withoutRowError(current.propertyValues, id),
								}))
							}
						/>
					</div>
					<div className="customer-sheet__section">
						<Field name="timestamp" invalid={errors.timestamp !== undefined}>
							<FieldLabel htmlFor={timestampId}>Timestamp</FieldLabel>
							<DateTimePicker
								id={timestampId}
								name="timestamp"
								value={values.timestamp}
								disabled={pending}
								clearable
								invalid={errors.timestamp !== undefined}
								aria-describedby={
									errors.timestamp === undefined
										? timestampHintId
										: `${timestampHintId} ${timestampErrorId}`
								}
								onValueChange={(timestamp) =>
									change((current) => ({ ...current, timestamp }))
								}
							/>
							<FieldDescription id={timestampHintId}>
								Leave empty to record it now.
							</FieldDescription>
							<FieldError
								id={timestampErrorId}
								match={errors.timestamp !== undefined}
							>
								{errors.timestamp}
							</FieldError>
						</Field>
					</div>
					<SheetError error={create.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Record event
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};
