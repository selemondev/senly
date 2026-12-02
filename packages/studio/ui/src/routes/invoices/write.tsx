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
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import { NumberField } from "@senly/ui/react/number-field";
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
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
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
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { isStaleInvoiceWrite, toastDomainError } from "../../lib/domain-errors";
import { keepNumberText } from "../../lib/number-text";
import {
	useCreateInvoice,
	useCreateInvoiceLine,
	useDeleteInvoiceLine,
	useFinalizeInvoice,
	useMarkInvoiceUncollectible,
	usePrice,
	useProduct,
	useProviderReport,
	useUpdateInvoice,
	useUpdateInvoiceLine,
	useVoidInvoice,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import { DiscardGuard } from "../customers/write";
import { invoiceNumberLabel } from "./format";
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

const CREATE_ORDER: readonly string[] = [
	"customer",
	"currency",
	"daysUntilDue",
];
const EDIT_ORDER: readonly string[] = ["daysUntilDue"];
const LINE_ORDER: readonly string[] = ["description", "quantity", "unitAmount"];

export const focusFirstInvalid = (
	body: RefObject<HTMLDivElement | null>,
	order: readonly string[],
	errors: Readonly<Record<string, string | undefined>>,
): void => {
	const name = order.find((field) => errors[field] !== undefined);
	if (name === undefined) return;
	body.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus();
};

export const StepperField = ({
	name,
	label,
	description,
	value,
	error,
	disabled,
	required = false,
	min,
	max,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	description?: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	required?: boolean;
	min?: number;
	max?: number;
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required={required}>
		<FieldLabel>{label}</FieldLabel>
		<NumberField
			value={value.trim() === "" ? null : Number(value)}
			min={min}
			max={max}
			placeholder={placeholder}
			disabled={disabled}
			onValueChange={(next: number | null) =>
				onChange(next === null ? "" : String(next))
			}
		/>
		{description === undefined || error !== undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

export const AmountField = ({
	name,
	label,
	value,
	error,
	disabled,
	required = false,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	required?: boolean;
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required={required}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			inputMode="decimal"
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
			<StepperField
				name="daysUntilDue"
				label="Days until due"
				required
				min={1}
				value={values.daysUntilDue}
				error={errors.daysUntilDue}
				disabled={disabled}
				onChange={(daysUntilDue) => onChange({ daysUntilDue })}
			/>
		) : null}
	</>
);

const closeIfStale =
	(error: Error, onOpenChange: (open: boolean) => void) => (): void => {
		if (!isStaleInvoiceWrite(error)) return;
		toastDomainError(error);
		onOpenChange(false);
	};

export const InvoiceCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const report = useProviderReport(client);
	const currencies = useMemo(
		() => report.data?.currencies ?? [],
		[report.data],
	);
	const defaultCurrency = currencies[0] ?? "";
	const navigate = useNavigate();
	const create = useCreateInvoice(client, open ? "inline" : "toast");
	const [values, setValues] = useState<InvoiceFormValues>(() =>
		emptyInvoiceForm(defaultCurrency),
	);
	useEffect(() => {
		if (defaultCurrency === "") return;
		setValues((current) =>
			current.currency === ""
				? { ...current, currency: defaultCurrency }
				: current,
		);
	}, [defaultCurrency]);
	const currencyOptions = useMemo(() => {
		const set = new Set(currencies);
		const current = values.currency.trim().toUpperCase();
		if (current !== "") set.add(current);
		return [...set];
	}, [currencies, values.currency]);
	const currencyItems = useMemo(
		() => Object.fromEntries(currencyOptions.map((code) => [code, code])),
		[currencyOptions],
	);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: invoiceCreateDirty(values, defaultCurrency),
		values,
		check: (next) => verdictErrors(validateInvoiceCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		clearForm: () => setValues(emptyInvoiceForm(defaultCurrency)),
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

	const change = (patch: Partial<InvoiceFormValues>): void =>
		setValues((current) => ({ ...current, ...patch }));

	const submit = (): void => {
		if (pending) return;
		const verdict = validateInvoiceCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusFirstInvalid(body, CREATE_ORDER, verdict.errors);
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(verdict.input, {
			onSuccess: (invoice) => {
				toast.success({ title: "Draft invoice created" });
				dialog.succeeded(() => {
					void navigate({ to: "/invoices/$id", params: { id: invoice.id } });
				});
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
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
								required
							>
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={values.customerId}
									invalid={errors.customer !== undefined}
									disabled={pending}
									onValueChange={(customerId) => change({ customerId })}
								/>
								<FieldError match={errors.customer !== undefined}>
									{errors.customer}
								</FieldError>
							</Field>
							<Field
								name="currency"
								invalid={errors.currency !== undefined}
								required
							>
								<FieldLabel>Currency</FieldLabel>
								{currencyOptions.length > 0 ? (
									<Select
										items={currencyItems}
										value={values.currency}
										disabled={pending}
										onValueChange={(next) => {
											if (next !== null) change({ currency: next });
										}}
									>
										<SelectTrigger aria-label="Currency">
											<SelectValue placeholder="Choose currency" />
										</SelectTrigger>
										<SelectContent>
											{currencyOptions.map((code) => (
												<SelectItem key={code} value={code}>
													{code}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								) : (
									<FieldControl
										value={values.currency}
										placeholder="3-letter ISO code"
										disabled={pending}
										autoComplete="off"
										spellCheck={false}
										onChange={(event: ChangeEvent<HTMLInputElement>) =>
											change({ currency: event.target.value.toUpperCase() })
										}
									/>
								)}
								<FieldError match={errors.currency !== undefined}>
									{errors.currency}
								</FieldError>
							</Field>
							<MethodFields
								values={values}
								errors={errors}
								disabled={pending}
								onChange={change}
							/>
							<DescriptionField
								value={values.description}
								disabled={pending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
					<SheetError error={create.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Create invoice
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type EditForm = { shown: InvoiceEditValues; values: InvoiceEditValues };

const editFormFor = (invoice: InvoiceFull): EditForm => {
	const shown = invoiceEditForm(invoice);
	return { shown, values: shown };
};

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
	const update = useUpdateInvoice(
		client,
		invoice.id,
		open ? "inline" : "toast",
	);
	const [form, setForm] = useState<EditForm>(() => editFormFor(invoice));
	const reseed = (): void => setForm(editFormFor(invoice));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: invoiceEditDirty(form.shown, form.values),
		values: form,
		check: (next) =>
			verdictErrors(invoiceUpdatePatch(next.shown, next.values), {}),
		noErrors: {},
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

	const change = (patch: Partial<InvoiceEditValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (pending) return;
		const verdict = invoiceUpdatePatch(form.shown, form.values);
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
		dialog.submitted();
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast.success({
					title: "Invoice updated",
					description: invoiceNumberLabel(saved),
				});
				dialog.succeeded();
			},
			onError: (error) =>
				dialog.failed({ shown: closeIfStale(error, onOpenChange) }),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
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
								disabled={pending}
								onChange={change}
							/>
							<DescriptionField
								value={form.values.description}
								disabled={pending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
					<SheetError error={update.error} />
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button
						size="sm"
						disabled={!dialog.dirty}
						pending={pending}
						onClick={submit}
					>
						Save invoice
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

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
	const lineId = line?.id ?? null;
	const [form, setForm] = useState<LineForm>(() => lineFormFor(line));
	const savedForm = useRef(form);
	const reseed = (): void => setForm(lineFormFor(line));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: lineFormDirty(form.shown, form.values),
		values: form,
		check: (next) =>
			verdictErrors(
				line === null
					? validateLineCreate(next.values, invoice.currency)
					: lineUpdatePatch(next.shown, next.values),
				{},
			),
		noErrors: {},
		resetRequests: () => {
			create.reset();
			update.reset();
		},
		subject: lineId,
		seed: reseed,
		resume: () => setForm(savedForm.current),
		clearForm: reseed,
	});
	const surface = open && dialog.ownsWrite ? "inline" : "toast";
	const create = useCreateInvoiceLine(client, invoice.id, surface);
	const update = useUpdateInvoiceLine(client, invoice.id, surface);
	const { errors, setErrors, pending } = dialog;
	const body = useRef<HTMLDivElement>(null);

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
			const verdict = validateLineCreate(form.values, invoice.currency);
			if (verdict.state === "invalid") {
				invalid(verdict.errors);
				return;
			}
			setErrors({});
			savedForm.current = form;
			dialog.submitted();
			create.mutate(verdict.input, {
				onSuccess: (saved) => {
					toast.success({
						title: "Line added",
						description: saved.description,
					});
					dialog.succeeded();
				},
				onError: (error) =>
					dialog.failed({ shown: closeIfStale(error, onOpenChange) }),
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
		savedForm.current = form;
		dialog.submitted();
		update.mutate(
			{ lineId: line.id, patch: verdict.input },
			{
				onSuccess: (saved) => {
					toast.success({
						title: "Line updated",
						description: saved.description,
					});
					dialog.succeeded();
				},
				onError: (error) =>
					dialog.failed({ shown: closeIfStale(error, onOpenChange) }),
			},
		);
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>{line === null ? "Add line" : "Edit line"}</SheetTitle>
					<SheetDescription>
						This draft's totals are recalculated when the line is saved.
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
								required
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
							<StepperField
								name="quantity"
								label="Quantity"
								required
								min={1}
								value={form.values.quantity}
								error={errors.quantity}
								disabled={pending}
								onChange={(quantity) => change({ quantity })}
							/>
							<AmountField
								name="unitAmount"
								label={`Unit amount (${invoice.currency})`}
								required
								placeholder="0.00"
								value={form.values.unitAmount}
								error={errors.unitAmount}
								disabled={pending}
								onChange={(unitAmount) => change({ unitAmount })}
							/>
						</div>
					</div>
					<SheetError
						error={dialog.ownsWrite ? (create.error ?? update.error) : null}
					/>
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button
						size="sm"
						disabled={line !== null && !dialog.dirty}
						pending={pending}
						onClick={submit}
					>
						{line === null ? "Add line" : "Save line"}
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export type FinalAction = "finalize" | "void" | "mark_uncollectible";

const FINAL_ACTIONS: Record<
	FinalAction,
	{
		title: (label: string) => string;
		body: (label: string) => string;
		button: string;
		variant: "default" | "destructive";
		done: string;
	}
> = {
	finalize: {
		title: (label) => `Finalize ${label}?`,
		body: () =>
			"Its lines and totals lock, it takes the next invoice number and it can't return to draft.",
		button: "Finalize invoice",
		variant: "default",
		done: "Invoice finalized",
	},
	void: {
		title: () => "Void this invoice?",
		body: (label) =>
			`Voiding ${label} is final: it can't be edited, finalized or paid afterwards. Nothing is charged or refunded.`,
		button: "Void invoice",
		variant: "destructive",
		done: "Invoice voided",
	},
	mark_uncollectible: {
		title: () => "Mark this invoice uncollectible?",
		body: (label) =>
			`Marking ${label} uncollectible records that its amount due won't be collected. It can't return to open or be finalized again; it can still be paid or voided. Nothing is charged or refunded.`,
		button: "Mark uncollectible",
		variant: "destructive",
		done: "Invoice marked uncollectible",
	},
};

export const InvoiceFinalActionDialog = ({
	invoice,
	action,
	landing,
	open,
	onOpenChange,
}: {
	invoice: Pick<InvoiceFull, "id" | "number">;
	action: FinalAction;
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
	const label = invoice.number ?? "this draft";
	const moved = useRef(false);

	useEffect(() => {
		if (open) moved.current = false;
	}, [open]);

	const submit = (): void => {
		mutation.mutate(undefined, {
			onSuccess: (result) => {
				toast.success({
					title: copy.done,
					description: invoiceNumberLabel(result),
				});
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
					<AlertDialogTitle>{copy.title(label)}</AlertDialogTitle>
					<AlertDialogDescription>{copy.body(label)}</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant={copy.variant}
						size="sm"
						pending={mutation.isPending}
						onClick={submit}
					>
						{copy.button}
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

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
				toast.success({ title: "Line removed", description: line.description });
				onOpenChange(false);
			},
			onError: (error) => {
				if (isStaleInvoiceWrite(error)) onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Remove this line?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Removes "${line.description}" from this draft and recalculates its totals.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="destructive"
						size="sm"
						pending={remove.isPending}
						onClick={submit}
					>
						Remove line
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
