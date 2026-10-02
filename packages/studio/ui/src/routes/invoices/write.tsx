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
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ChangeEvent, ReactElement, RefObject } from "react";

import type {
	InvoiceCollectionMethod,
	InvoiceFull,
	InvoiceLine,
} from "../../../../src/lanes/domain/contract";
import {
	CustomerSelect,
	LinePricePicker,
} from "../../components/catalog-pickers";
import { isStaleInvoiceWrite } from "../../lib/domain-errors";
import { keepNumberText } from "../../lib/number-text";
import {
	useCreateInvoice,
	useCreateInvoiceLine,
	useDeleteInvoiceLine,
	useFinalizeInvoice,
	useMarkInvoiceUncollectible,
	usePrice,
	useProduct,
	useUpdateInvoice,
	useUpdateInvoiceLine,
	useVoidInvoice,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { SubmitButton } from "../prices/write";
import {
	COLLECTION_METHOD_LABELS,
	emptyInvoiceForm,
	emptyLineForm,
	invoiceCreateDirty,
	invoiceEditDirty,
	invoiceEditForm,
	invoiceUpdatePatch,
	lineFormDirty,
	lineFormFrom,
	lineUpdatePatch,
	validateInvoiceCreate,
	validateLineCreate,
	withPickedPrice,
} from "./write-form";
import type {
	InvoiceEditValues,
	InvoiceFormErrors,
	InvoiceFormValues,
	LineFormErrors,
	LineFormValues,
} from "./write-form";

/** Reading order of the boxes an invalid submit can land in. */
const CREATE_ORDER: readonly string[] = ["customer", "daysUntilDue"];
const EDIT_ORDER: readonly string[] = ["daysUntilDue"];
const LINE_ORDER: readonly string[] = ["description", "quantity", "unitAmount"];

/**
 * Puts focus on the first box an invalid submit flagged: the sheet body
 * scrolls, so an error above the footer would otherwise go unseen. The
 * customer sheets' `useInvalidFocus` also walks metadata rows, which these
 * forms don't have and its error type requires.
 */
export const focusFirstInvalid = (
	body: RefObject<HTMLDivElement | null>,
	order: readonly string[],
	errors: Readonly<Record<string, string | undefined>>,
): void => {
	const name = order.find((field) => errors[field] !== undefined);
	if (name === undefined) return;
	body.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
};

/** A number box: letters never land, a stray `.` reaches validation. */
export const NumberField = ({
	name,
	label,
	value,
	error,
	disabled,
	inputMode,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	inputMode: "numeric" | "decimal";
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			inputMode={inputMode}
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(keepNumberText(event.target))
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/** The invoice's description; Cmd/Ctrl+Enter submits. */
const DescriptionField = ({
	value,
	disabled,
	onChange,
	onSubmit,
}: {
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
	onSubmit: () => void;
}): ReactElement => {
	const id = useId();
	return (
		<Field name="description" className="customer-sheet__grid--full">
			<FieldLabel htmlFor={id}>Description</FieldLabel>
			<Textarea
				id={id}
				name="description"
				rows={3}
				value={value}
				disabled={disabled}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						onSubmit();
					}
				}}
			/>
		</Field>
	);
};

/** Collection method, and the days box only Send invoice uses. */
const MethodFields = ({
	values,
	errors,
	disabled,
	onChange,
}: {
	values: InvoiceEditValues;
	errors: InvoiceFormErrors;
	disabled: boolean;
	onChange: (patch: Partial<InvoiceEditValues>) => void;
}): ReactElement => (
	<>
		<Field name="collectionMethod">
			<FieldLabel>Collection method</FieldLabel>
			<Select
				items={COLLECTION_METHOD_LABELS}
				value={values.collectionMethod}
				disabled={disabled}
				onValueChange={(next: InvoiceCollectionMethod | null) => {
					if (next !== null) onChange({ collectionMethod: next });
				}}
			>
				<SelectTrigger aria-label="Collection method">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value="CHARGE_AUTOMATICALLY">
						{COLLECTION_METHOD_LABELS.CHARGE_AUTOMATICALLY}
					</SelectItem>
					<SelectItem value="SEND_INVOICE">
						{COLLECTION_METHOD_LABELS.SEND_INVOICE}
					</SelectItem>
				</SelectContent>
			</Select>
		</Field>
		{values.collectionMethod === "SEND_INVOICE" ? (
			<NumberField
				name="daysUntilDue"
				label="Days until due"
				inputMode="numeric"
				value={values.daysUntilDue}
				error={errors.daysUntilDue}
				disabled={disabled}
				onChange={(daysUntilDue) => onChange({ daysUntilDue })}
			/>
		) : null}
	</>
);

/** Closes a sheet or dialog whose invoice moved on; the page has reloaded. */
const closeIfStale =
	(onOpenChange: (open: boolean) => void) =>
	(error: Error): void => {
		if (isStaleInvoiceWrite(error)) onOpenChange(false);
	};

/**
 * A failed write leaves the sheet open with the typed values intact; the
 * toast the mutation cache raises explains it.
 */
export const InvoiceCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateInvoice(client);
	const [values, setValues] = useState<InvoiceFormValues>(emptyInvoiceForm);
	const [errors, setErrors] = useState<InvoiceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const body = useRef<HTMLDivElement>(null);

	const change = (patch: Partial<InvoiceFormValues>): void =>
		setValues((current) => ({ ...current, ...patch }));

	const submit = (): void => {
		if (create.isPending) return;
		const verdict = validateInvoiceCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, CREATE_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (invoice) => {
				toast({ title: "Draft invoice created", description: invoice.number });
				setValues(emptyInvoiceForm());
				onOpenChange(false);
				// A new draft has no lines, and its page is where they are added.
				void navigate({ to: "/invoices/$id", params: { id: invoice.id } });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyInvoiceForm());
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (invoiceCreateDirty(values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create invoice</SheetTitle>
					<SheetDescription>
						Creates a draft. Add its lines on the invoice's page, then finalize
						it.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="customer-sheet__grid">
							<Field
								name="customer"
								invalid={errors.customer !== undefined}
								className="customer-sheet__grid--full"
							>
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={values.customerId}
									invalid={errors.customer !== undefined}
									disabled={create.isPending}
									onValueChange={(customerId) => change({ customerId })}
								/>
								<FieldError match={errors.customer !== undefined}>
									{errors.customer}
								</FieldError>
							</Field>
							<MethodFields
								values={values}
								errors={errors}
								disabled={create.isPending}
								onChange={change}
							/>
							<DescriptionField
								value={values.description}
								disabled={create.isPending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={create.isPending} onClick={submit}>
						Create invoice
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

type EditForm = { shown: InvoiceEditValues; values: InvoiceEditValues };

const editFormFor = (invoice: InvoiceFull): EditForm => {
	const shown = invoiceEditForm(invoice);
	return { shown, values: shown };
};

/** A draft's collection method, days until due and description. */
export const InvoiceEditSheet = ({
	invoice,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateInvoice(client, invoice.id);
	const [form, setForm] = useState<EditForm>(() => editFormFor(invoice));
	const [errors, setErrors] = useState<InvoiceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const body = useRef<HTMLDivElement>(null);

	// Opening again re-reads the invoice, which may have changed meanwhile.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(editFormFor(invoice));
			setErrors({});
		}
	}

	const change = (patch: Partial<InvoiceEditValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (update.isPending) return;
		const verdict = invoiceUpdatePatch(form.shown, form.values);
		// Nothing changed is not a request: the update refuses an empty body.
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, EDIT_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast({ title: "Invoice updated", description: saved.number });
				onOpenChange(false);
			},
			onError: closeIfStale(onOpenChange),
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(editFormFor(invoice));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (invoiceEditDirty(form.shown, form.values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit invoice</SheetTitle>
					<SheetDescription>
						Lines are added and edited on the invoice's page.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<div className="customer-sheet__grid">
							<MethodFields
								values={form.values}
								errors={errors}
								disabled={update.isPending}
								onChange={change}
							/>
							<DescriptionField
								value={form.values.description}
								disabled={update.isPending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={update.isPending} onClick={submit}>
						Save changes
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

/**
 * The VAT the line will carry. The SDK takes it from the price's product
 * when the line is saved, so this reads the same product; a free-text line
 * carries none. One stable status region, so a screen reader hears changes.
 */
const LineVat = ({ priceId }: { priceId: string | null }): ReactElement => (
	<p className="price-sheet__notice" role="status">
		{priceId === null ? (
			"Free-text line: no VAT is added."
		) : (
			<PricedLineVat priceId={priceId} />
		)}
	</p>
);

const PricedLineVat = ({ priceId }: { priceId: string }): ReactElement => {
	const client = useDomainClient();
	const price = usePrice(client, priceId);
	const productId = price.data?.price.productId ?? null;
	const product = useProduct(client, productId ?? "", productId !== null);
	if (price.error !== null || product.error !== null) {
		return (
			<>
				Couldn't load the product's VAT rate. The line still takes it when
				saved.
			</>
		);
	}
	if (product.data === undefined) return <>Loading the VAT rate…</>;
	const { name, tax } = product.data.product;
	return (
		<>
			{tax === null || tax === 0
				? `${name} has no VAT rate, so this line is not taxed.`
				: `VAT ${tax}% from ${name}, added when the line is saved.`}
		</>
	);
};

type LineForm = { shown: LineFormValues; values: LineFormValues };

const lineFormFor = (line: InvoiceLine | null): LineForm => {
	const shown = line === null ? emptyLineForm() : lineFormFrom(line);
	return { shown, values: shown };
};

/** Adds a line when `line` is null, edits it otherwise. */
export const InvoiceLineSheet = ({
	invoice,
	line,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	line: InvoiceLine | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const create = useCreateInvoiceLine(client, invoice.id);
	const update = useUpdateInvoiceLine(client, invoice.id);
	const pending = create.isPending || update.isPending;
	const [form, setForm] = useState<LineForm>(() => lineFormFor(line));
	const [errors, setErrors] = useState<LineFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const lineId = line?.id ?? null;
	const [seeded, setSeeded] = useState({ open, lineId });
	const body = useRef<HTMLDivElement>(null);

	// Opening again, or for another line, starts from what is saved now.
	if (seeded.open !== open || seeded.lineId !== lineId) {
		setSeeded({ open, lineId });
		if (open) {
			setForm(lineFormFor(line));
			setErrors({});
		}
	}

	const change = (patch: Partial<LineFormValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const invalid = (next: LineFormErrors): void => {
		setErrors(next);
		focusFirstInvalid(body, LINE_ORDER, next);
	};

	const submit = (): void => {
		if (pending) return;
		if (line === null) {
			const verdict = validateLineCreate(form.values);
			if (verdict.state === "invalid") {
				invalid(verdict.errors);
				return;
			}
			setErrors({});
			create.mutate(verdict.input, {
				onSuccess: (saved) => {
					toast({ title: "Line added", description: saved.description });
					onOpenChange(false);
				},
				onError: closeIfStale(onOpenChange),
			});
			return;
		}
		const verdict = lineUpdatePatch(form.shown, form.values);
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		if (verdict.state === "invalid") {
			invalid(verdict.errors);
			return;
		}
		setErrors({});
		update.mutate(
			{ lineId: line.id, patch: verdict.input },
			{
				onSuccess: (saved) => {
					toast({ title: "Line updated", description: saved.description });
					onOpenChange(false);
				},
				onError: closeIfStale(onOpenChange),
			},
		);
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(lineFormFor(line));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (lineFormDirty(form.shown, form.values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>{line === null ? "Add line" : "Edit line"}</SheetTitle>
					<SheetDescription>
						{`${invoice.number}'s totals are recalculated when the line is saved.`}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Price</h3>
						<Field name="price">
							<FieldLabel>Price (optional)</FieldLabel>
							<LinePricePicker
								name="price"
								priceId={form.values.priceId}
								disabled={pending}
								onPick={(pick) =>
									setForm((current) => ({
										...current,
										values: withPickedPrice(current.values, pick),
									}))
								}
							/>
						</Field>
						<LineVat priceId={form.values.priceId} />
					</div>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Line</h3>
						<div className="customer-sheet__grid">
							<Field
								name="description"
								invalid={errors.description !== undefined}
								className="customer-sheet__grid--full"
							>
								<FieldLabel>Description</FieldLabel>
								<FieldControl
									value={form.values.description}
									disabled={pending}
									autoComplete="off"
									onChange={(event: ChangeEvent<HTMLInputElement>) =>
										change({ description: event.target.value })
									}
								/>
								<FieldError match={errors.description !== undefined}>
									{errors.description}
								</FieldError>
							</Field>
							<NumberField
								name="quantity"
								label="Quantity"
								inputMode="numeric"
								value={form.values.quantity}
								error={errors.quantity}
								disabled={pending}
								onChange={(quantity) => change({ quantity })}
							/>
							<NumberField
								name="unitAmount"
								label={`Unit amount (${invoice.currency})`}
								inputMode="decimal"
								placeholder="0.00"
								value={form.values.unitAmount}
								error={errors.unitAmount}
								disabled={pending}
								onChange={(unitAmount) => change({ unitAmount })}
							/>
						</div>
					</div>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={pending} onClick={submit}>
						{line === null ? "Add line" : "Save line"}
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

export type FinalAction = "finalize" | "void" | "mark_uncollectible";

const FINAL_ACTIONS: Record<
	FinalAction,
	{
		title: (number: string) => string;
		body: (number: string) => string;
		button: string;
		/** Red only where the step cannot be undone and loses something. */
		variant: "default" | "destructive";
		done: string;
	}
> = {
	finalize: {
		title: (number) => `Finalize ${number}?`,
		body: () => "Its lines and totals lock and it can't return to draft.",
		button: "Finalize invoice",
		variant: "default",
		done: "Invoice finalized",
	},
	void: {
		title: () => "Void this invoice?",
		body: (number) =>
			`Voiding ${number} is final: it can't be edited, finalized or paid afterwards. Nothing is charged or refunded.`,
		button: "Void invoice",
		variant: "destructive",
		done: "Invoice voided",
	},
	mark_uncollectible: {
		title: () => "Mark this invoice uncollectible?",
		body: (number) =>
			`Marking ${number} uncollectible is final: it records that its amount due won't be collected. Nothing is charged or refunded.`,
		button: "Mark uncollectible",
		variant: "destructive",
		done: "Invoice marked uncollectible",
	},
};

/** Finalize, Void and Mark uncollectible can't be undone, so each is confirmed. */
export const InvoiceFinalActionDialog = ({
	invoice,
	action,
	landing,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	action: FinalAction;
	/** Where focus lands once the status moved: the button that opened it is gone. */
	landing: RefObject<HTMLElement | null>;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const finalizeInvoice = useFinalizeInvoice(client, invoice.id);
	const voidInvoice = useVoidInvoice(client, invoice.id);
	const markUncollectible = useMarkInvoiceUncollectible(client, invoice.id);
	const mutation =
		action === "finalize"
			? finalizeInvoice
			: action === "void"
				? voidInvoice
				: markUncollectible;
	const copy = FINAL_ACTIONS[action];
	const moved = useRef(false);

	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);

	const submit = (): void => {
		mutation.mutate(undefined, {
			onSuccess: () => {
				toast({ title: copy.done, description: invoice.number });
				moved.current = true;
				onOpenChange(false);
			},
			onError: (error) => {
				if (!isStaleInvoiceWrite(error)) return;
				moved.current = true;
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent
				className="domain-write"
				finalFocus={() => (moved.current ? landing.current : true)}
			>
				<AlertDialogHeader>
					<AlertDialogTitle>{copy.title(invoice.number)}</AlertDialogTitle>
					<AlertDialogDescription>
						{copy.body(invoice.number)}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant={copy.variant}
						size="sm"
						disabled={mutation.isPending}
						aria-busy={mutation.isPending}
						onClick={submit}
					>
						{mutation.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						{copy.button}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/** Removing a line has no undo, so it is confirmed like the final actions. */
export const InvoiceLineRemoveDialog = ({
	invoice,
	line,
	open,
	onOpenChange,
}: {
	invoice: InvoiceFull;
	line: InvoiceLine;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteInvoiceLine(client, invoice.id);

	const submit = (): void => {
		remove.mutate(line.id, {
			onSuccess: () => {
				toast({ title: "Line removed", description: line.description });
				onOpenChange(false);
			},
			onError: closeIfStale(onOpenChange),
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Remove this line?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Removes "${line.description}" from ${invoice.number} and recalculates its totals.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						disabled={remove.isPending}
						aria-busy={remove.isPending}
						onClick={submit}
					>
						{remove.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Remove line
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
