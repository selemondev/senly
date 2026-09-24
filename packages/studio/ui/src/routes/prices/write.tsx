import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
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
import { toast } from "@senly/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@senly/ui/toggle-group";
import { Link } from "@tanstack/react-router";
import { LoaderCircle, Plus, TriangleAlert, X } from "lucide-react";
import { useCallback, useId, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import { priceUpdateInputSchema } from "../../../../src/lanes/domain/contract";
import type {
	BillingInterval,
	PriceCreateResult,
	PriceFull,
	PriceSummary,
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import { MeterPicker } from "../../components/meter-picker";
import { explainDomainError } from "../../lib/domain-errors";
import {
	useArchivePrice,
	useCreatePrice,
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
	removeTier,
	tierRangeLabel,
	USAGE_AGGREGATIONS,
	validatePriceCreate,
	visibleFields,
} from "./price-form";
import type {
	PriceFormErrors,
	PriceFormValues,
	PriceTierRow,
} from "./price-form";

/** What a create answers when a step after the price itself failed. */
export type PartialPrice = Extract<
	PriceCreateResult,
	{ partial: unknown }
>["partial"];

type Patch = (patch: Partial<PriceFormValues>) => void;

/** Stripe's names for the three ways a price bills (spec Ruling 3). */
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

/**
 * The box's label says what the amount buys, which the model decides. The
 * tiered models have no amount box, so they have no entry.
 */
const AMOUNT_LABELS: Partial<Record<PricingModel, string>> = {
	PER_UNIT: "Price per unit (KES)",
	PACKAGE: "Price per package (KES)",
};

const AGGREGATION_ITEMS: Record<string, string> = Object.fromEntries(
	USAGE_AGGREGATIONS.map((option) => [option.aggregation, option.label]),
);

const ROUNDING_ITEMS: Record<string, string> = Object.fromEntries(
	QUANTITY_ROUNDINGS.map((option) => [option.rounding, option.label]),
);

const TIER_PARTS = ["upTo", "unitAmount", "flatAmount"] as const;

/**
 * The boxes an invalid submit can land in, in the order the form shows them.
 * Tier boxes are named by path, so the walk finds `errors.tierRows[1].upTo`
 * the way it finds `errors.amount`.
 */
export const priceFieldOrder = (tiers: readonly PriceTierRow[]): string[] => [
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
	inputMode,
	placeholder,
	description,
	onChange,
}: {
	name: string;
	label: string;
	value: string;
	error: string | undefined;
	disabled: boolean;
	inputMode: "decimal" | "numeric";
	placeholder?: string;
	description?: string;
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
				onChange(event.target.value)
			}
		/>
		{description === undefined ? null : (
			<FieldDescription>{description}</FieldDescription>
		)}
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

/**
 * One box of the tier table. Its column header is visible above it and
 * hidden from a screen reader, so the box names its own row and column.
 */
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
				onChange(event.target.value)
			}
		/>
		<FieldError match={error !== undefined}>{error}</FieldError>
	</Field>
);

const COUNT = new Intl.NumberFormat("en-US");

/**
 * A row's first unit: one past the bound above it, read by the form's own
 * bound parser. A bound still being typed shows as "…" rather than a number
 * that is not true yet; the row's own error says what is wrong with it.
 */
const tierFrom = (tiers: readonly PriceTierRow[], index: number): string => {
	const above = index === 0 ? 0 : boundFrom(tiers[index - 1]?.upTo ?? "");
	return above === undefined ? "…" : COUNT.format(above + 1);
};

/**
 * The tier table for Graduated and Volume, laid out as the detail page shows
 * it: from, up to, per unit, flat fee. The final row prices every unit above
 * the last bound, so its "up to" is not a box but the words that say so;
 * adding a row inserts above it, removing one reopens the new last row.
 *
 * Too narrow for four columns, each row stacks into labelled fields: every
 * cell carries its own visible label, which the table layout hides under
 * the one row of column heads. Both are hidden from a screen reader, since
 * every box names its own row and column.
 */
const TierEditor = ({
	tiers,
	errors,
	disabled,
	onTiers,
}: {
	tiers: PriceTierRow[];
	errors: PriceFormErrors;
	disabled: boolean;
	onTiers: (tiers: PriceTierRow[]) => void;
}): ReactElement => (
	<div className="price-sheet__tiers">
		<div
			className="price-sheet__tier-row price-sheet__tier-heads"
			aria-hidden="true"
		>
			<span className="price-sheet__tier-head price-sheet__tier-from">
				From
			</span>
			<span className="price-sheet__tier-head">Up to</span>
			<span className="price-sheet__tier-head">Per unit (KES)</span>
			<span className="price-sheet__tier-head">Flat fee (KES)</span>
		</div>
		{tiers.map((tier, index) => {
			const rowErrors = errors.tierRows?.[index];
			const range = tierRangeLabel(tiers, index);
			const last = index === tiers.length - 1;
			const named = `tier ${index + 1} (${range})`;
			return (
				// Tiers have no identity beyond their place in the table.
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
							Per unit (KES)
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
							Flat fee (KES)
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
						onClick={() => onTiers(removeTier(tiers, index))}
					>
						<X size={13} aria-hidden="true" />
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
			onClick={() => onTiers(addTier(tiers))}
		>
			<Plus size={13} aria-hidden="true" data-icon="inline-start" />
			Add tier
		</Button>
		{errors.tiers === undefined ? null : (
			<Field name="tiers" invalid>
				<FieldError match>{errors.tiers}</FieldError>
			</Field>
		)}
	</div>
);

/**
 * The price form, shared by Add price, Duplicate and the product create's
 * first price. Only the boxes the billing and model use are shown
 * ({@link visibleFields}); the rest keep what was typed, so switching model
 * and back loses nothing, and are never sent.
 *
 * `lifecycle` shows Active and "make default". The product create's first
 * price is always both, so it passes false. It passes `metadata` false too:
 * its sheet already has the product's metadata editor, and a second one
 * would repeat every box's name; the price's metadata is an Edit away.
 */
export const PriceFormFields = ({
	values,
	errors,
	disabled,
	lifecycle = true,
	metadata = true,
	onChange,
}: {
	values: PriceFormValues;
	errors: PriceFormErrors;
	disabled: boolean;
	lifecycle?: boolean;
	metadata?: boolean;
	onChange: Patch;
}): ReactElement => {
	const billingLabel = useId();
	const visible = visibleFields(values);
	const model = PRICING_MODELS.find((option) => option.model === values.model);
	// On a usage-based price this is the chosen meter's, which the box shows.
	const aggregation = priceAggregation(values);
	const plural = values.intervalCount.trim() !== "1";
	const intervalItems = Object.fromEntries(
		Object.entries(INTERVAL_NAMES).map(([interval, [one, many]]) => [
			interval,
			plural ? many : one,
		]),
	);

	return (
		<>
			<div className="customer-sheet__section">
				<h3 className="customer-sheet__section-title">Price</h3>
				<div className="customer-sheet__grid">
					<Field name="billing">
						<FieldLabel id={billingLabel}>Billing</FieldLabel>
						<ToggleGroup
							className="price-sheet__segments"
							aria-labelledby={billingLabel}
							value={[values.billing]}
							disabled={disabled}
							onValueChange={(next: unknown[]) => {
								// Pressing the pressed segment would empty the group; a
								// price always bills one way, so that press is ignored.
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
							label={AMOUNT_LABELS[values.model] ?? "Amount (KES)"}
							inputMode="decimal"
							placeholder="0.00"
							value={values.amount}
							error={errors.amount}
							disabled={disabled}
							onChange={(amount) => onChange({ amount })}
						/>
					) : null}

					{visible.has("tiers") ? (
						<div className="price-sheet__block">
							<span className="price-sheet__label">Tiers</span>
							<TierEditor
								tiers={values.tiers}
								errors={errors}
								disabled={disabled}
								onTiers={(tiers) => onChange({ tiers })}
							/>
						</div>
					) : null}

					{visible.has("packageSize") ? (
						<TextField
							name="packageSize"
							label="Units per package"
							inputMode="numeric"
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
						// The SDK refuses a usage-based price whose aggregation is not
						// its meter's, so the meter decides it and the box only says so.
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
									const picked = USAGE_AGGREGATIONS.find(
										(option) => option.aggregation === next,
									)?.aggregation;
									if (picked !== undefined) onChange({ aggregation: picked });
								}}
							>
								<SelectTrigger aria-label="Usage aggregation">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{USAGE_AGGREGATIONS.map((option) => (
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
						<Field name="meter" invalid={errors.meterId !== undefined}>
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
							<TextField
								name="intervalCount"
								label="Bill every"
								inputMode="numeric"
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
							<TextField
								name="trialDays"
								label="Trial days"
								inputMode="numeric"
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

/**
 * The submit button's pending state: a spinner beside the label it keeps.
 * Shared by the price, product and discount sheets.
 */
export const SubmitButton = ({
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

type CreateForm = { shown: PriceFormValues; values: PriceFormValues };

const createFormFor = (prefill: PriceFormValues | undefined): CreateForm => {
	const shown = prefill ?? emptyPriceForm();
	return { shown, values: shown };
};

/**
 * Add price and Duplicate. `prefill` is a duplicate's starting point
 * (`duplicatePriceForm`); without it the form starts empty. A failed write
 * leaves the sheet open with the typed values intact. The lane's refusal of
 * this price shows in the sheet, in the lane's own words
 * ({@link priceCreateFailure}): they say what became of the price, which the
 * shared toast's "nothing was saved" would get wrong after a refused tier
 * table. Any other failure is the toast's, as for every write. A partial
 * create is a success (the price exists), so the sheet closes and hands the
 * result to the page, which shows it as a `PartialPriceAlert` that stays
 * until the job is finished. `makeDefault` says whether the create asked to
 * become the default, which an `activate` partial never got as far as trying.
 */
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
	const create = useCreatePrice(client);
	const [form, setForm] = useState<CreateForm>(() => createFormFor(prefill));
	const [errors, setErrors] = useState<PriceFormErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus(
		priceFieldOrder(form.values.tiers),
	);
	// The body scrolls, and the refusal lands at its end, below the fold of
	// a long form: it is brought into view as it appears.
	const revealFailure = useCallback((node: HTMLDivElement | null) => {
		node?.scrollIntoView({ block: "nearest" });
	}, []);

	// Each opening starts from what this opening was asked for: a Duplicate
	// of another price must not inherit the last one's leftovers.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(createFormFor(prefill));
			setErrors({});
			setFailure(null);
		}
	}

	const submit = (): void => {
		if (create.isPending) return;
		setFailure(null);
		const verdict = validatePriceCreate(form.values, productId);
		if (verdict.state === "invalid") {
			setErrors(verdict.errors);
			focusInvalid(verdict.errors, form.values.metadata);
			return;
		}
		setErrors({});
		create.mutate(verdict.input, {
			onSuccess: (result) => {
				if ("price" in result) {
					toast({
						title: "Price created",
						description: `${formatPriceAmount(result.price)} · ${formatBilling(result.price)}`,
					});
				}
				onOpenChange(false);
				onCreated(result, verdict.input.makeDefault === true);
			},
			onError: (error) => {
				const refusal = priceCreateFailure(error);
				if (refusal !== null) {
					setFailure(refusal);
					return;
				}
				const copy = explainDomainError(error);
				toast({ title: copy.title, description: copy.body });
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(createFormFor(prefill));
		setErrors({});
		setFailure(null);
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		// Plain data throughout, so equal text is an unchanged form.
		if (JSON.stringify(form.values) !== JSON.stringify(form.shown)) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
			<SheetContent side="right" className="customer-sheet">
				<SheetHeader>
					<SheetTitle>
						{prefill === undefined ? "New price" : "Duplicate price"}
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
						disabled={create.isPending}
						onChange={(patch) =>
							setForm((current) => ({
								...current,
								values: { ...current.values, ...patch },
							}))
						}
					/>
					{failure === null ? null : (
						<Alert variant="destructive" ref={revealFailure}>
							<TriangleAlert aria-hidden="true" />
							<AlertDescription>{failure}</AlertDescription>
						</Alert>
					)}
				</div>
				<SheetFooter>
					<SheetClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</SheetClose>
					<SubmitButton pending={create.isPending} onClick={submit}>
						Create price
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

type EditValues = { active: boolean; metadata: MetadataRow[] };
type EditForm = { shown: EditValues; values: EditValues };

const editFormFor = (price: PriceFull): EditForm => {
	const shown = {
		active: price.active,
		metadata: metadataRows(price.metadata),
	};
	return { shown, values: shown };
};

const EDIT_NOTE =
	"Amount, billing and model can't change once a price exists. Duplicate this price to create a new one, then archive this one.";

/**
 * A price changes only `active` and `metadata` (spec Ruling 2), so that is
 * all this sheet offers, with the sentence that says why and what to do
 * instead. Metadata is sent whole or not at all: the column is assigned, so
 * a partial bag would delete what it omits.
 */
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
	const update = useUpdatePrice(client, price.id);
	const [form, setForm] = useState<EditForm>(() => editFormFor(price));
	const [errors, setErrors] = useState<MetadataErrors>({});
	const [discarding, setDiscarding] = useState(false);
	const [seeded, setSeeded] = useState(open);
	const [body, focusInvalid] = useInvalidFocus([]);

	// Opening again re-reads the price, so a stale metadata bag never
	// overwrites keys written since.
	if (seeded !== open) {
		setSeeded(open);
		if (open) {
			setForm(editFormFor(price));
			setErrors({});
		}
	}

	const metadata = metadataPatch(form.shown.metadata, form.values.metadata);
	const changed =
		form.values.active !== form.shown.active || metadata.state !== "unchanged";

	const submit = (): void => {
		if (update.isPending) return;
		if (metadata.state === "invalid") {
			const invalid = { metadataRows: metadata.rows };
			setErrors(invalid);
			focusInvalid(invalid, form.values.metadata);
			return;
		}
		// Nothing changed is not a request: the callable refuses an empty body.
		if (!changed) {
			onOpenChange(false);
			return;
		}
		// Only what changed is sent, and parsing is what proves the bag is JSON.
		const parsed = priceUpdateInputSchema.safeParse({
			active:
				form.values.active === form.shown.active
					? undefined
					: form.values.active,
			metadata: metadata.state === "changed" ? metadata.map : undefined,
		});
		if (!parsed.success) {
			const invalid = {
				metadata: parsed.error.issues[0]?.message ?? "Check the metadata",
			};
			setErrors(invalid);
			focusInvalid(invalid, form.values.metadata);
			return;
		}
		setErrors({});
		update.mutate(parsed.data, {
			onSuccess: (saved) => {
				toast({
					title: "Price updated",
					description: `${formatPriceAmount(saved)} · ${formatBilling(saved)}`,
				});
				onOpenChange(false);
			},
		});
	};

	const discard = (): void => {
		setDiscarding(false);
		setForm(editFormFor(price));
		setErrors({});
		onOpenChange(false);
	};

	const close = (next: boolean): void => {
		if (next) {
			onOpenChange(true);
			return;
		}
		if (changed) {
			setDiscarding(true);
			return;
		}
		onOpenChange(false);
	};

	return (
		<Sheet open={open} onOpenChange={close}>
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
								disabled={update.isPending}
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
							disabled={update.isPending}
							onMetadata={(rows) =>
								setForm((current) => ({
									...current,
									values: { ...current.values, metadata: rows },
								}))
							}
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

/** Archiving is final: an archived price can never be activated again. */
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
				toast({
					title: "Price archived",
					description: `${formatPriceAmount(price)} · ${formatBilling(price)}`,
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
						variant="destructive"
						size="sm"
						disabled={archive.isPending}
						aria-busy={archive.isPending}
						onClick={submit}
					>
						{archive.isPending ? (
							<LoaderCircle
								className="domain-spin"
								aria-hidden="true"
								data-icon="inline-start"
							/>
						) : null}
						Archive price
					</Button>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};

/**
 * A create that made the price but not everything asked of it (spec Ruling
 * 4). It stays on the page, never a toast, until the reader finishes the
 * job or leaves: the lane's message says exactly what exists, and the button
 * runs the step that did not happen. The lane stops at a failed activation,
 * so when the create also asked to be the default, activating hands over to
 * "Make default" rather than calling the job done. `onResolved` drops the
 * alert once the last step lands.
 */
export const PartialPriceAlert = ({
	partial,
	makeDefault,
	productId,
	onResolved,
}: {
	partial: PartialPrice;
	/** Whether the create asked for this price to become the default. */
	makeDefault: boolean;
	/** The product whose default "Make default" moves. */
	productId: string;
	onResolved: () => void;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const activate = useUpdatePrice(client, partial.priceId);
	const setDefault = useUpdateProduct(client, productId);
	const [activated, setActivated] = useState(false);
	const activating = partial.failedStep === "activate" && !activated;
	const pending = activating ? activate.isPending : setDefault.isPending;
	const action = activating ? "Activate price" : "Make default";

	const finish = (): void => {
		if (activating) {
			activate.mutate(
				{ active: true },
				{
					onSuccess: () => {
						toast({ title: "Price activated" });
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
					toast({ title: "Default price updated" });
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
						disabled={handshake.readOnly || pending}
						aria-busy={pending}
						aria-label={
							handshake.readOnly
								? `${action} — unavailable, this connector is read-only`
								: action
						}
						onClick={finish}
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
