import { Button } from "@senly/ui/button";
import { DateTimePicker } from "@senly/ui/date-time-picker";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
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
import { Plus, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { CustomerSelect } from "../../components/catalog-pickers";
import { ACTIVE_METERS, EventNamePicker } from "../../components/meter-picker";
import { useCreateUsageEvent, useMeterList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import {
	addMetadataRow,
	editMetadataRow,
	removeMetadataRow,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { focusFirstInvalid } from "../invoices/write";
import { SubmitButton } from "../prices/write";
import {
	emptyUsageEventForm,
	usageEventDirty,
	validateUsageEventCreate,
	withEventName,
} from "./write-form";
import type { UsageEventFormErrors, UsageEventFormValues } from "./write-form";

const propertyName = (id: string, part: "key" | "value"): string =>
	`property.${id}.${part}`;

/** One record sheet is open at a time, so a fixed id is unique on the page. */
const countedErrorId = "usage-event-counted-property-error";

/** `MetadataEditor`'s rows renamed for properties, since its labels say metadata. */
const PropertiesEditor = ({
	rows,
	errors,
	valueErrors,
	countedError,
	disabled,
	onProperties,
}: {
	rows: MetadataRow[];
	errors: Record<string, string> | undefined;
	valueErrors: Record<string, string> | undefined;
	countedError: string | undefined;
	disabled: boolean;
	onProperties: (rows: MetadataRow[]) => void;
}): ReactElement => (
	<div className="customer-sheet__meta">
		{rows.length === 0 ? null : (
			// Each box names its own row for screen readers, so these visible labels are hidden from them.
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
						// Named per key: a column of identical "Remove" buttons tells a screen reader nothing.
						aria-label={`Remove property ${named}`}
						disabled={disabled}
						onClick={() => onProperties(removeMetadataRow(rows, row.id))}
					>
						<X size={13} aria-hidden="true" />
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
			<Plus size={13} aria-hidden="true" data-icon="inline-start" />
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

/** A failed write keeps the sheet open with its values; the mutation cache raises the error toast. */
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
	const create = useCreateUsageEvent(client);
	// The same cache entry the event name picker reads.
	const meterList = useMeterList(client, ACTIVE_METERS).data?.data;
	const meters = meterList ?? [];
	// The prefill waits for the meters list, since the counted property row comes from it.
	const start = useMemo(() => {
		const blank = { ...emptyUsageEventForm(), customerId };
		return eventName === undefined || meterList === undefined
			? blank
			: withEventName(blank, eventName, meterList);
	}, [eventName, customerId, meterList]);
	const [values, setValues] =
		useState<UsageEventFormValues>(emptyUsageEventForm);
	// The prefill the open values came from, so a draft left untouched follows a new one.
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
	const [errors, setErrors] = useState<UsageEventFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);
	const propertiesTitle = useId();
	const timestampId = useId();
	const timestampHintId = useId();
	const timestampErrorId = useId();

	// A double submit reuses the key and replays one create; any edit mints a new key so the SDK
	// never checks a changed body against the old request hash.
	const [idempotencyKey, setIdempotencyKey] = useState(() =>
		crypto.randomUUID(),
	);
	useEffect(() => {
		if (open) setIdempotencyKey(crypto.randomUUID());
	}, [open]);
	const change = (
		next: (current: UsageEventFormValues) => UsageEventFormValues,
	): void => {
		setValues(next);
		setIdempotencyKey(crypto.randomUUID());
	};

	const submit = (): void => {
		if (create.isPending) return;
		const verdict = validateUsageEventCreate(values, idempotencyKey, meters);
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
		create.mutate(verdict.input, {
			onSuccess: (event) => {
				toast({ title: "Usage event recorded", description: event.id });
				setValues(emptyUsageEventForm());
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyUsageEventForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (usageEventDirty(values, start)) {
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
						<Field name="customer" invalid={errors.customer !== undefined}>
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
						<Field name="eventName" invalid={errors.eventName !== undefined}>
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
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						Record event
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
