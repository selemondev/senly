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
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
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
import { LoaderCircle, Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement, RefObject } from "react";

import type { CustomerSummary } from "../../../../src/lanes/domain/contract";
import {
	useCreateCustomer,
	useDeleteCustomer,
	useUpdateCustomer,
} from "../../lib/queries";
import { useDomainClient } from "./client";
import { customerName } from "./format";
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
	validateCustomerCreate,
} from "./write-form";
import type {
	CustomerEditForm,
	CustomerFormErrors,
	CustomerFormValues,
	CustomerTextField,
	MetadataRow,
} from "./write-form";

/** Only the detail read carries `metadata`, so it is optional. */
type EditableCustomer = CustomerSummary & { metadata?: unknown };

/** The only country code the schema accepts, shown beside the box rather than typed. */
const PHONE_PREFIX = "+254";

/** An empty box stays empty since `+254` alone fails the schema; a pasted country code is not doubled. */
const phoneValue = (typed: string): string => {
	const digits = typed.replace(/\D/gu, "");
	const national =
		digits.length > 9 && digits.startsWith("254") ? digits.slice(3) : digits;
	// The leading 0 of 0712345678 is the trunk prefix for +254, not a subscriber digit.
	const local =
		national.length === 10 && national.startsWith("0")
			? national.slice(1)
			: national;
	return local === "" ? "" : `${PHONE_PREFIX}${local}`;
};

/** Reading order, which is also the order an invalid submit walks them in. */
const FIELD_ORDER: readonly CustomerTextField[] = [
	"first_name",
	"last_name",
	"email",
	"phone_number",
	"external_id",
];

/** Addressed by row id, not position, so removing a row leaves the others' names alone. */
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
	// Dotted names walk into nested errors, so `packageDimensions.height` is found like a flat field.
	const field = order.find(
		(name) =>
			name.split(".").reduce<unknown>(
				(node, part) =>
					typeof node === "object" && node !== null
						? // SAFETY: a non-null object; a missing key reads as undefined, meaning no error.
							(node as Record<string, unknown>)[part]
						: undefined,
				errors,
			) !== undefined,
	);
	if (field !== undefined) return field;
	const row =
		rows.find(
			(candidate) => errors.metadataRows?.[candidate.id] !== undefined,
		) ??
		// A whole-map error goes to the first row, which is the one on screen.
		(errors.metadata === undefined ? undefined : rows[0]);
	return row === undefined ? undefined : metaName(row.id, "key");
};

/** The sheet body scrolls, so focus the first invalid control, found by its `name` rather than a ref per input. */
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
	/** Spans both grid columns, for a field that owns its row. */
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

/** Keyed by id: index keys would re-key the rows below a removal and lose focus. */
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
				// Each box names its own row for screen readers, so these visible labels are hidden from them.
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
							// Named per key: a column of identical "Remove" buttons tells a screen reader nothing.
							aria-label={`Remove metadata ${named}`}
							disabled={disabled}
							onClick={() => onMetadata(removeMetadataRow(rows, row.id))}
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
				disabled={disabled}
				onClick={() => onMetadata(addMetadataRow(rows))}
			>
				<Plus size={13} aria-hidden="true" data-icon="inline-start" />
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

/** The box takes only the nine digits; state keeps the full `+254…` string the schema matches. */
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

const CustomerSheetBody = ({
	bodyRef,
	values,
	errors,
	disabled,
	onChange,
	onMetadata,
}: {
	bodyRef: RefObject<HTMLDivElement | null>;
	values: CustomerFormValues;
	errors: CustomerFormErrors;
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
			<h3 className="customer-sheet__section-title">Metadata</h3>
			<MetadataEditor
				rows={values.metadata}
				errors={errors}
				disabled={disabled}
				onMetadata={onMetadata}
			/>
		</div>
	</div>
);

/** A backdrop click or Escape is one slip from losing typed work, so a dirty form asks first. */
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
					This form has changes that were never sent. Closing it now throws them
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

/** A failed write keeps the sheet open with its values; the mutation cache raises the error toast. */
export const CustomerCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateCustomer(client);
	const [values, setValues] = useState<CustomerFormValues>(EMPTY_CUSTOMER_FORM);
	const [errors, setErrors] = useState<CustomerFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);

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
				toast({
					title: "Customer created",
					description: customerName(customer),
				});
				setValues(EMPTY_CUSTOMER_FORM);
				onOpenChange(false);
				// Land on the new customer, since the reader created them to act on them.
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
		if (next) {
			onOpenChange(true);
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
					errors={errors}
					disabled={create.isPending}
					onChange={(field, value) =>
						setValues((current) => ({ ...current, [field]: value }))
					}
					onMetadata={(rows) =>
						setValues((current) => ({ ...current, metadata: rows }))
					}
				/>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button
						size="sm"
						disabled={create.isPending}
						aria-busy={create.isPending}
						onClick={submit}
					>
						{create.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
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
	const update = useUpdateCustomer(client, customer.id);
	const [form, setForm] = useState<CustomerEditForm>(() =>
		customerEditForm(customer),
	);
	const [errors, setErrors] = useState<CustomerFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(FIELD_ORDER);

	// Re-read the row on each open: the update replaces the metadata column, so a stale map would lose keys.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(customerEditForm(customer));
			setErrors({});
		}
	}

	const submit = (): void => {
		const verdict = customerUpdatePatch(form);
		// The callable rejects an empty body, so an unchanged form just closes.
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
				toast({ title: "Customer updated", description: customerName(saved) });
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
		if (next) {
			onOpenChange(true);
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
					errors={errors}
					disabled={update.isPending}
					onChange={(field, value) =>
						setForm((current) => editCustomerField(current, field, value))
					}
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
					<Button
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
						Save changes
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

/** Delete has no undo, so the reader must type `target` before the button enables. */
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
	const confirmed = confirmationMatches(typed, target);

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		// Checked here too, so a form submit can never delete what the disabled button would not.
		if (confirmed && !pending) onDelete();
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				{/* Only the box sits in the form; the button joins by id so the dialog keeps its own layout. */}
				<form id={formId} onSubmit={submit}>
					<Field name="confirmation">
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
						disabled={!confirmed || pending}
						aria-busy={pending}
					>
						{pending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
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
				toast({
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
