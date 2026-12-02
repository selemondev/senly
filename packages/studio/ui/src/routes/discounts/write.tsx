import { Button } from "@senly/ui/react/button";
import { Checkbox } from "@senly/ui/react/checkbox";
import { DateTimePicker } from "@senly/ui/react/date-time-picker";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
} from "@senly/ui/react/input-group";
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
import { Switch } from "@senly/ui/react/switch";
import { Textarea } from "@senly/ui/react/textarea";
import { toast } from "@senly/ui/react/toast";
import { useNavigate } from "@tanstack/react-router";
import { Plus, Shuffle, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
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
import { verdictErrors } from "../../components/field-errors";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { keepNumberText } from "../../lib/number-text";
import {
	useCreateDiscount,
	useDeleteDiscount,
	useProviderReport,
	useUpdateDiscount,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";
import {
	ConfirmDeleteDialog,
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import type { ForgetRowError } from "../customers/write";
import { nextRowId } from "../customers/write-form";
import { StepperField } from "../invoices/write";
import {
	createFormDirty,
	deleteConfirmationTarget,
	discountCodeRefusal,
	discountEditForm,
	discountUpdatePatch,
	editFormDirty,
	emptyDiscountForm,
	generateDiscountCode,
	validateDiscountCreate,
} from "./write-form";
import type {
	DiscountEditValues,
	DiscountFormErrors,
	DiscountFormValues,
} from "./write-form";

const CREATE_ORDER: readonly string[] = [
	"code",
	"name",
	"description",
	"currency",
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
	inputMode,
	placeholder,
	required = false,
	onChange,
}: {
	name: TextFieldName;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	inputMode?: "decimal";
	placeholder?: string;
	required?: boolean;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined} required={required}>
		<FieldLabel>{label}</FieldLabel>
		<FieldControl
			inputMode={inputMode}
			value={value}
			placeholder={placeholder}
			disabled={disabled}
			autoComplete="off"
			spellCheck={false}
			onChange={(event: ChangeEvent<HTMLInputElement>) =>
				onChange(
					inputMode === undefined
						? event.target.value
						: keepNumberText(event.target),
				)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const CodeField = ({
	value,
	error,
	disabled,
	onChange,
	onGenerate,
}: {
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
	onGenerate: () => void;
}): ReactElement => (
	<Field name="code" invalid={error !== undefined} required>
		<FieldLabel>Code</FieldLabel>
		<InputGroup>
			<FieldControl
				className="senly-input-group__control"
				value={value}
				placeholder="SUMMER20"
				disabled={disabled}
				autoComplete="off"
				spellCheck={false}
				translate="no"
				onChange={(event: ChangeEvent<HTMLInputElement>) =>
					onChange(event.target.value)
				}
			/>
			<InputGroupAddon align="inline-end">
				<InputGroupButton disabled={disabled} onClick={onGenerate}>
					<Shuffle aria-hidden="true" data-icon="inline-start" />
					Generate
				</InputGroupButton>
			</InputGroupAddon>
		</InputGroup>
		<FieldDescription>What customers enter at checkout.</FieldDescription>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const DateTimeField = ({
	name,
	label,
	description,
	value,
	error,
	disabled,
	onChange,
}: {
	name: "startsAt" | "expiresAt";
	label: string;
	description: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	onChange: (value: string) => void;
}): ReactElement => {
	const id = useId();
	const descriptionId = `${id}-description`;
	const errorId = `${id}-error`;
	return (
		<Field name={name} invalid={error !== undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<DateTimePicker
				id={id}
				name={name}
				value={value}
				disabled={disabled}
				invalid={error !== undefined}
				clearable
				aria-describedby={
					error === undefined ? descriptionId : `${descriptionId} ${errorId}`
				}
				onValueChange={onChange}
			/>
			<FieldDescription id={descriptionId}>{description}</FieldDescription>
			<FieldError id={errorId} match={error !== undefined}>
				{error}
			</FieldError>
		</Field>
	);
};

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
	currencies,
	disabled,
	onChange,
	onSubmit,
	onErrors,
}: {
	values: DiscountFormValues;
	errors: DiscountFormErrors;
	currencies: readonly string[];
	disabled: boolean;
	onChange: Patch;
	onSubmit: () => void;
	onErrors: ForgetRowError;
}): ReactElement => {
	const percentage = values.type === "PERCENTAGE";
	const currencySuffix =
		values.currency.trim() === ""
			? ""
			: ` (${values.currency.trim().toUpperCase()})`;
	return (
		<>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Discount</h3>
				<div className="customer-sheet__grid">
					<CodeField
						value={values.code}
						error={errors.code}
						disabled={disabled}
						onChange={(code) => onChange({ code })}
						onGenerate={() =>
							onChange({ code: generateDiscountCode(values.name) })
						}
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
					<Field
						name="currency"
						invalid={errors.currency !== undefined}
						required={!percentage}
					>
						<FieldLabel>Currency</FieldLabel>
						{currencies.length > 0 ? (
							<Select
								value={values.currency}
								disabled={disabled}
								onValueChange={(next) => {
									if (next !== null) onChange({ currency: next });
								}}
							>
								<SelectTrigger aria-label="Currency">
									<SelectValue placeholder="Choose currency" />
								</SelectTrigger>
								<SelectContent>
									{currencies.map((code) => (
										<SelectItem key={code} value={code}>
											{code}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						) : (
							<FieldControl
								name="currency"
								value={values.currency}
								placeholder="ISO currency code"
								disabled={disabled}
								autoComplete="off"
								spellCheck={false}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									onChange({ currency: event.target.value.toUpperCase() })
								}
							/>
						)}
						<FieldError match={errors.currency !== undefined}>
							{errors.currency}
						</FieldError>
					</Field>
					<TextField
						name="value"
						label={
							percentage ? "Percentage off" : `Amount off${currencySuffix}`
						}
						inputMode="decimal"
						required
						placeholder={percentage ? "20" : "0.00"}
						value={values.value}
						error={errors.value}
						disabled={disabled}
						onChange={(value) => onChange({ value })}
					/>
					<TextField
						name="minimumAmount"
						label={`Minimum spend${currencySuffix}`}
						inputMode="decimal"
						placeholder="None"
						value={values.minimumAmount}
						error={errors.minimumAmount}
						disabled={disabled}
						onChange={(minimumAmount) => onChange({ minimumAmount })}
					/>
					<TextField
						name="maximumDiscountAmount"
						label={`Maximum discount${currencySuffix}`}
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
				<div className="customer-sheet__meta">
					{values.currencyOptions.map((row) => (
						<div key={row.id} className="customer-sheet__meta-row">
							<FieldControl
								value={row.currency}
								aria-label="Additional currency code"
								placeholder="Currency"
								disabled={disabled}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									onChange({
										currencyOptions: values.currencyOptions.map((item) =>
											item.id === row.id
												? {
														...item,
														currency: event.target.value.toUpperCase(),
													}
												: item,
										),
									})
								}
							/>
							<FieldControl
								inputMode="decimal"
								value={row.amountOff}
								aria-label="Amount off"
								placeholder="Amount off"
								disabled={disabled}
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									onChange({
										currencyOptions: values.currencyOptions.map((item) =>
											item.id === row.id
												? { ...item, amountOff: keepNumberText(event.target) }
												: item,
										),
									})
								}
							/>
							<Button
								variant="ghost"
								size="icon"
								aria-label="Remove currency option"
								disabled={disabled}
								onClick={() =>
									onChange({
										currencyOptions: values.currencyOptions.filter(
											(item) => item.id !== row.id,
										),
									})
								}
							>
								<X aria-hidden="true" />
							</Button>
						</div>
					))}
					<Button
						variant="outline"
						size="sm"
						className="customer-sheet__meta-add"
						disabled={disabled}
						onClick={() =>
							onChange({
								currencyOptions: [
									...values.currencyOptions,
									{
										id: nextRowId(values.currencyOptions),
										currency: "",
										amountOff: "",
										minimumAmount: "",
										maximumDiscountAmount: "",
									},
								],
							})
						}
					>
						<Plus aria-hidden="true" data-icon="inline-start" />
						Add currency option
					</Button>
				</div>
				{errors.currencyOptions === undefined ? null : (
					<Field name="currencyOptions" invalid>
						<FieldError match>{errors.currencyOptions}</FieldError>
					</Field>
				)}
			</div>

			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Limits</h3>
				<div className="customer-sheet__grid">
					<StepperField
						name="maxUses"
						label="Max uses"
						min={1}
						placeholder="Unlimited"
						value={values.maxUses}
						error={errors.maxUses}
						disabled={disabled}
						onChange={(maxUses) => onChange({ maxUses })}
					/>
					<StepperField
						name="maxUsesPerCustomer"
						label="Max uses per customer"
						min={1}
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
							<StepperField
								name="durationInMonths"
								label="Months"
								required
								min={1}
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
					<DateTimeField
						name="startsAt"
						label="Starts"
						description="Leave empty to start on creation."
						value={values.startsAt}
						error={errors.startsAt}
						disabled={disabled}
						onChange={(startsAt) => onChange({ startsAt })}
					/>
					<DateTimeField
						name="expiresAt"
						label="Expires"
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
					onErrors={onErrors}
				/>
			</div>
		</>
	);
};

export const DiscountCreateSheet = ({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const navigate = useNavigate();
	const report = useProviderReport(client);
	const currencies = useMemo(
		() => [...(report.data?.currencies ?? [])].sort(),
		[report.data],
	);
	const defaultCurrency = currencies[0] ?? "";
	const create = useCreateDiscount(client, open ? "inline" : "toast");
	const [values, setValues] = useState<DiscountFormValues>(() =>
		emptyDiscountForm(defaultCurrency),
	);
	const effectiveValues =
		values.currency === "" && defaultCurrency !== ""
			? { ...values, currency: defaultCurrency }
			: values;
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: createFormDirty(values),
		values: effectiveValues,
		check: (next) => verdictErrors(validateDiscountCreate(next), {}),
		noErrors: {},
		resetRequests: create.reset,
		seed: () => setValues(emptyDiscountForm(defaultCurrency)),
		clearForm: () => setValues(emptyDiscountForm(defaultCurrency)),
	});
	const { errors, setErrors, pending } = dialog;
	const [body, focusInvalid] = useInvalidFocus(CREATE_ORDER);
	const codeRefusal = discountCodeRefusal(create.error);

	useEffect(() => {
		if (codeRefusal === undefined) return;
		body.current?.querySelector<HTMLElement>('[name="code"]')?.focus();
	}, [codeRefusal, body]);

	const submit = (): void => {
		if (pending) return;
		const verdict = validateDiscountCreate(effectiveValues);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, values.metadata);
			return;
		}
		setErrors({});
		dialog.submitted();
		create.mutate(verdict.input, {
			onSuccess: (discount) => {
				toast.success({
					title: "Discount created",
					description: discount.code,
				});
				dialog.succeeded(() => {
					void navigate({ to: "/discounts/$id", params: { id: discount.id } });
				});
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Create discount</SheetTitle>
					<SheetDescription>
						Creates a discount code on this instance.
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<CreateFields
						values={effectiveValues}
						currencies={currencies}
						errors={
							codeRefusal === undefined
								? errors
								: { ...errors, code: errors.code ?? codeRefusal }
						}
						disabled={pending}
						onChange={(patch) => {
							if (codeRefusal !== undefined && patch.code !== undefined) {
								dialog.dismissFailure();
							}
							setValues((current) => ({ ...current, ...patch }));
						}}
						onSubmit={submit}
						onErrors={setErrors}
					/>
					<SheetError error={codeRefusal === undefined ? create.error : null} />
				</div>
				<p className="price-sheet__notice">{CREATE_NOTE}</p>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Create discount
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type EditForm = { shown: DiscountEditValues; values: DiscountEditValues };

const editFormFor = (discount: DiscountFull): EditForm => {
	const shown = discountEditForm(discount);
	return { shown, values: shown };
};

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
	const update = useUpdateDiscount(
		client,
		discount.id,
		open ? "inline" : "toast",
	);
	const [form, setForm] = useState<EditForm>(() => editFormFor(discount));
	const reseed = (): void => setForm(editFormFor(discount));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: editFormDirty(form.shown, form.values),
		values: form,
		check: (next) =>
			verdictErrors(discountUpdatePatch(next.shown, next.values), {}),
		noErrors: {},
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const [body, focusInvalid] = useInvalidFocus(EDIT_ORDER);

	const change = (patch: Partial<DiscountEditValues>): void =>
		setForm((current) => ({
			...current,
			values: { ...current.values, ...patch },
		}));

	const submit = (): void => {
		if (pending) return;
		const verdict = discountUpdatePatch(form.shown, form.values);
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
		dialog.submitted();
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast.success({ title: "Discount updated", description: saved.code });
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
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
								disabled={pending}
								onChange={(name) => change({ name })}
							/>
							<DescriptionField
								value={form.values.description}
								error={errors.description}
								disabled={pending}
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
								disabled={pending}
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
							disabled={pending}
							onMetadata={(metadata) => change({ metadata })}
							onErrors={setErrors}
						/>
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
						Save discount
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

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

	const submit = (): void => {
		remove.mutate(discount.id, {
			onSuccess: () => {
				toast.success({
					title: "Discount deleted",
					description: discount.code,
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
			title="Delete this discount?"
			description={`Deleting ${discount.code} marks it deleted on this instance and removes it from the discount list.`}
			target={deleteConfirmationTarget(discount)}
			action="Delete discount"
			pending={remove.isPending}
			onDelete={submit}
		/>
	);
};
