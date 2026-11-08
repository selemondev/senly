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
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@senly/ui/combobox";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from "@senly/ui/input-group";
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
import { Plus, X } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement, RefObject } from "react";

import type { CustomerSummary } from "../../../../src/lanes/domain/contract";
import { SheetError } from "../../components/sheet-error";
import { useResetOnOpen } from "../../components/use-reset-on-open";
import { handshakeTimeZone } from "../../lib/domain-format";
import {
	useCreateCustomer,
	useDeleteCustomer,
	useUpdateCustomer,
} from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "./client";
import { customerName, defaultTimeZoneLabel } from "./format";
import {
	addMetadataRow,
	confirmationMatches,
	createFormDirty,
	customerEditForm,
	customerUpdatePatch,
	deleteConfirmationTarget,
	editCustomerField,
	editFormDirty,
	editMetadataRow,
	EMPTY_CUSTOMER_FORM,
	removeMetadataRow,
	timeZoneOptions,
	timeZoneRefusal,
	validateCustomerCreate,
} from "./write-form";
import type {
	CustomerEditForm,
	CustomerFormErrors,
	CustomerFormValues,
	CustomerTextField,
	EditableCustomer,
	MetadataRow,
} from "./write-form";

export const PHONE_PREFIX = "+254";

export const phoneValue = (typed: string): string => {
	const digits = typed.replace(/\D/gu, "");
	const national =
		digits.length > 9 && digits.startsWith("254") ? digits.slice(3) : digits;
	const local =
		national.length === 10 && national.startsWith("0")
			? national.slice(1)
			: national;
	return local === "" ? "" : `${PHONE_PREFIX}${local}`;
};

const FIELD_ORDER: readonly CustomerTextField[] = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
	"external_id",
	"time_zone",
];

export const metaName = (id: string, part: "key" | "value"): string =>
	`metadata.${id}.${part}`;

export type MetadataErrors = Pick<
	CustomerFormErrors,
	"metadata" | "metadataRows"
>;

const firstInvalidName = (
	order: readonly string[],
	errors: MetadataErrors,
	rows: MetadataRow[],
): string | undefined => {
	const field = order.find(
		(name) =>
			name
				.split(".")
				.reduce<unknown>(
					(node, part) =>
						typeof node === "object" && node !== null
							? (node as Record<string, unknown>)[part]
							: undefined,
					errors,
				) !== undefined,
	);
	if (field !== undefined) return field;
	const row =
		rows.find(
			(candidate) => errors.metadataRows?.[candidate.id] !== undefined,
		) ?? (errors.metadata === undefined ? undefined : rows[0]);
	return row === undefined ? undefined : metaName(row.id, "key");
};

export const useInvalidFocus = (
	order: readonly string[],
): [
	RefObject<HTMLDivElement | null>,
	(errors: MetadataErrors, rows: MetadataRow[]) => void,
] => {
	const body = useRef<HTMLDivElement>(null);
	return [
		body,
		(errors, rows) => {
			const name = firstInvalidName(order, errors, rows);
			if (name === undefined) return;
			body.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
		},
	];
};

const TextField = ({
	field,
	label,
	type = "text",
	value,
	error,
	disabled,
	full = false,
	onChange,
}: {
	field: CustomerTextField;
	label: string;
	type?: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	full?: boolean;
	onChange: (field: CustomerTextField, value: string) => void;
}): ReactElement => (
	<Field
		name={field}
		className={full ? "customer-sheet__grid--full" : undefined}
		invalid={error !== undefined}
	>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			type={type}
			value={value}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(field, event.target.value)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

export const MetadataEditor = ({
	rows,
	errors,
	disabled,
	onMetadata,
}: {
	rows: MetadataRow[];
	errors: MetadataErrors;
	disabled: boolean;
	onMetadata: (rows: MetadataRow[]) => void;
}): ReactElement => (
	<>
		<div className="customer-sheet__meta">
			{rows.length === 0 ? null : (
				<div className="customer-sheet__meta-row" aria-hidden="true">
					<span className="customer-sheet__meta-head">Key</span>
					<span className="customer-sheet__meta-head">Value</span>
				</div>
			)}
			{rows.map((row, index) => {
				const error = errors.metadataRows?.[row.id];
				const named = row.key === "" ? `entry ${index + 1}` : row.key;
				return (
					<div key={row.id} className="customer-sheet__meta-row">
						<Field name={metaName(row.id, "key")} invalid={error !== undefined}>
							<FieldControl
								value={row.key}
								aria-label={`Metadata key, ${named}`}
								disabled={disabled}
								autoComplete="off"
								spellCheck={false}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									onMetadata(
										editMetadataRow(rows, row.id, {
											key: event.target.value,
										}),
									)
								}
							/>
							<FieldError match={error !== undefined}>{error}</FieldError>
						</Field>
						<Field name={metaName(row.id, "value")}>
							<FieldControl
								value={row.value}
								aria-label={`Metadata value for ${named}`}
								disabled={disabled}
								autoComplete="off"
								spellCheck={false}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									onMetadata(
										editMetadataRow(rows, row.id, {
											value: event.target.value,
										}),
									)
								}
							/>
						</Field>
						<Button
							variant="ghost"
							size="icon"
							aria-label={`Remove metadata ${named}`}
							disabled={disabled}
							onClick={() => onMetadata(removeMetadataRow(rows, row.id))}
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
				disabled={disabled}
				onClick={() => onMetadata(addMetadataRow(rows))}
			>
				<Plus aria-hidden="true" data-icon="inline-start" />
				Add metadata
			</Button>
		</div>
		{errors.metadata === undefined ? null : (
			<Field name="metadata" invalid>
				<FieldError match>{errors.metadata}</FieldError>
			</Field>
		)}
	</>
);

const PhoneField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (field: CustomerTextField, value: string) => void;
}): ReactElement => {
	const digits = value.startsWith(PHONE_PREFIX)
		? value.slice(PHONE_PREFIX.length)
		: value;

	return (
		<Field
			name="phone_number"
			className="customer-sheet__grid--full"
			invalid={error !== undefined}
		>
			<FieldLabel>Phone</FieldLabel>
			<InputGroup>
				<FieldControl
					render={<InputGroupInput />}
					type="tel"
					inputMode="numeric"
					value={digits}
					placeholder="712345678"
					disabled={disabled}
					autoComplete="off"
					spellCheck={false}
					onChange={(event: ChangeEvent<HTMLInputElement>) =>
						onChange("phone_number", phoneValue(event.target.value))
					}
				/>
				<InputGroupAddon>
					<InputGroupText>{PHONE_PREFIX}</InputGroupText>
				</InputGroupAddon>
			</InputGroup>
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

const TimeZoneField = ({
	value,
	error,
	disabled,
	onChange,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (field: CustomerTextField, value: string) => void;
}): ReactElement => {
	const { handshake } = useConnection();
	const fallback = defaultTimeZoneLabel(handshakeTimeZone(handshake));
	const zoneLabel = (zone: string): string => (zone === "" ? fallback : zone);

	return (
		<Field
			name="time_zone"
			className="customer-sheet__grid--full"
			invalid={error !== undefined}
		>
			<FieldLabel>Time zone</FieldLabel>
			<Combobox
				items={["", ...timeZoneOptions(value)]}
				value={value}
				disabled={disabled}
				itemToStringLabel={zoneLabel}
				onValueChange={(zone: string | null) =>
					onChange("time_zone", zone ?? "")
				}
			>
				<ComboboxInput
					name="time_zone"
					aria-label="Time zone"
					aria-invalid={error !== undefined || undefined}
					translate="no"
					placeholder="Search time zones"
					autoComplete="off"
					spellCheck={false}
				/>
				<ComboboxContent>
					<ComboboxEmpty>No time zone matches that name.</ComboboxEmpty>
					<ComboboxList>
						{(zone: string) => (
							<ComboboxItem key={zone === "" ? "default" : zone} value={zone}>
								{zoneLabel(zone)}
							</ComboboxItem>
						)}
					</ComboboxList>
				</ComboboxContent>
			</Combobox>
			<FieldDescription>
				New subscriptions for this customer bill in this zone.
			</FieldDescription>
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

const CustomerSheetBody = ({
	bodyRef,
	values,
	errors,
	failure,
	disabled,
	onChange,
	onMetadata,
}: {
	bodyRef: RefObject<HTMLDivElement | null>;
	values: CustomerFormValues;
	errors: CustomerFormErrors;
	failure: Error | null;
	disabled: boolean;
	onChange: (field: CustomerTextField, value: string) => void;
	onMetadata: (rows: MetadataRow[]) => void;
}): ReactElement => (
	<div className="customer-sheet__body" ref={bodyRef}>
		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Name</h3>
			<div className="customer-sheet__grid">
				<TextField
					field="first_name"
					label="First name"
					value={values.first_name}
					error={errors.first_name}
					disabled={disabled}
					onChange={onChange}
				/>
				<TextField
					field="last_name"
					label="Last name"
					value={values.last_name}
					error={errors.last_name}
					disabled={disabled}
					onChange={onChange}
				/>
			</div>
		</div>

		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Contact</h3>
			<div className="customer-sheet__grid">
				<TextField
					field="email"
					label="Email"
					type="email"
					value={values.email}
					error={errors.email}
					disabled={disabled}
					full
					onChange={onChange}
				/>
				<PhoneField
					value={values.phone_number}
					error={errors.phone_number}
					disabled={disabled}
					onChange={onChange}
				/>
			</div>
		</div>

		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Reference</h3>
			<div className="customer-sheet__grid">
				<TextField
					field="external_id"
					label="External ID"
					value={values.external_id}
					error={errors.external_id}
					disabled={disabled}
					full
					onChange={onChange}
				/>
			</div>
		</div>

		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Billing</h3>
			<div className="customer-sheet__grid">
				<TimeZoneField
					value={values.time_zone}
					error={errors.time_zone}
					disabled={disabled}
					onChange={onChange}
				/>
			</div>
		</div>

		<div className="customer-sheet__section">
			<h3 className="customer-sheet__section-title">Metadata</h3>
			<MetadataEditor
				rows={values.metadata}
				errors={errors}
				disabled={disabled}
				onMetadata={onMetadata}
			/>
		</div>
		<SheetError error={failure} />
	</div>
);

export const DiscardGuard = ({
	open,
	onOpenChange,
	onDiscard,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDiscard: () => void;
}): ReactElement => (
	<AlertDialog open={open} onOpenChange={onOpenChange}>
		<AlertDialogContent className="domain-write">
			<AlertDialogHeader>
				<AlertDialogTitle>Discard your changes?</AlertDialogTitle>
				<AlertDialogDescription>
					This form has changes that are not saved. Closing it now throws them
					away.
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogClose render={<Button variant="outline" size="sm" />}>
					Keep editing
				</AlertDialogClose>
				<Button variant="destructive" size="sm" onClick={onDiscard}>
					Discard changes
				</Button>
			</AlertDialogFooter>
		</AlertDialogContent>
	</AlertDialog>
);

export const CustomerCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateCustomer(client, open ? "inline" : "toast");
	const [values, setValues] = useState<CustomerFormValues>(EMPTY_CUSTOMER_FORM);
	const [errors, setErrors] = useState<CustomerFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);
	useResetOnOpen(open, create);
	const zoneRefusal = timeZoneRefusal(create.error);

	const submit = (): void => {
		const verdict = validateCustomerCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, values.metadata);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (customer) => {
				toast.success({
					title: "Customer created",
					description: customerName(customer),
				});
				setValues(EMPTY_CUSTOMER_FORM);
				onOpenChange(false);
				void navigate({ to: "/customers/$id", params: { id: customer.id } });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(EMPTY_CUSTOMER_FORM);
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || create.isPending) {
			onOpenChange(next);
			return;
		}
		if (createFormDirty(values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create customer</SheetTitle>
					<SheetDescription>
						Creates a customer on this instance.
					</SheetDescription>
				</SheetHeader>
				<CustomerSheetBody
					bodyRef={body}
					values={values}
					errors={
						zoneRefusal === undefined
							? errors
							: { ...errors, time_zone: errors.time_zone ?? zoneRefusal }
					}
					failure={zoneRefusal === undefined ? create.error : null}
					disabled={create.isPending}
					onChange={(field, value) => {
						if (field === "time_zone" && zoneRefusal !== undefined) {
							create.reset();
						}
						setValues((current) => ({ ...current, [field]: value }));
					}}
					onMetadata={(rows) =>
						setValues((current) => ({ ...current, metadata: rows }))
					}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={create.isPending} onClick={submit}>
						Create customer
					</Button>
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

export const CustomerEditDialog = ({
	customer,
	open,
	onOpenChange,
}: {
	customer: EditableCustomer;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateCustomer(
		client,
		customer.id,
		open ? "inline" : "toast",
	);
	const [form, setForm] = useState<CustomerEditForm>(() =>
		customerEditForm(customer),
	);
	const [errors, setErrors] = useState<CustomerFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);
	const zoneRefusal = timeZoneRefusal(update.error);
	useResetOnOpen(open, update);

	if (seeded !== open) {
		setSeeded(open);
		if (open && !update.isPending) {
			setForm(customerEditForm(customer));
			setErrors({});
		}
	}

	const submit = (): void => {
		const verdict = customerUpdatePatch(form);
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values.metadata);
			return;
		}
		setErrors({});
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast.success({
					title: "Customer updated",
					description: customerName(saved),
				});
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(customerEditForm(customer));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next || update.isPending) {
			onOpenChange(next);
			return;
		}
		if (editFormDirty(form)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit customer</SheetTitle>
					<SheetDescription>
						Only the fields you change are sent.
					</SheetDescription>
				</SheetHeader>
				<CustomerSheetBody
					bodyRef={body}
					values={form.values}
					errors={
						zoneRefusal === undefined
							? errors
							: { ...errors, time_zone: errors.time_zone ?? zoneRefusal }
					}
					failure={zoneRefusal === undefined ? update.error : null}
					disabled={update.isPending}
					onChange={(field, value) => {
						if (field === "time_zone" && zoneRefusal !== undefined) {
							update.reset();
						}
						setForm((current) => editCustomerField(current, field, value));
					}}
					onMetadata={(rows) =>
						setForm((current) => ({
							...current,
							values: { ...current.values, metadata: rows },
						}))
					}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={update.isPending} onClick={submit}>
						Save customer
					</Button>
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

export const ConfirmDeleteDialog = ({
	open,
	onOpenChange,
	title,
	description,
	target,
	action,
	pending,
	onDelete,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description: string;
	target: string;
	action: string;
	pending: boolean;
	onDelete: () => void;
}): ReactElement => {
	const formId = useId();
	const [typed, setTyped] = useState("");
	const [attempted, setAttempted] = useState(false);
	const clear = useCallback((): void => {
		setTyped("");
		setAttempted(false);
	}, []);
	useResetOnOpen(open, { isPending: pending, reset: clear });
	const confirmed = confirmationMatches(typed, target);
	const mismatch = attempted && !confirmed;

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (pending) return;
		if (!confirmed) {
			setAttempted(true);
			return;
		}
		onDelete();
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				<form id={formId} onSubmit={submit}>
					<Field name="confirmation" invalid={mismatch}>
						<FieldLabel>{`Type ${target} to confirm`}</FieldLabel>
						<FieldControl
							value={typed}
							disabled={pending}
							autoComplete="off"
							spellCheck={false}
							translate="no"
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								setTyped(event.target.value)
							}
						/>
						<FieldError match={mismatch}>{`Type ${target} exactly`}</FieldError>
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
						pending={pending}
					>
						{action}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const CustomerDeleteDialog = ({
	customer,
	open,
	onOpenChange,
	onDeleted,
}: {
	customer: CustomerSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteCustomer(client);

	const submit = (): void => {
		remove.mutate(customer.id, {
			onSuccess: () => {
				toast.success({
					title: "Customer deleted",
					description: customerName(customer),
				});
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<ConfirmDeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Delete this customer?"
			description={`Deleting ${customerName(customer)} marks them deleted on this instance. Subscriptions and invoices they own are not removed.`}
			target={deleteConfirmationTarget(customer)}
			action="Delete customer"
			pending={remove.isPending}
			onDelete={submit}
		/>
	);
};
