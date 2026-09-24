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
import { Checkbox } from "@senly/ui/checkbox";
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
import { Switch } from "@senly/ui/switch";
import { Textarea } from "@senly/ui/textarea";
import { toast } from "@senly/ui/toast";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { useId, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import type {
	DiscountDuration,
	DiscountFull,
	DiscountSummary,
	DiscountType,
} from "../../../../src/lanes/domain/contract";
import {
	CustomerPicker,
	PricePicker,
	ProductPicker,
} from "../../components/catalog-pickers";
import type { CatalogPickerProps } from "../../components/catalog-pickers";
import {
	useCreateDiscount,
	useDeleteDiscount,
	useUpdateDiscount,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import { confirmationMatches } from "../customers/write-form";
import {
	createFormDirty,
	deleteConfirmationTarget,
	discountEditForm,
	discountUpdatePatch,
	editFormDirty,
	emptyDiscountForm,
	validateDiscountCreate,
} from "./write-form";
import type {
	DiscountEditValues,
	DiscountFormErrors,
	DiscountFormValues,
} from "./write-form";

/**
 * Reading order of the boxes an invalid submit can land in, which is also the
 * order it walks them in. Each name is both the error's key and the `name`
 * on the box, so the walk finds the picker's search box as it finds a field.
 */
const CREATE_ORDER: readonly string[] = [
	"code",
	"name",
	"description",
	"value",
	"minimumAmount",
	"maximumDiscountAmount",
	"maxUses",
	"maxUsesPerCustomer",
	"durationInMonths",
	"startsAt",
	"expiresAt",
	"productIds",
	"priceIds",
	"customerIds",
];

const EDIT_ORDER: readonly string[] = ["name", "description"];

/**
 * The select items carry the SDK's enum values, which the create body sends
 * as they are; the labels are only what the trigger shows.
 */
const TYPE_ITEMS: Record<DiscountType, string> = {
	PERCENTAGE: "Percentage",
	FIXED_AMOUNT: "Fixed amount",
};

const DURATION_ITEMS: Record<DiscountDuration, string> = {
	ONCE: "Once",
	FOREVER: "Forever",
	REPEATING: "Repeating",
};

const isType = (value: unknown): value is DiscountType =>
	value === "PERCENTAGE" || value === "FIXED_AMOUNT";

const isDuration = (value: unknown): value is DiscountDuration =>
	value === "ONCE" || value === "FOREVER" || value === "REPEATING";

const CREATE_NOTE =
	"Code, type, value, duration and who it applies to can't change after the discount is created.";

type Patch = (patch: Partial<DiscountFormValues>) => void;

type TextFieldName = Exclude<
	keyof DiscountFormErrors,
	"metadata" | "metadataRows" | "productIds" | "priceIds" | "customerIds"
>;

const TextField = ({
	name,
	label,
	value,
	error,
	disabled,
	type = "text",
	inputMode,
	placeholder,
	description,
	mono = false,
	onChange,
}: {
	name: TextFieldName;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	type?: "text" | "datetime-local";
	inputMode?: "decimal" | "numeric";
	placeholder?: string;
	description?: string;
	/** An identifier: kept out of translation. */
	mono?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			type={type}
			inputMode={inputMode}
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

/** The description box, shared by both sheets; Cmd/Ctrl+Enter submits. */
const DescriptionField = ({
	value,
	error,
	disabled,
	onChange,
	onSubmit,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
	onSubmit: () => void;
}): ReactElement => {
	const id = useId();
	return (
		<Field name="description" invalid={error !== undefined}>
			<FieldLabel htmlFor={id}>Description</FieldLabel>
			<Textarea
				id={id}
				name="description"
				rows={3}
				value={value}
				disabled={disabled}
				aria-invalid={error !== undefined}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
						onSubmit();
					}
				}}
			/>
			<FieldError match={error !== undefined}>{error}</FieldError>
		</Field>
	);
};

/**
 * One "applies to" list: the switch that covers everything, and the picker
 * it stands in for. The picker mounts only while the list is scoped, so no
 * search runs for a list the reader is not choosing from. Ticking "All …"
 * drops the picks: the unmounted picker forgets their names, so bringing
 * them back would show bare ids, and a hidden pick is never sent anyway.
 */
const TargetPicker = ({
	name,
	label,
	allLabel,
	all,
	ids,
	error,
	disabled,
	Picker,
	onAll,
	onIds,
}: {
	name: "productIds" | "priceIds" | "customerIds";
	label: string;
	allLabel: string;
	all: boolean;
	ids: string[];
	error: string | undefined;
	disabled: boolean;
	Picker: (props: CatalogPickerProps) => ReactElement;
	onAll: (all: boolean) => void;
	onIds: (ids: string[]) => void;
}): ReactElement => (
	<div className="price-sheet__block">
		<label className="price-sheet__check">
			<Checkbox checked={all} disabled={disabled} onCheckedChange={onAll} />
			{allLabel}
		</label>
		{all ? null : (
			<Field name={name} invalid={error !== undefined}>
				<FieldLabel>{label}</FieldLabel>
				<Picker
					name={name}
					value={ids}
					invalid={error !== undefined}
					disabled={disabled}
					onValueChange={onIds}
				/>
				<FieldError match={error !== undefined}>{error}</FieldError>
			</Field>
		)}
	</div>
);

const CreateFields = ({
	values,
	errors,
	disabled,
	onChange,
	onSubmit,
}: {
	values: DiscountFormValues;
	errors: DiscountFormErrors;
	disabled: boolean;
	onChange: Patch;
	onSubmit: () => void;
}): ReactElement => {
	const percentage = values.type === "PERCENTAGE";
	return (
		<>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Discount</h3>
				<div className="customer-sheet__grid">
					<TextField
						name="code"
						label="Code"
						placeholder="SUMMER20"
						description="What customers enter at checkout."
						value={values.code}
						error={errors.code}
						disabled={disabled}
						mono
						onChange={(code) => onChange({ code })}
					/>
					<TextField
						name="name"
						label="Name"
						value={values.name}
						error={errors.name}
						disabled={disabled}
						onChange={(name) => onChange({ name })}
					/>
					<DescriptionField
						value={values.description}
						error={errors.description}
						disabled={disabled}
						onChange={(description) => onChange({ description })}
						onSubmit={onSubmit}
					/>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Value</h3>
				<div className="customer-sheet__grid">
					<Field name="type">
						<FieldLabel>Type</FieldLabel>
						<Select
							items={TYPE_ITEMS}
							value={values.type}
							disabled={disabled}
							onValueChange={(next: unknown) => {
								if (isType(next)) onChange({ type: next });
							}}
						>
							<SelectTrigger aria-label="Type">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="PERCENTAGE">Percentage</SelectItem>
								<SelectItem value="FIXED_AMOUNT">Fixed amount</SelectItem>
							</SelectContent>
						</Select>
					</Field>
					<TextField
						name="value"
						label={percentage ? "Percentage off" : "Amount off (KES)"}
						inputMode={percentage ? "numeric" : "decimal"}
						placeholder={percentage ? "20" : "0.00"}
						value={values.value}
						error={errors.value}
						disabled={disabled}
						onChange={(value) => onChange({ value })}
					/>
					<TextField
						name="minimumAmount"
						label="Minimum spend (KES)"
						inputMode="decimal"
						placeholder="None"
						value={values.minimumAmount}
						error={errors.minimumAmount}
						disabled={disabled}
						onChange={(minimumAmount) => onChange({ minimumAmount })}
					/>
					<TextField
						name="maximumDiscountAmount"
						label="Maximum discount (KES)"
						inputMode="decimal"
						placeholder="No cap"
						value={values.maximumDiscountAmount}
						error={errors.maximumDiscountAmount}
						disabled={disabled}
						onChange={(maximumDiscountAmount) =>
							onChange({ maximumDiscountAmount })
						}
					/>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Limits</h3>
				<div className="customer-sheet__grid">
					<TextField
						name="maxUses"
						label="Max uses"
						inputMode="numeric"
						placeholder="Unlimited"
						value={values.maxUses}
						error={errors.maxUses}
						disabled={disabled}
						onChange={(maxUses) => onChange({ maxUses })}
					/>
					<TextField
						name="maxUsesPerCustomer"
						label="Max uses per customer"
						inputMode="numeric"
						value={values.maxUsesPerCustomer}
						error={errors.maxUsesPerCustomer}
						disabled={disabled}
						onChange={(maxUsesPerCustomer) => onChange({ maxUsesPerCustomer })}
					/>
					<label className="price-sheet__check">
						<Checkbox
							checked={values.firstTimeCustomerOnly}
							disabled={disabled}
							onCheckedChange={(firstTimeCustomerOnly: boolean) =>
								onChange({ firstTimeCustomerOnly })
							}
						/>
						First-time customers only
					</label>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Duration</h3>
				<div className="customer-sheet__grid">
					<div
						className={
							values.duration === "REPEATING" ? "price-sheet__pair" : undefined
						}
					>
						<Field name="duration">
							<FieldLabel>Duration</FieldLabel>
							<Select
								items={DURATION_ITEMS}
								value={values.duration}
								disabled={disabled}
								onValueChange={(next: unknown) => {
									if (isDuration(next)) onChange({ duration: next });
								}}
							>
								<SelectTrigger aria-label="Duration">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="ONCE">Once</SelectItem>
									<SelectItem value="FOREVER">Forever</SelectItem>
									<SelectItem value="REPEATING">Repeating</SelectItem>
								</SelectContent>
							</Select>
						</Field>
						{values.duration === "REPEATING" ? (
							<TextField
								name="durationInMonths"
								label="Months"
								inputMode="numeric"
								value={values.durationInMonths}
								error={errors.durationInMonths}
								disabled={disabled}
								onChange={(durationInMonths) => onChange({ durationInMonths })}
							/>
						) : null}
					</div>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Schedule</h3>
				<div className="customer-sheet__grid">
					<TextField
						name="startsAt"
						label="Starts"
						type="datetime-local"
						description="Leave empty to start on creation."
						value={values.startsAt}
						error={errors.startsAt}
						disabled={disabled}
						onChange={(startsAt) => onChange({ startsAt })}
					/>
					<TextField
						name="expiresAt"
						label="Expires"
						type="datetime-local"
						description="Leave empty to never expire."
						value={values.expiresAt}
						error={errors.expiresAt}
						disabled={disabled}
						onChange={(expiresAt) => onChange({ expiresAt })}
					/>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Applies to</h3>
				<div className="customer-sheet__grid">
					<TargetPicker
						name="productIds"
						label="Products"
						allLabel="All products"
						all={values.appliesToAllProducts}
						ids={values.productIds}
						error={errors.productIds}
						disabled={disabled}
						Picker={ProductPicker}
						onAll={(all) =>
							onChange(
								all
									? { appliesToAllProducts: true, productIds: [] }
									: { appliesToAllProducts: false },
							)
						}
						onIds={(productIds) => onChange({ productIds })}
					/>
					<TargetPicker
						name="priceIds"
						label="Prices"
						allLabel="All prices"
						all={values.appliesToAllPrices}
						ids={values.priceIds}
						error={errors.priceIds}
						disabled={disabled}
						Picker={PricePicker}
						onAll={(all) =>
							onChange(
								all
									? { appliesToAllPrices: true, priceIds: [] }
									: { appliesToAllPrices: false },
							)
						}
						onIds={(priceIds) => onChange({ priceIds })}
					/>
					<TargetPicker
						name="customerIds"
						label="Customers"
						allLabel="All customers"
						all={values.appliesToAllCustomers}
						ids={values.customerIds}
						error={errors.customerIds}
						disabled={disabled}
						Picker={CustomerPicker}
						onAll={(all) =>
							onChange(
								all
									? { appliesToAllCustomers: true, customerIds: [] }
									: { appliesToAllCustomers: false },
							)
						}
						onIds={(customerIds) => onChange({ customerIds })}
					/>
				</div>
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Metadata</h3>
				<MetadataEditor
					rows={values.metadata}
					errors={errors}
					disabled={disabled}
					onMetadata={(metadata) => onChange({ metadata })}
				/>
			</div>
		</>
	);
};

/** The submit button's pending state: a spinner beside the label it keeps. */
const SubmitButton = ({
	pending,
	onClick,
	children,
}: {
	pending: boolean;
	onClick: () => void;
	children: string;
}): ReactElement => (
	<Button size="sm" disabled={pending} aria-busy={pending} onClick={onClick}>
		{pending ? (
			<LoaderCircle
				className="domain-spin"
				aria-hidden="true"
				data-icon="inline-start"
			/>
		) : null}
		{children}
	</Button>
);

/**
 * A failed write leaves the sheet open with the typed values intact — the
 * toast the mutation cache raises explains it, and closing would throw away
 * work the reader would only have to retype.
 */
export const DiscountCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const create = useCreateDiscount(client);
	const [values, setValues] = useState<DiscountFormValues>(emptyDiscountForm);
	const [errors, setErrors] = useState<DiscountFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [body, focusInvalid] = useInvalidFocus(CREATE_ORDER);

	const submit = (): void => {
		if (create.isPending) return;
		const verdict = validateDiscountCreate(values);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, values.metadata);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (discount) => {
				toast({ title: "Discount created", description: discount.code });
				setValues(emptyDiscountForm());
				onOpenChange(false);
				// The reader made this code to hand out; its page holds what they
				// check before they do.
				void navigate({ to: "/discounts/$id", params: { id: discount.id } });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setValues(emptyDiscountForm());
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
					<SheetTitle>New discount</SheetTitle>
					<SheetDescription>
						Creates a discount code on this instance.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<CreateFields
						values={values}
						errors={errors}
						disabled={create.isPending}
						onChange={(patch) =>
							setValues((current) => ({ ...current, ...patch }))
						}
						onSubmit={submit}
					/>
				</div>
				{/* Outside the scrolling body, so it is read beside the button it
				    qualifies however far down the form the reader is. */}
				<p className="price-sheet__notice">{CREATE_NOTE}</p>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={create.isPending} onClick={submit}>
						Create discount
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

type EditForm = { shown: DiscountEditValues; values: DiscountEditValues };

const editFormFor = (discount: DiscountFull): EditForm => {
	const shown = discountEditForm(discount);
	return { shown, values: shown };
};

/**
 * The update schema takes name, description, active and metadata, so that is
 * all this sheet offers, with the sentence that says why.
 */
export const DiscountEditSheet = ({
	discount,
	open,
	onOpenChange,
}: {
	discount: DiscountFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdateDiscount(client, discount.id);
	const [form, setForm] = useState<EditForm>(() => editFormFor(discount));
	const [errors, setErrors] = useState<DiscountFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(EDIT_ORDER);

	// Opening again re-reads the discount: metadata is assigned rather than
	// merged, and a stale map would send keys the discount no longer has.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(editFormFor(discount));
			setErrors({});
		}
	}

	const change = (patch: Partial<DiscountEditValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (update.isPending) return;
		const verdict = discountUpdatePatch(form.shown, form.values);
		// Nothing changed is not a request: the callable refuses an empty body.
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
				toast({ title: "Discount updated", description: saved.code });
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(editFormFor(discount));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (editFormDirty(form.shown, form.values)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit discount</SheetTitle>
					<SheetDescription>{CREATE_NOTE}</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Discount</h3>
						<div className="customer-sheet__grid">
							<TextField
								name="name"
								label="Name"
								value={form.values.name}
								error={errors.name}
								disabled={update.isPending}
								onChange={(name) => change({ name })}
							/>
							<DescriptionField
								value={form.values.description}
								error={errors.description}
								disabled={update.isPending}
								onChange={(description) => change({ description })}
								onSubmit={submit}
							/>
						</div>
					</div>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Availability</h3>
						<label className="price-sheet__check">
							<Switch
								checked={form.values.active}
								disabled={update.isPending}
								onCheckedChange={(active: boolean) => change({ active })}
							/>
							Active
						</label>
					</div>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Metadata</h3>
						<MetadataEditor
							rows={form.values.metadata}
							errors={errors}
							disabled={update.isPending}
							onMetadata={(metadata) => change({ metadata })}
						/>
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
 * Delete has no undo here, so it is gated on transcription: the reader types
 * the code before the button becomes pressable. Trimmed and case-folded —
 * deliberate, not fussy.
 */
export const DiscountDeleteDialog = ({
	discount,
	open,
	onOpenChange,
	onDeleted,
}: {
	discount: DiscountSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDeleted: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const remove = useDeleteDiscount(client);
	const [typed, setTyped] = useState("");
	const target = deleteConfirmationTarget(discount);
	const confirmed = confirmationMatches(typed, target);

	const submit = (): void => {
		remove.mutate(discount.id, {
			onSuccess: () => {
				toast({ title: "Discount deleted", description: discount.code });
				onOpenChange(false);
				onDeleted();
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Delete this discount?</AlertDialogTitle>
					<AlertDialogDescription>
						{`Deleting ${discount.code} marks it deleted on this instance and removes it from the discount list.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<Field name="confirmation">
					<FieldLabel>{`Type ${target} to confirm`}</FieldLabel>
					<FieldControl
						value={typed}
						disabled={remove.isPending}
						autoComplete="off"
						spellCheck={false}
						translate="no"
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
						Delete discount
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
