import { Alert, AlertDescription, AlertTitle } from "@senly/ui/react/alert";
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
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Field,
	FieldControl,
	FieldDescription,
	FieldError,
	FieldLabel,
} from "@senly/ui/react/field";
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
import { toast } from "@senly/ui/react/toast";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/react/toggle-group";
import { Link } from "@tanstack/react-router";
import { Plus, TriangleAlert, X } from "lucide-react";
import {
	useCallback,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import type { ChangeEvent, ReactElement } from "react";

import { priceUpdateInputSchema } from "../../../../src/lanes/domain/contract";
import type {
	BillingInterval,
	PriceCreateResult,
	PriceFull,
	PriceUpdateInput,
	PriceSummary,
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import { verdictErrors } from "../../components/field-errors";
import { MeterPicker } from "../../components/meter-picker";
import { SheetError } from "../../components/sheet-error";
import { useWriteDialog } from "../../components/use-write-dialog";
import { disabledActionLabel, READ_ONLY_REASON } from "../../lib/detail-copy";
import { keepNumberText } from "../../lib/number-text";
import {
	useArchivePrice,
	useCreatePrice,
	usePrice,
	useProviderReport,
	useUpdatePrice,
	useUpdateProduct,
} from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";
import {
	DiscardGuard,
	MetadataEditor,
	useInvalidFocus,
} from "../customers/write";
import type { MetadataErrors } from "../customers/write";
import { metadataPatch, metadataRows } from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { StepperField } from "../invoices/write";
import {
	formatBilling,
	formatPriceAmount,
	PRICING_MODEL_LABELS,
} from "../products/detail";
import {
	addTier,
	boundFrom,
	editTier,
	emptyPriceForm,
	PRICING_MODELS,
	priceAggregation,
	priceCreateFailure,
	QUANTITY_ROUNDINGS,
	RECORD_AGGREGATIONS,
	removeTier,
	tierErrorsAfterAdd,
	tierErrorsAfterRemove,
	tierRangeLabel,
	USAGE_AGGREGATIONS,
	TAX_BEHAVIORS,
	validatePriceCreate,
	visibleFields,
} from "./price-form";
import type {
	PriceFormErrors,
	PriceFormValues,
	PriceTierRow,
} from "./price-form";

export type PartialPrice = Extract<
	PriceCreateResult,
	{ partial: unknown }
>["partial"];

const priceLine = (price: PriceSummary): string =>
	`${formatPriceAmount(price)} · ${formatBilling(price)}`;

type Patch = (patch: Partial<PriceFormValues>) => void;

const BILLING_OPTIONS: readonly { billing: PriceType; label: string }[] = [
	{ billing: "ONE_TIME", label: "One-time" },
	{ billing: "RECURRING", label: "Recurring" },
	{ billing: "METERED", label: "Usage-based" },
];

const INTERVAL_NAMES: Record<BillingInterval, [string, string]> = {
	DAY: ["Day", "Days"],
	WEEK: ["Week", "Weeks"],
	MONTH: ["Month", "Months"],
	YEAR: ["Year", "Years"],
};

const AMOUNT_LABELS: Partial<Record<PricingModel, string>> = {
	PER_UNIT: "Price per unit",
	PACKAGE: "Price per package",
};

const withCurrency = (label: string, currency: string): string =>
	currency.trim() === ""
		? label
		: `${label} (${currency.trim().toUpperCase()})`;

const AGGREGATION_ITEMS: Record<string, string> = Object.fromEntries(
	USAGE_AGGREGATIONS.map((option) => [option.aggregation, option.label]),
);

const ROUNDING_ITEMS: Record<string, string> = Object.fromEntries(
	QUANTITY_ROUNDINGS.map((option) => [option.rounding, option.label]),
);

const TIER_PARTS = ["upTo", "unitAmount", "flatAmount"] as const;

export const priceFieldOrder = (tiers: readonly PriceTierRow[]): string[] => [
	"currency",
	"amount",
	...tiers.flatMap((_, index) =>
		TIER_PARTS.map((part) => `tierRows.${index}.${part}`),
	),
	"tiers",
	"packageSize",
	"rounding",
	"aggregation",
	"meterId",
	"intervalCount",
	"interval",
	"trialDays",
];

const TextField = ({
	name,
	label,
	value,
	error,
	disabled,
	placeholder,
	description,
	required = false,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	placeholder?: string;
	description?: string;
	required?: boolean;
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
		{description === undefined || error !== undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const TierBox = ({
	name,
	label,
	value,
	error,
	disabled,
	placeholder,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	placeholder?: string;
	onChange: (value: string) => void;
}): ReactElement => (
	<Field name={name} invalid={error !== undefined}>
		<FieldControl
			inputMode="decimal"
			aria-label={label}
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

const COUNT = new Intl.NumberFormat("en-US");

const tierFrom = (tiers: readonly PriceTierRow[], index: number): string => {
	const above = index === 0 ? 0 : boundFrom(tiers[index - 1]?.upTo ?? "");
	return above === undefined ? "…" : COUNT.format(above + 1);
};

const TierEditor = ({
	currency,
	tiers,
	errors,
	disabled,
	onTiers,
	onErrors,
}: {
	currency: string;
	tiers: PriceTierRow[];
	errors: PriceFormErrors;
	disabled: boolean;
	onTiers: (tiers: PriceTierRow[]) => void;
	onErrors: (shift: (errors: PriceFormErrors) => PriceFormErrors) => void;
}): ReactElement => {
	const unitLabel = withCurrency("Per unit", currency);
	const flatLabel = withCurrency("Flat fee", currency);
	return (
		<div className="price-sheet__tiers">
			<div
				className="price-sheet__tier-row price-sheet__tier-heads"
				aria-hidden="true"
			>
				<span className="price-sheet__tier-head price-sheet__tier-from">
					From
				</span>
				<span className="price-sheet__tier-head">Up to</span>
				<span className="price-sheet__tier-head">{unitLabel}</span>
				<span className="price-sheet__tier-head">{flatLabel}</span>
			</div>
			{tiers.map((tier, index) => {
				const rowErrors = errors.tierRows?.[index];
				const range = tierRangeLabel(tiers, index);
				const last = index === tiers.length - 1;
				const named = `tier ${index + 1} (${range})`;
				return (
					<div key={index} className="price-sheet__tier-row">
						<div className="price-sheet__tier-cell" data-cell="from">
							<span className="price-sheet__tier-label" aria-hidden="true">
								From
							</span>
							<span className="price-sheet__tier-from">
								{tierFrom(tiers, index)}
							</span>
						</div>
						<div className="price-sheet__tier-cell" data-cell="up-to">
							<span className="price-sheet__tier-label" aria-hidden="true">
								Up to
							</span>
							{last ? (
								<span className="price-sheet__tier-open">and above</span>
							) : (
								<TierBox
									name={`tierRows.${index}.upTo`}
									label={`Up to, ${named}`}
									value={tier.upTo}
									error={rowErrors?.upTo}
									disabled={disabled}
									onChange={(upTo) => onTiers(editTier(tiers, index, { upTo }))}
								/>
							)}
						</div>
						<div className="price-sheet__tier-cell" data-cell="unit">
							<span className="price-sheet__tier-label" aria-hidden="true">
								{unitLabel}
							</span>
							<TierBox
								name={`tierRows.${index}.unitAmount`}
								label={`Per unit amount, ${named}`}
								value={tier.unitAmount}
								error={rowErrors?.unitAmount}
								disabled={disabled}
								onChange={(unitAmount) =>
									onTiers(editTier(tiers, index, { unitAmount }))
								}
							/>
						</div>
						<div className="price-sheet__tier-cell" data-cell="flat">
							<span className="price-sheet__tier-label" aria-hidden="true">
								{flatLabel}
							</span>
							<TierBox
								name={`tierRows.${index}.flatAmount`}
								label={`Flat fee, ${named}`}
								value={tier.flatAmount}
								error={rowErrors?.flatAmount}
								disabled={disabled}
								placeholder="None"
								onChange={(flatAmount) =>
									onTiers(editTier(tiers, index, { flatAmount }))
								}
							/>
						</div>
						<Button
							variant="ghost"
							size="icon"
							className="price-sheet__tier-remove"
							aria-label={
								tiers.length === 1
									? "Remove tier — a table needs at least one"
									: `Remove ${named}`
							}
							disabled={disabled || tiers.length === 1}
							focusableWhenDisabled
							onClick={() => {
								onTiers(removeTier(tiers, index));
								onErrors((current) =>
									tierErrorsAfterRemove(current, tiers.length, index),
								);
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
				name="tiers"
				className="customer-sheet__meta-add"
				disabled={disabled}
				onClick={() => {
					onTiers(addTier(tiers));
					onErrors((current) => tierErrorsAfterAdd(current, tiers.length));
				}}
			>
				<Plus aria-hidden="true" data-icon="inline-start" />
				Add tier
			</Button>
			{errors.tiers === undefined ? null : (
				<Field name="tiers" invalid>
					<FieldError match>{errors.tiers}</FieldError>
				</Field>
			)}
		</div>
	);
};

export const PriceFormFields = ({
	values,
	errors,
	disabled,
	lifecycle = true,
	metadata = true,
	currencies = [],
	onChange,
	onErrors,
}: {
	values: PriceFormValues;
	errors: PriceFormErrors;
	disabled: boolean;
	lifecycle?: boolean;
	metadata?: boolean;
	currencies?: readonly string[];
	onChange: Patch;
	onErrors: (shift: (errors: PriceFormErrors) => PriceFormErrors) => void;
}): ReactElement => {
	const billingLabel = useId();
	const vatLabel = useId();
	const visible = visibleFields(values);
	const model = PRICING_MODELS.find((option) => option.model === values.model);
	const aggregation = priceAggregation(values);
	const taxBehavior = TAX_BEHAVIORS.find(
		(option) => option.taxBehavior === values.taxBehavior,
	);
	const plural = values.intervalCount.trim() !== "1";
	const intervalItems = Object.fromEntries(
		Object.entries(INTERVAL_NAMES).map(([interval, [one, many]]) => [
			interval,
			plural ? many : one,
		]),
	);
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

	return (
		<>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Price</h3>
				<div className="customer-sheet__grid">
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
								disabled={disabled}
								onValueChange={(next) => {
									if (next !== null) onChange({ currency: next });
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

					<Field name="billing">
						<FieldLabel id={billingLabel}>Billing</FieldLabel>
						<ToggleGroup
							className="price-sheet__segments"
							aria-labelledby={billingLabel}
							value={[values.billing]}
							disabled={disabled}
							onValueChange={(next: unknown[]) => {
								const billing = BILLING_OPTIONS.find(
									(option) => option.billing === next[0],
								)?.billing;
								if (billing !== undefined) onChange({ billing });
							}}
						>
							{BILLING_OPTIONS.map((option) => (
								<ToggleGroupItem
									key={option.billing}
									value={option.billing}
									className="price-sheet__segment"
								>
									{option.label}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
					</Field>

					<Field name="model">
						<FieldLabel>Pricing model</FieldLabel>
						<Select
							items={PRICING_MODEL_LABELS}
							value={values.model}
							disabled={disabled}
							onValueChange={(next: unknown) => {
								const chosen = PRICING_MODELS.find(
									(option) => option.model === next,
								)?.model;
								if (chosen !== undefined) onChange({ model: chosen });
							}}
						>
							<SelectTrigger aria-label="Pricing model">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{PRICING_MODELS.map((option) => (
									<SelectItem key={option.model} value={option.model}>
										<span className="price-sheet__option">
											<span>{option.label}</span>
											<span className="price-sheet__option-hint">
												{option.description}
											</span>
										</span>
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{model === undefined ? null : (
							<FieldDescription>{model.description}</FieldDescription>
						)}
					</Field>

					{visible.has("amount") ? (
						<TextField
							name="amount"
							label={withCurrency(
								AMOUNT_LABELS[values.model] ?? "Amount",
								values.currency,
							)}
							required
							placeholder="0.00"
							value={values.amount}
							error={errors.amount}
							disabled={disabled}
							onChange={(amount) => onChange({ amount })}
						/>
					) : null}

					<Field name="taxBehavior">
						<FieldLabel id={vatLabel}>VAT</FieldLabel>
						<ToggleGroup
							className="price-sheet__segments"
							aria-labelledby={vatLabel}
							value={[values.taxBehavior]}
							disabled={disabled}
							onValueChange={(next) => {
								const chosen = TAX_BEHAVIORS.find(
									(option) => option.taxBehavior === next[0],
								)?.taxBehavior;
								if (chosen !== undefined) onChange({ taxBehavior: chosen });
							}}
						>
							{TAX_BEHAVIORS.map((option) => (
								<ToggleGroupItem
									key={option.taxBehavior}
									value={option.taxBehavior}
									className="price-sheet__segment"
								>
									{option.label}
								</ToggleGroupItem>
							))}
						</ToggleGroup>
						{taxBehavior === undefined ? null : (
							<FieldDescription>{taxBehavior.description}</FieldDescription>
						)}
					</Field>

					{visible.has("tiers") ? (
						<div className="price-sheet__block">
							<span className="price-sheet__label">Tiers</span>
							<TierEditor
								currency={values.currency}
								tiers={values.tiers}
								errors={errors}
								disabled={disabled}
								onTiers={(tiers) => onChange({ tiers })}
								onErrors={onErrors}
							/>
						</div>
					) : null}

					{visible.has("packageSize") ? (
						<StepperField
							name="packageSize"
							label="Units per package"
							required
							min={1}
							value={values.packageSize}
							error={errors.packageSize}
							disabled={disabled}
							onChange={(packageSize) => onChange({ packageSize })}
						/>
					) : null}

					{visible.has("rounding") ? (
						<Field name="rounding" invalid={errors.rounding !== undefined}>
							<FieldLabel>Partial packages</FieldLabel>
							<Select
								items={ROUNDING_ITEMS}
								value={values.rounding}
								disabled={disabled}
								onValueChange={(next: unknown) => {
									const rounding = QUANTITY_ROUNDINGS.find(
										(option) => option.rounding === next,
									)?.rounding;
									if (rounding !== undefined) onChange({ rounding });
								}}
							>
								<SelectTrigger aria-label="Partial packages">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{QUANTITY_ROUNDINGS.map((option) => (
										<SelectItem key={option.rounding} value={option.rounding}>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<FieldError match={errors.rounding !== undefined}>
								{errors.rounding}
							</FieldError>
						</Field>
					) : null}

					{visible.has("aggregation") && values.billing === "METERED" ? (
						<Field name="aggregation">
							<FieldLabel>Usage aggregation</FieldLabel>
							<FieldControl
								value={
									aggregation === null ? "" : AGGREGATION_ITEMS[aggregation]
								}
								placeholder="Set by the meter"
								readOnly
								autoComplete="off"
							/>
							<FieldDescription>
								A usage-based price adds up units the way its meter does.
							</FieldDescription>
						</Field>
					) : visible.has("aggregation") ? (
						<Field
							name="aggregation"
							invalid={errors.aggregation !== undefined}
						>
							<FieldLabel>Usage aggregation</FieldLabel>
							<Select
								items={AGGREGATION_ITEMS}
								value={values.aggregation}
								disabled={disabled}
								onValueChange={(next: unknown) => {
									const picked = RECORD_AGGREGATIONS.find(
										(option) => option.aggregation === next,
									)?.aggregation;
									if (picked !== undefined) onChange({ aggregation: picked });
								}}
							>
								<SelectTrigger aria-label="Usage aggregation">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{RECORD_AGGREGATIONS.map((option) => (
										<SelectItem
											key={option.aggregation}
											value={option.aggregation}
										>
											{option.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<FieldDescription>
								How the units in a billing period add up.
							</FieldDescription>
							<FieldError match={errors.aggregation !== undefined}>
								{errors.aggregation}
							</FieldError>
						</Field>
					) : null}
					{visible.has("meterId") ? (
						<Field name="meter" invalid={errors.meterId !== undefined} required>
							<FieldLabel>Meter</FieldLabel>
							<MeterPicker
								name="meterId"
								value={values.meterId}
								invalid={errors.meterId !== undefined}
								disabled={disabled}
								onValueChange={(meter) =>
									onChange({
										meterId: meter?.id ?? null,
										meterAggregation: meter?.aggregation ?? null,
									})
								}
							/>
							<FieldError match={errors.meterId !== undefined}>
								{errors.meterId}
							</FieldError>
						</Field>
					) : null}
				</div>
			</div>

			{visible.has("interval") ? (
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Billing period</h3>
					<div className="customer-sheet__grid">
						<div className="price-sheet__pair">
							<StepperField
								name="intervalCount"
								label="Bill every"
								required
								min={1}
								value={values.intervalCount}
								error={errors.intervalCount}
								disabled={disabled}
								onChange={(intervalCount) => onChange({ intervalCount })}
							/>
							<Field name="interval" invalid={errors.interval !== undefined}>
								<FieldLabel>Period</FieldLabel>
								<Select
									items={intervalItems}
									value={values.interval}
									disabled={disabled}
									onValueChange={(next: unknown) => {
										const interval = Object.keys(INTERVAL_NAMES).find(
											(key): key is BillingInterval => key === next,
										);
										if (interval !== undefined) onChange({ interval });
									}}
								>
									<SelectTrigger aria-label="Period">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{Object.entries(intervalItems).map(([interval, label]) => (
											<SelectItem key={interval} value={interval}>
												{label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FieldError match={errors.interval !== undefined}>
									{errors.interval}
								</FieldError>
							</Field>
						</div>
						{visible.has("trialDays") ? (
							<StepperField
								name="trialDays"
								label="Trial days"
								min={0}
								placeholder="None"
								value={values.trialDays}
								error={errors.trialDays}
								disabled={disabled}
								onChange={(trialDays) => onChange({ trialDays })}
							/>
						) : null}
					</div>
				</div>
			) : null}

			{lifecycle ? (
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Availability</h3>
					<div className="customer-sheet__grid">
						<label className="price-sheet__check">
							<Checkbox
								checked={values.active}
								disabled={disabled}
								onCheckedChange={(active: boolean) => onChange({ active })}
							/>
							Active
						</label>
						<label className="price-sheet__check">
							<Checkbox
								checked={values.makeDefault}
								disabled={disabled}
								onCheckedChange={(makeDefault: boolean) =>
									onChange({ makeDefault })
								}
							/>
							Make this the default price
						</label>
					</div>
				</div>
			) : null}

			{metadata ? (
				<div className="customer-sheet__section">
					<h3 className="customer-sheet__section-title">Metadata</h3>
					<MetadataEditor
						rows={values.metadata}
						errors={errors}
						disabled={disabled}
						onMetadata={(rows) => onChange({ metadata: rows })}
						onErrors={onErrors}
					/>
				</div>
			) : null}

			{errors.form === undefined ? null : (
				<Field name="form" invalid>
					<FieldError match>{errors.form}</FieldError>
				</Field>
			)}
		</>
	);
};

type CreateForm = { shown: PriceFormValues; values: PriceFormValues };

const createFormFor = (
	prefill: PriceFormValues | undefined,
	defaultCurrency: string,
): CreateForm => {
	const shown = prefill ?? emptyPriceForm(defaultCurrency);
	return { shown, values: shown };
};

export const PriceCreateSheet = ({
	productId,
	prefill,
	open,
	onOpenChange,
	onCreated,
}: {
	productId: string;
	prefill?: PriceFormValues;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated: (result: PriceCreateResult, makeDefault: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const report = useProviderReport(client);
	const currencies = useMemo(
		() => report.data?.currencies ?? [],
		[report.data],
	);
	const defaultCurrency = currencies[0] ?? "";
	const source = prefill === undefined ? null : JSON.stringify(prefill);
	const [form, setForm] = useState<CreateForm>(() =>
		createFormFor(prefill, defaultCurrency),
	);
	const savedForm = useRef(form);
	const reseed = (): void => setForm(createFormFor(prefill, defaultCurrency));
	useEffect(() => {
		if (prefill !== undefined || defaultCurrency === "") return;
		setForm((current) =>
			current.values.currency !== ""
				? current
				: {
						shown: { ...current.shown, currency: defaultCurrency },
						values: { ...current.values, currency: defaultCurrency },
					},
		);
	}, [defaultCurrency, prefill]);
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: JSON.stringify(form.values) !== JSON.stringify(form.shown),
		values: form.values,
		check: (values) =>
			verdictErrors(validatePriceCreate(values, productId), {}),
		noErrors: {},
		resetRequests: () => create.reset(),
		subject: source,
		seed: reseed,
		resume: () => setForm(savedForm.current),
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const create = useCreatePrice(
		client,
		open && dialog.ownsWrite ? "inline" : "toast",
	);
	const failure = dialog.ownsWrite ? create.error : null;
	const refusal = failure === null ? null : priceCreateFailure(failure);
	const [body, focusInvalid] = useInvalidFocus(
		priceFieldOrder(form.values.tiers),
	);
	const revealFailure = useCallback((node: HTMLDivElement | null) => {
		node?.scrollIntoView({ block: "nearest" });
	}, []);

	const submit = (): void => {
		if (pending) return;
		const verdict = validatePriceCreate(form.values, productId);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values.metadata);
			return;
		}
		setErrors({});
		savedForm.current = form;
		dialog.submitted();
		create.mutate(verdict.input, {
			onSuccess: (result) => {
				if ("price" in result) {
					toast.success({
						title: "Price created",
						description: priceLine(result.price),
					});
				}
				dialog.succeeded();
				onCreated(result, verdict.input.makeDefault === true);
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>
						{prefill === undefined ? "Create price" : "Duplicate price"}
					</SheetTitle>
					<SheetDescription>
						{prefill === undefined
							? "Adds a price to this product."
							: "A new price with this one's settings. Once it's live, archive the price it replaces."}
					</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<PriceFormFields
						values={form.values}
						errors={errors}
						disabled={pending}
						currencies={currencies}
						onChange={(patch) =>
							setForm((current) => ({
								...current,
								values: { ...current.values, ...patch },
							}))
						}
						onErrors={setErrors}
					/>
					{refusal === null ? (
						<SheetError error={failure} />
					) : (
						<Alert variant="destructive" ref={revealFailure}>
							<TriangleAlert aria-hidden="true" />
							<AlertDescription>{refusal}</AlertDescription>
						</Alert>
					)}
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<Button size="sm" pending={pending} onClick={submit}>
						Create price
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

type EditValues = { active: boolean; metadata: MetadataRow[] };
type EditForm = { shown: EditValues; values: EditValues };

const editFormFor = (price: PriceFull): EditForm => {
	const shown = {
		active: price.active,
		metadata: metadataRows(price.metadata),
	};
	return { shown, values: shown };
};

const editVerdict = (
	form: EditForm,
):
	| { state: "invalid"; errors: MetadataErrors }
	| { state: "unchanged" }
	| { state: "ready"; input: PriceUpdateInput } => {
	const metadata = metadataPatch(form.shown.metadata, form.values.metadata);
	if (metadata.state === "invalid") {
		return { state: "invalid", errors: { metadataRows: metadata.rows } };
	}
	const active =
		form.values.active === form.shown.active ? undefined : form.values.active;
	if (active === undefined && metadata.state === "unchanged") {
		return { state: "unchanged" };
	}
	const parsed = priceUpdateInputSchema.safeParse({
		active,
		metadata: metadata.state === "changed" ? metadata.map : undefined,
	});
	if (!parsed.success) {
		return {
			state: "invalid",
			errors: {
				metadata: parsed.error.issues[0]?.message ?? "Check the metadata",
			},
		};
	}
	return { state: "ready", input: parsed.data };
};

const EDIT_NOTE =
	"Amount, VAT, billing and model can't change once a price exists. Duplicate this price to create a new one, then archive this one.";

export const PriceEditSheet = ({
	price,
	open,
	onOpenChange,
}: {
	price: PriceFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const update = useUpdatePrice(client, price.id, open ? "inline" : "toast");
	const [form, setForm] = useState<EditForm>(() => editFormFor(price));
	const changed = editVerdict(form).state !== "unchanged";
	const reseed = (): void => setForm(editFormFor(price));
	const dialog = useWriteDialog({
		open,
		onOpenChange,
		dirty: changed,
		values: form,
		check: (values) => verdictErrors(editVerdict(values), {}),
		noErrors: {},
		resetRequests: update.reset,
		seed: reseed,
		clearForm: reseed,
	});
	const { errors, setErrors, pending } = dialog;
	const [body, focusInvalid] = useInvalidFocus([]);

	const submit = (): void => {
		if (pending) return;
		const verdict = editVerdict(form);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values.metadata);
			return;
		}
		if (verdict.state === "unchanged") {
			onOpenChange(false);
			return;
		}
		setErrors({});
		dialog.submitted();
		update.mutate(verdict.input, {
			onSuccess: (saved) => {
				toast.success({
					title: "Price updated",
					description: priceLine(saved),
				});
				dialog.succeeded();
			},
			onError: () => dialog.failed(),
		});
	};

	return (
		<Sheet {...dialog.sheet}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>Edit price</SheetTitle>
					<SheetDescription>{EDIT_NOTE}</SheetDescription>
				</SheetHeader>
				<div className="customer-sheet__body" ref={body}>
					<div className="customer-sheet__section">
						<h3 className="customer-sheet__section-title">Availability</h3>
						<label className="price-sheet__check">
							<Switch
								checked={form.values.active}
								disabled={pending}
								onCheckedChange={(active: boolean) =>
									setForm((current) => ({
										...current,
										values: { ...current.values, active },
									}))
								}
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
							onMetadata={(rows) =>
								setForm((current) => ({
									...current,
									values: { ...current.values, metadata: rows },
								}))
							}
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
						Save price
					</Button>
				</SheetFooter>
				<DiscardGuard {...dialog.discardGuard} />
			</SheetContent>
		</Sheet>
	);
};

export const PriceArchiveDialog = ({
	price,
	open,
	onOpenChange,
}: {
	price: PriceSummary;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const client = useDomainClient();
	const archive = useArchivePrice(client, price.id);

	const submit = (): void => {
		archive.mutate(undefined, {
			onSuccess: () => {
				toast.success({
					title: "Price archived",
					description: priceLine(price),
				});
				onOpenChange(false);
			},
		});
	};

	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent className="domain-write">
				<AlertDialogHeader>
					<AlertDialogTitle>Archive this price?</AlertDialogTitle>
					<AlertDialogDescription>
						Archived prices can't be used for new purchases or subscriptions.
						Existing subscriptions on this price keep running.
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</AlertDialogClose>
					<Button
						variant="default"
						size="sm"
						pending={archive.isPending}
						onClick={submit}
					>
						Archive price
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

export const PartialPriceAlert = ({
	partial,
	makeDefault,
	productId,
	onResolved,
}: {
	partial: PartialPrice;
	makeDefault: boolean;
	productId: string;
	onResolved: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const activate = useUpdatePrice(client, partial.priceId, "toast");
	const created = usePrice(client, partial.priceId);
	const setDefault = useUpdateProduct(client, productId, "toast");
	const [activated, setActivated] = useState(false);
	const activating = partial.failedStep === "activate" && !activated;
	const pending = activating ? activate.isPending : setDefault.isPending;
	const action = activating ? "Activate price" : "Make default";

	const finish = (): void => {
		if (activating) {
			activate.mutate(
				{ active: true },
				{
					onSuccess: (saved) => {
						toast.success({
							title: "Price activated",
							description: priceLine(saved),
						});
						if (makeDefault) setActivated(true);
						else onResolved();
					},
				},
			);
			return;
		}
		setDefault.mutate(
			{ default_price: partial.priceId },
			{
				onSuccess: () => {
					toast.success({
						title: "Default price updated",
						description:
							created.data === undefined
								? undefined
								: priceLine(created.data.price),
					});
					onResolved();
				},
			},
		);
	};

	return (
		<Alert variant="warning" className="price-partial">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle>
				{activating
					? "The price was created but isn't active"
					: "The price was created but isn't the default"}
			</AlertTitle>
			<AlertDescription className="price-partial__body">
				<p className="price-partial__message">
					{activated
						? "The price is active now. Make it the product's default to finish."
						: partial.message}
				</p>
				<div className="price-partial__actions">
					<Button
						variant="outline"
						size="sm"
						pending={pending}
						disabled={handshake.readOnly}
						aria-label={
							handshake.readOnly
								? disabledActionLabel(action, READ_ONLY_REASON)
								: action
						}
						onClick={finish}
					>
						{action}
					</Button>
					<Link
						to="/prices/$id"
						params={{ id: partial.priceId }}
						className="domain-row-link"
					>
						Open the new price
					</Link>
				</div>
			</AlertDescription>
		</Alert>
	);
};
