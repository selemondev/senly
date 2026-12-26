import { TaxBehavior } from "@senly/shared";
import * as z from "zod";

import {
	priceCreateInputSchema,
	publishedCurrencySchema,
} from "../../../../src/lanes/domain/contract";
import type {
	BillingInterval,
	PriceCreateInput,
	PriceCreateInputDraft,
	PriceDetail,
	PriceType,
	PricingModel,
} from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import {
	assembleMetadata,
	metadataRows,
	NO_SEEDED_KEYS,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";

export const PRICING_MODELS = [
	{
		model: "FLAT",
		label: "Standard",
		description: "Charge the same amount for each unit or purchase.",
	},
	{
		model: "PER_UNIT",
		label: "Per unit",
		description: "Charge for each unit used, like 5 per API call.",
	},
	{
		model: "PACKAGE",
		label: "Package",
		description: "Charge per group of units, like 500 for every 10.",
	},
	{
		model: "TIERED",
		label: "Graduated",
		description: "Each tier prices only the units that fall inside it.",
	},
	{
		model: "VOLUME",
		label: "Volume",
		description: "The tier the total lands in prices every unit.",
	},
] as const satisfies readonly {
	model: PricingModel;
	label: string;
	description: string;
}[];

export const TAX_BEHAVIORS = [
	{
		taxBehavior: TaxBehavior.EXCLUSIVE,
		label: "Added on top",
		description: "Customers pay this price plus the product's VAT rate.",
	},
	{
		taxBehavior: TaxBehavior.INCLUSIVE,
		label: "Included in price",
		description:
			"Customers pay this price; the product's VAT rate is taken out of it.",
	},
] as const satisfies readonly {
	taxBehavior: TaxBehavior;
	label: string;
	description: string;
}[];

export const USAGE_AGGREGATIONS = [
	{ aggregation: "SUM", label: "Sum" },
	{ aggregation: "COUNT", label: "Count" },
	{ aggregation: "UNIQUE_COUNT", label: "Unique values" },
	{ aggregation: "MAX", label: "Maximum" },
	{ aggregation: "MIN", label: "Minimum" },
	{ aggregation: "AVG", label: "Average" },
	{ aggregation: "LAST_DURING_PERIOD", label: "Last value in the period" },
	{ aggregation: "LAST_EVER", label: "Last value ever" },
] as const;
export type UsageAggregation =
	(typeof USAGE_AGGREGATIONS)[number]["aggregation"];
export const RECORD_AGGREGATIONS = USAGE_AGGREGATIONS.filter(
	(option) => option.aggregation !== "UNIQUE_COUNT",
);

export const QUANTITY_ROUNDINGS = [
	{ rounding: "UP", label: "Round up" },
	{ rounding: "DOWN", label: "Round down" },
	{ rounding: "NEAREST", label: "Round to nearest" },
] as const;
export type QuantityRounding = (typeof QUANTITY_ROUNDINGS)[number]["rounding"];

export type PriceTierRow = {
	upTo: string;
	unitAmount: string;
	flatAmount: string;
};

export type PriceFormValues = {
	currency: string;
	billing: PriceType;
	model: PricingModel;
	amount: string;
	taxBehavior: TaxBehavior;
	interval: BillingInterval;
	intervalCount: string;
	trialDays: string;
	aggregation: UsageAggregation;
	packageSize: string;
	rounding: QuantityRounding;
	meterId: string | null;
	meterAggregation: string | null;
	tiers: PriceTierRow[];
	active: boolean;
	makeDefault: boolean;
	metadata: MetadataRow[];
};

export type PriceField =
	| "currency"
	| "amount"
	| "tiers"
	| "aggregation"
	| "packageSize"
	| "rounding"
	| "interval"
	| "intervalCount"
	| "trialDays"
	| "meterId";

const emptyTier = (): PriceTierRow => ({
	upTo: "",
	unitAmount: "",
	flatAmount: "",
});

export const emptyPriceForm = (currency = ""): PriceFormValues => ({
	currency,
	billing: "ONE_TIME",
	model: "FLAT",
	amount: "",
	taxBehavior: TaxBehavior.EXCLUSIVE,
	interval: "MONTH",
	intervalCount: "1",
	trialDays: "",
	aggregation: "SUM",
	packageSize: "",
	rounding: "UP",
	meterId: null,
	meterAggregation: null,
	tiers: [emptyTier()],
	active: true,
	makeDefault: false,
	metadata: [],
});

const TIER_MODELS: Readonly<Record<PricingModel, boolean>> = {
	FLAT: false,
	PER_UNIT: false,
	PACKAGE: false,
	TIERED: true,
	VOLUME: true,
};

export const visibleFields = (
	values: Pick<PriceFormValues, "billing" | "model">,
): ReadonlySet<PriceField> => {
	const fields = new Set<PriceField>();
	if (TIER_MODELS[values.model]) {
		fields.add("tiers");
	} else {
		fields.add("amount");
	}
	if (values.model !== "FLAT" && values.model !== "PACKAGE") {
		fields.add("aggregation");
	}
	if (values.model === "PACKAGE") {
		fields.add("packageSize");
		fields.add("rounding");
	}
	if (values.billing !== "ONE_TIME") {
		fields.add("interval");
		fields.add("intervalCount");
	}
	if (values.billing === "RECURRING") fields.add("trialDays");
	if (values.billing === "METERED") fields.add("meterId");
	return fields;
};

const MAJOR_UNITS = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/u;
const GROUPED_COUNT = /^\d{1,3}(?:,\d{3})+$/u;

export const toMinorUnits = (major: string): number | null => {
	const match = MAJOR_UNITS.exec(major.trim());
	if (match === null) return null;
	const whole = Number(match[1]!.replaceAll(",", ""));
	const cents = Number((match[2] ?? "").padEnd(2, "0"));
	const minor = whole * 100 + cents;
	return Number.isSafeInteger(minor) ? minor : null;
};

export const majorText = (minor: number): string => {
	const cents = minor % 100;
	const whole = (minor - cents) / 100;
	return cents === 0
		? String(whole)
		: `${whole}.${String(cents).padStart(2, "0")}`;
};

const countFrom = (text: string): number | undefined => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	if (GROUPED_COUNT.test(trimmed)) return Number(trimmed.replaceAll(",", ""));
	return /^\d+$/u.test(trimmed) ? Number(trimmed) : Number.NaN;
};

const COUNT_FORMAT = new Intl.NumberFormat("en-US");

export const INTEGER_MAX = 2_147_483_647;
export const MAX_TRIAL_DAYS = 730;
export const COUNT_TOO_LARGE = `Enter a number up to ${COUNT_FORMAT.format(INTEGER_MAX)}`;
export const AMOUNT_TOO_LARGE = `Enter an amount up to ${new Intl.NumberFormat(
	"en-US",
	{ minimumFractionDigits: 2 },
).format(INTEGER_MAX / 100)}`;

const tierRowsFrom = (tiers: PriceDetail["tiers"]): PriceTierRow[] => {
	if (tiers.length === 0) return [emptyTier()];
	const rows = [...tiers]
		.sort(
			(a, b) =>
				(a.upTo ?? Number.POSITIVE_INFINITY) -
				(b.upTo ?? Number.POSITIVE_INFINITY),
		)
		.map((tier) => ({
			upTo: tier.upTo === null ? "" : String(tier.upTo),
			unitAmount: majorText(tier.unitAmount),
			flatAmount: tier.flatAmount === 0 ? "" : majorText(tier.flatAmount),
		}));
	return withOpenEnd(rows);
};

const isAggregation = (value: string | null): value is UsageAggregation =>
	USAGE_AGGREGATIONS.some((option) => option.aggregation === value);

const isRounding = (value: string | null): value is QuantityRounding =>
	QUANTITY_ROUNDINGS.some((option) => option.rounding === value);

export const duplicatePriceForm = (detail: PriceDetail): PriceFormValues => {
	const { price } = detail;
	const empty = emptyPriceForm(price.currency);
	return {
		currency: price.currency,
		billing: price.type,
		model:
			price.transformQuantity.divideBy !== null &&
			(price.model === "PER_UNIT" || price.model === "FLAT")
				? "PACKAGE"
				: price.model,
		amount: price.unitAmount === null ? "" : majorText(price.unitAmount),
		taxBehavior: price.taxBehavior,
		interval: price.billingInterval ?? empty.interval,
		intervalCount:
			price.billingIntervalCount === null
				? empty.intervalCount
				: String(price.billingIntervalCount),
		trialDays:
			price.trialPeriodDays === null ? "" : String(price.trialPeriodDays),
		aggregation: isAggregation(price.usageAggregation)
			? price.usageAggregation
			: empty.aggregation,
		packageSize:
			price.transformQuantity.divideBy === null
				? ""
				: String(price.transformQuantity.divideBy),
		rounding: isRounding(price.transformQuantity.round)
			? price.transformQuantity.round
			: empty.rounding,
		meterId: price.meterId,
		meterAggregation: detail.meter?.aggregation ?? null,
		tiers: tierRowsFrom(detail.tiers),
		active: true,
		makeDefault: price.isDefault,
		metadata: metadataRows(price.metadata),
	};
};

const withOpenEnd = (tiers: PriceTierRow[]): PriceTierRow[] =>
	tiers.map((tier, index) =>
		index === tiers.length - 1 && tier.upTo !== ""
			? { ...tier, upTo: "" }
			: tier,
	);

export const addTier = (tiers: readonly PriceTierRow[]): PriceTierRow[] => [
	...tiers.slice(0, -1),
	emptyTier(),
	...tiers.slice(-1),
];

export const removeTier = (
	tiers: readonly PriceTierRow[],
	index: number,
): PriceTierRow[] =>
	tiers.length <= 1
		? [...tiers]
		: withOpenEnd(tiers.filter((_, at) => at !== index));

export const editTier = (
	tiers: readonly PriceTierRow[],
	index: number,
	patch: Partial<PriceTierRow>,
): PriceTierRow[] =>
	withOpenEnd(
		tiers.map((tier, at) => (at === index ? { ...tier, ...patch } : tier)),
	);

export const boundFrom = (text: string): number | undefined => {
	const count = countFrom(text);
	return count !== undefined && Number.isInteger(count) && count > 0
		? count
		: undefined;
};

export const tierRangeLabel = (
	tiers: readonly PriceTierRow[],
	index: number,
): string => {
	const previous = index === 0 ? 0 : boundFrom(tiers[index - 1]?.upTo ?? "");
	const from = previous === undefined ? "…" : COUNT_FORMAT.format(previous + 1);
	if (index === tiers.length - 1) return `${from} and above`;
	const upTo = boundFrom(tiers[index]?.upTo ?? "");
	return `${from}–${upTo === undefined ? "…" : COUNT_FORMAT.format(upTo)}`;
};

export type PriceTierErrors = {
	upTo?: string;
	unitAmount?: string;
	flatAmount?: string;
};

export type PriceFormErrors = { [Field in PriceField]?: string } & {
	tierRows?: Record<number, PriceTierErrors>;
	metadata?: string;
	metadataRows?: Record<string, string>;
	form?: string;
};

const movedTierRows = (
	errors: PriceFormErrors,
	moved: (at: number) => number | null,
): PriceFormErrors => {
	if (errors.tierRows === undefined) return errors;
	const tierRows: Record<number, PriceTierErrors> = {};
	for (const [at, row] of Object.entries(errors.tierRows)) {
		const next = moved(Number(at));
		if (next !== null) tierRows[next] = row;
	}
	return { ...errors, tierRows };
};

export const tierErrorsAfterAdd = (
	errors: PriceFormErrors,
	count: number,
): PriceFormErrors =>
	movedTierRows(errors, (at) => (at === count - 1 ? count : at));

export const tierErrorsAfterRemove = (
	errors: PriceFormErrors,
	count: number,
	index: number,
): PriceFormErrors =>
	count <= 1
		? errors
		: movedTierRows(errors, (at) =>
				at === index ? null : at > index ? at - 1 : at,
			);

export type PriceCreateVerdict =
	| { state: "invalid"; errors: PriceFormErrors }
	| { state: "ready"; input: PriceCreateInput };

export type PriceDraft = Omit<PriceCreateInput, "product_id">;

export type PriceDraftVerdict =
	| { state: "invalid"; errors: PriceFormErrors }
	| { state: "ready"; price: PriceDraft };

const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const INTERVAL_COUNT = "Enter a whole number of 1 or more";
const TRIAL_DAYS = "Enter a whole number of days, or leave it empty";
const PACKAGE_SIZE_REQUIRED = "Enter how many units make one package";
const PACKAGE_SIZE = "Enter a whole number of units, 1 or more";
const BOUND_REQUIRED = "Enter the last unit this tier covers";
const BOUND_FORMAT = "Enter a whole number of units";
const MAX_TIERS = "Use 50 tiers or fewer";
const METER_UNLISTED = "Choose a meter from the list";
const UNIQUE_NEEDS_METER =
	"Choose another aggregation; unique values need a metered price";

type Money =
	| { state: "empty" }
	| { state: "negative" }
	| { state: "invalid" }
	| { state: "too_large" }
	| { state: "ok"; minor: number };

const moneyFrom = (text: string): Money => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	const minor = toMinorUnits(trimmed);
	if (minor !== null) {
		return minor > INTEGER_MAX
			? { state: "too_large" }
			: { state: "ok", minor };
	}
	return trimmed.startsWith("-") && toMinorUnits(trimmed.slice(1)) !== null
		? { state: "negative" }
		: { state: "invalid" };
};

const MONEY_ERRORS: Record<Exclude<Money["state"], "ok">, string> = {
	empty: AMOUNT_REQUIRED,
	negative: "Enter an amount of 0 or more",
	invalid: AMOUNT_FORMAT,
	too_large: AMOUNT_TOO_LARGE,
};

const tierError = (
	errors: PriceFormErrors,
	index: number,
	field: keyof PriceTierErrors,
	message: string,
): void => {
	errors.tierRows ??= {};
	const row = (errors.tierRows[index] ??= {});
	row[field] ??= message;
};

const draftTiers = (
	tiers: readonly PriceTierRow[],
	errors: PriceFormErrors,
): NonNullable<PriceCreateInputDraft["tiers"]> => {
	let floor = 0;
	return tiers.map((tier, index) => {
		let upTo: number | null = null;
		if (index < tiers.length - 1) {
			const count = countFrom(tier.upTo);
			upTo = count ?? Number.NaN;
			if (count === undefined) {
				tierError(errors, index, "upTo", BOUND_REQUIRED);
			} else if (!Number.isInteger(count)) {
				tierError(errors, index, "upTo", BOUND_FORMAT);
			} else if (count > INTEGER_MAX) {
				tierError(errors, index, "upTo", COUNT_TOO_LARGE);
			} else if (count <= floor) {
				tierError(
					errors,
					index,
					"upTo",
					`Must be more than ${COUNT_FORMAT.format(floor)}`,
				);
			} else {
				floor = count;
			}
		}

		const unit = moneyFrom(tier.unitAmount);
		if (unit.state !== "ok") {
			tierError(errors, index, "unitAmount", MONEY_ERRORS[unit.state]);
		}
		const row: NonNullable<PriceCreateInputDraft["tiers"]>[number] = {
			up_to: upTo,
			unit_amount: unit.state === "ok" ? unit.minor : Number.NaN,
		};

		const flat = moneyFrom(tier.flatAmount);
		if (flat.state === "ok") {
			row.flat_amount = flat.minor;
		} else if (flat.state !== "empty") {
			tierError(errors, index, "flatAmount", MONEY_ERRORS[flat.state]);
		}
		return row;
	});
};

const tierIndexSchema = z.number().int().nonnegative();

const issueErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
	values: PriceFormValues,
	errors: PriceFormErrors,
): PriceFormErrors => {
	let unplaced: string | undefined;
	for (const issue of issues) {
		const [field, part, leaf] = issue.path;
		switch (field) {
			case "currency":
				errors.currency ??= "Choose a currency";
				break;
			case "unit_amount":
				errors.amount ??= AMOUNT_FORMAT;
				break;
			case "billing_interval":
				errors.interval ??= issue.message;
				break;
			case "billing_interval_count":
				errors.intervalCount ??= INTERVAL_COUNT;
				break;
			case "trial_period_days":
				errors.trialDays ??= TRIAL_DAYS;
				break;
			case "usage_aggregation":
				if (values.billing === "METERED") errors.meterId ??= issue.message;
				else errors.aggregation ??= issue.message;
				break;
			case "transform_quantity":
				if (part === "round") errors.rounding ??= issue.message;
				else errors.packageSize ??= PACKAGE_SIZE;
				break;
			case "meter_id":
				errors.meterId ??= "Choose a meter";
				break;
			case "tiers": {
				const tierField =
					leaf === "up_to"
						? "upTo"
						: leaf === "unit_amount"
							? "unitAmount"
							: leaf === "flat_amount"
								? "flatAmount"
								: null;
				const parsedIndex = tierIndexSchema.safeParse(part);
				if (tierField === null || !parsedIndex.success) {
					errors.tiers ??= values.tiers.length > 50 ? MAX_TIERS : issue.message;
					break;
				}
				const message = tierField === "upTo" ? BOUND_FORMAT : AMOUNT_FORMAT;
				tierError(errors, parsedIndex.data, tierField, message);
				break;
			}
			case "metadata":
				errors.metadata ??= issue.message;
				break;
			default:
				unplaced ??= issue.message;
				break;
		}
	}
	if (unplaced !== undefined && Object.keys(errors).length === 0) {
		errors.form = unplaced;
	}
	return errors;
};

export const priceAggregation = (
	values: Pick<PriceFormValues, "billing" | "aggregation" | "meterAggregation">,
): UsageAggregation | null => {
	if (values.billing !== "METERED") return values.aggregation;
	return isAggregation(values.meterAggregation)
		? values.meterAggregation
		: null;
};

type PriceCreateDraftBody = Omit<PriceCreateInputDraft, "currency"> & {
	currency?: PriceCreateInputDraft["currency"];
};

export const validatePriceCreate = (
	values: PriceFormValues,
	productId: string,
): PriceCreateVerdict => {
	const visible = visibleFields(values);
	const errors: PriceFormErrors = {};
	const parsedCurrency = publishedCurrencySchema.safeParse(
		values.currency.trim().toUpperCase(),
	);
	if (!parsedCurrency.success) {
		errors.currency = "Choose a currency";
	}
	const body: PriceCreateDraftBody = {
		product_id: productId,
		type: values.billing,
		pricing_model: values.model,
		active: values.active,
		tax_behavior: values.taxBehavior,
		makeDefault: values.makeDefault,
	};
	if (parsedCurrency.success) body.currency = parsedCurrency.data;

	if (visible.has("amount")) {
		const amount = moneyFrom(values.amount);
		if (amount.state === "ok") body.unit_amount = amount.minor;
		else {
			errors.amount = MONEY_ERRORS[amount.state];
		}
	}
	if (visible.has("tiers")) body.tiers = draftTiers(values.tiers, errors);
	if (visible.has("aggregation")) {
		const aggregation = priceAggregation(values);
		if (aggregation === "UNIQUE_COUNT" && values.billing !== "METERED") {
			errors.aggregation = UNIQUE_NEEDS_METER;
		} else if (aggregation !== null) body.usage_aggregation = aggregation;
		else if (values.meterId !== null) errors.meterId = METER_UNLISTED;
	}
	if (visible.has("packageSize")) {
		const size = countFrom(values.packageSize);
		if (size === undefined) errors.packageSize = PACKAGE_SIZE_REQUIRED;
		else if (!Number.isInteger(size) || size < 1) {
			errors.packageSize = PACKAGE_SIZE;
		} else if (size > INTEGER_MAX) {
			errors.packageSize = COUNT_TOO_LARGE;
		} else {
			body.transform_quantity = { divide_by: size, round: values.rounding };
		}
	}
	if (visible.has("interval")) body.billing_interval = values.interval;
	if (visible.has("intervalCount")) {
		const count = countFrom(values.intervalCount);
		if (count === undefined) errors.intervalCount = INTERVAL_COUNT;
		else if (count > INTEGER_MAX) errors.intervalCount = COUNT_TOO_LARGE;
		else body.billing_interval_count = count;
	}
	if (visible.has("trialDays")) {
		const days = countFrom(values.trialDays);
		if (days !== undefined && days > MAX_TRIAL_DAYS) {
			errors.trialDays = `Enter a trial of ${MAX_TRIAL_DAYS} days or fewer`;
		} else if (days !== undefined) body.trial_period_days = days;
	}
	if (visible.has("meterId")) {
		if (values.meterId === null) errors.meterId = "Choose a meter";
		else body.meter_id = values.meterId;
	}

	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	if (Object.keys(metadata.rows).length > 0) {
		errors.metadataRows = metadata.rows;
	} else if (Object.keys(metadata.map).length > 0) {
		body.metadata = metadata.map;
	}

	const parsed = priceCreateInputSchema.safeParse(body);
	if (parsed.success && Object.keys(errors).length === 0) {
		return { state: "ready", input: parsed.data };
	}
	return {
		state: "invalid",
		errors: parsed.success
			? errors
			: issueErrors(parsed.error.issues, values, errors),
	};
};

const UNSAVED_PRODUCT = "prod_00000000-0000-4000-8000-000000000000";

export const validatePriceDraft = (
	values: PriceFormValues,
): PriceDraftVerdict => {
	const verdict = validatePriceCreate(values, UNSAVED_PRODUCT);
	if (verdict.state === "invalid") return verdict;
	const { product_id: _unsaved, ...price } = verdict.input;
	return { state: "ready", price };
};

export const priceCreateFailure = (error: Error): string | null => {
	if (!(error instanceof DomainLaneError)) return null;
	if (error.code !== "invalid_input" && error.code !== "write_failed") {
		return null;
	}
	return `${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}`;
};
