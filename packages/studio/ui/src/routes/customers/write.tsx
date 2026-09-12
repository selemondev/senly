import {
	AlertDialog,
	AlertDialogClose,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@senly/ui/alert-dialog";
import { Badge } from "@senly/ui/badge";
import { Button } from "@senly/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/dialog";
import { Field, FieldControl, FieldError, FieldLabel } from "@senly/ui/field";
import { toast } from "@senly/ui/toast";
import { useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type { CustomerSummary } from "../../../../src/lanes/domain/contract";
import {
	useCreateCustomer,
	useDeleteCustomer,
	useUpdateCustomer,
} from "../../lib/queries";
import { useDomainClient } from "./client";
import { customerName } from "./format";
import {
	confirmationMatches,
	customerEditForm,
	customerUpdatePatch,
	deleteConfirmationTarget,
	editCustomerField,
	EMPTY_CUSTOMER_FORM,
	validateCustomerCreate,
} from "./write-form";
import type {
	CustomerEditForm,
	CustomerFormErrors,
	CustomerFormValues,
} from "./write-form";

/**
 * The spec's "domain operation" marker.
 *
 * It sits in the header of every write dialog rather than on the button that
 * opens it: the reader needs to know what a write *does* at the moment they
 * confirm it, and a badge glued to a toolbar button is decoration. The
 * database lane ships no write affordance to contrast with — its executor
 * runs every statement in a read-only transaction — so the marker's job is to
 * say that this button is not a raw write, which is exactly the confusion the
 * detail page's "Open in database" link invites.
 */
export const DomainOperation = ({ call }: { call: string }): ReactElement => (
	<div className="domain-write__lane">
		<Badge variant="outline">Domain operation</Badge>
		<span className="domain-write__lane-note">
			Runs <code>{call}</code> — the same call your API serves, so validation,
			events, webhooks and ledger writes all fire. This is not a raw database
			write.
		</span>
	</div>
);

const FIELDS: [keyof CustomerFormValues, string, string][] = [
	["first_name", "First name", "text"],
	["last_name", "Last name", "text"],
	["email", "Email", "email"],
	["phone_number", "Phone", "tel"],
	["external_id", "External ID", "text"],
];

const CustomerFields = ({
	values,
	errors,
	disabled,
	onChange,
}: {
	values: CustomerFormValues;
	errors: CustomerFormErrors;
	disabled: boolean;
	onChange: (field: keyof CustomerFormValues, value: string) => void;
}): ReactElement => (
	<div className="domain-write__fields">
		{FIELDS.map(([name, label, type]) => (
			<Field key={name} name={name} invalid={errors[name] !== undefined}>
				<FieldLabel>{label}</FieldLabel>
				<FieldControl
					type={type}
					value={values[name]}
					disabled={disabled}
					autoComplete="off"
					spellCheck={false}
					onChange={(event: ChangeEvent<HTMLInputElement>) =>
						onChange(name, event.target.value)
					}
				/>
				<FieldError match={errors[name] !== undefined}>
					{errors[name]}
				</FieldError>
			</Field>
		))}
	</div>
);

/**
 * A failed write leaves the dialog open with the typed values intact — the
 * toast the mutation cache raises explains it, and closing the dialog would
 * throw away work the reader would only have to retype.
 */
export const CustomerCreateDialog = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateCustomer(client);
	const [values, setValues] = useState<CustomerFormValues>(EMPTY_CUSTOMER_FORM);
	const [errors, setErrors] = useState<CustomerFormErrors>({});

	const submit = (): void => {
		const verdict = validateCustomerCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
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
			},
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>New customer</DialogTitle>
					<DialogDescription>
						Creates a customer on this instance.
					</DialogDescription>
				</DialogHeader>
				<DomainOperation call="senly.customers.create()" />
				<CustomerFields
					values={values}
					errors={errors}
					disabled={create.isPending}
					onChange={(field, value) =>
						setValues((current) => ({ ...current, [field]: value }))
					}
				/>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</DialogClose>
					<Button size="sm" disabled={create.isPending} onClick={submit}>
						{create.isPending ? "Creating…" : "Create customer"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

export const CustomerEditDialog = ({
	customer,
	open,
	onOpenChange,
}: {
	customer: CustomerSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateCustomer(client, customer.id);
	const [form, setForm] = useState<CustomerEditForm>(() =>
		customerEditForm(customer),
	);
	const [errors, setErrors] = useState<CustomerFormErrors>({});

	const submit = (): void => {
		const verdict = customerUpdatePatch(form);
		// Nothing changed is not an error and not a request: closing is the
		// honest answer to a reader who opened the form and thought better of
		// it, and the callable refuses an empty body anyway.
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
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

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="domain-write">
				<DialogHeader>
					<DialogTitle>Edit customer</DialogTitle>
					<DialogDescription>
						Only the fields you change are sent.
					</DialogDescription>
				</DialogHeader>
				<DomainOperation call="senly.customers.update()" />
				<CustomerFields
					values={form.values}
					errors={errors}
					disabled={update.isPending}
					onChange={(field, value) =>
						setForm((current) => editCustomerField(current, field, value))
					}
				/>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</DialogClose>
					<Button size="sm" disabled={update.isPending} onClick={submit}>
						{update.isPending ? "Saving…" : "Save changes"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};

/**
 * Delete is the one action with no undo on this screen, so it is an
 * `AlertDialog` and it is gated on transcription: the reader types the
 * customer's email address (their id, for a customer that has no email)
 * before the button becomes pressable. Trimmed and case-folded — deliberate,
 * not fussy.
 */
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
	const [typed, setTyped] = useState("");
	const target = deleteConfirmationTarget(customer);
	const confirmed = confirmationMatches(typed, target);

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
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Delete this customer?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Deleting ${customerName(customer)} marks them deleted on this instance. Subscriptions and invoices they own are not removed.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<DomainOperation call="senly.customers.delete()" />
				<Field name="confirmation">
					<FieldLabel>{`Type ${target} to confirm`}</FieldLabel>
					<FieldControl
						value={typed}
						disabled={remove.isPending}
						autoComplete="off"
						spellCheck={false}
						onChange={(event: ChangeEvent<HTMLInputElement>) =>
							setTyped(event.target.value)
						}
					/>
				</Field>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={!confirmed || remove.isPending}
						onClick={submit}
					>
						{remove.isPending ? "Deleting…" : "Delete customer"}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
