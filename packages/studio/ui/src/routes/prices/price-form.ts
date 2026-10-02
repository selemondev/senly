import { priceCreateInputSchema } from "../../../../src/lanes/domain/contract";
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

/** Stripe's dashboard order and names: "Graduated" is what most readers call `TIERED`. */
export const PRICING_MODELS = [
	{
		model: "FLAT",
		label: "Standard",
		description: "Charge the same amount for each unit or purchase.",
	},
	{
		model: "PER_UNIT",
		label: "Per unit",
		description: "Charge for each unit used, like KES 5 per API call.",
	},
	{
		model: "PACKAGE",
		label: "Package",
		description: "Charge per group of units, like KES 500 for every 10.",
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

/** Restates `UsageAggregation` from `@senly/shared`, which studio does not depend on. */
export const USAGE_AGGREGATIONS = [
	{ aggregation: "SUM", label: "Sum" },
	{ aggregation: "COUNT", label: "Count" },
	{ aggregation: "MAX", label: "Maximum" },
	{ aggregation: "LAST_DURING_PERIOD", label: "Last value in the period" },
	{ aggregation: "LAST_EVER", label: "Last value ever" },
] as const;
export type UsageAggregation =
	(typeof USAGE_AGGREGATIONS)[number]["aggregation"];

/** `TransformQuantityRound` in `@senly/shared`, restated for the same reason. */
export const QUANTITY_ROUNDINGS = [
	{ rounding: "UP", label: "Round up" },
	{ rounding: "DOWN", label: "Round down" },
	{ rounding: "NEAREST", label: "Round to nearest" },
] as const;
export type QuantityRounding = (typeof QUANTITY_ROUNDINGS)[number]["rounding"];

/** Every box is typed text; amounts are major units, converted once on send. */
export type PriceTierRow = {
	upTo: string;
	unitAmount: string;
	flatAmount: string;
};

/** Holds every model's boxes so switching back keeps input; {@link visibleFields} decides what is sent. */
export type PriceFormValues = {
	billing: PriceType;
	model: PricingModel;
	amount: string;
	interval: BillingInterval;
	intervalCount: string;
	trialDays: string;
	aggregation: UsageAggregation;
	packageSize: string;
	rounding: QuantityRounding;
	meterId: string | null;
	/** A metered price is sent with the meter's aggregation, never with `aggregation`. */
	meterAggregation: string | null;
	tiers: PriceTierRow[];
	active: boolean;
	makeDefault: boolean;
	metadata: MetadataRow[];
};

/** Billing, model, active, "make default" and metadata are always shown, so they are not listed. */
export type PriceField =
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

/** A function so no caller shares its arrays; selects start on the SDK's defaults, else the common case. */
export const emptyPriceForm = (): PriceFormValues => ({
	billing: "ONE_TIME",
	model: "FLAT",
	amount: "",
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

/**
 * Mirrors the SDK refinements that the `prices` check constraints repeat.
 * A metered price needs an interval as a recurring one does; trials are offered with Recurring only.
 */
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

/** Digits, optionally grouped in threes by commas, as a reader types money. */
const MAJOR_UNITS = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/u;
const GROUPED_COUNT = /^\d{1,3}(?:,\d{3})+$/u;

/** Integer arithmetic on the digits, since `Math.round(x * 100)` turns `1.005` into `100` and hides a third decimal. */
export const toMinorUnits = (major: string): number | null => {
	const match = MAJOR_UNITS.exec(major.trim());
	if (match === null) return null;
	const whole = Number(match[1]!.replaceAll(",", ""));
	const cents = Number((match[2] ?? "").padEnd(2, "0"));
	const minor = whole * 100 + cents;
	return Number.isSafeInteger(minor) ? minor : null;
};

/** The inverse of {@link toMinorUnits}, without a grouping to retype. */
export const majorText = (minor: number): string => {
	const cents = minor % 100;
	const whole = (minor - cents) / 100;
	return cents === 0
		? String(whole)
		: `${whole}.${String(cents).padStart(2, "0")}`;
};

/** `Number("")` is 0, so an empty box is no number; other text becomes NaN for the schema to reject. */
const countFrom = (text: string): number | undefined => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	return Number(
		GROUPED_COUNT.test(trimmed) ? trimmed.replaceAll(",", "") : trimmed,
	);
};

const COUNT_FORMAT = new Intl.NumberFormat("en-US");

/** Every stored number is a Postgres `integer` the SDK never checks, so a larger one fails the insert as a 500. */
export const INTEGER_MAX = 2_147_483_647;
const COUNT_TOO_LARGE = `Enter a number up to ${COUNT_FORMAT.format(INTEGER_MAX)}`;
export const AMOUNT_TOO_LARGE = `Enter an amount up to ${new Intl.NumberFormat(
	"en-US",
	{ minimumFractionDigits: 2 },
).format(INTEGER_MAX / 100)}`;

/** Sorted so the unbounded tier is last, the one place the editor puts it. */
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
			// An empty flat fee box already means none, and reads cleaner than 0.
			flatAmount: tier.flatAmount === 0 ? "" : majorText(tier.flatAmount),
		}));
	return withOpenEnd(rows);
};

const isAggregation = (value: string | null): value is UsageAggregation =>
	USAGE_AGGREGATIONS.some((option) => option.aggregation === value);

const isRounding = (value: string | null): value is QuantityRounding =>
	QUANTITY_ROUNDINGS.some((option) => option.rounding === value);

/** Duplicate is how a price changes, so the copy starts active and inherits the default; unused settings take the empty form's. */
export const duplicatePriceForm = (detail: PriceDetail): PriceFormValues => {
	const { price } = detail;
	const empty = emptyPriceForm();
	return {
		billing: price.type,
		model: price.model,
		amount: price.unitAmount === null ? "" : majorText(price.unitAmount),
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

/** The final row runs to infinity, so it has no bound to hold. */
const withOpenEnd = (tiers: PriceTierRow[]): PriceTierRow[] =>
	tiers.map((tier, index) =>
		index === tiers.length - 1 && tier.upTo !== ""
			? { ...tier, upTo: "" }
			: tier,
	);

/** New rows go above the final "and above" tier so its price never has to be retyped. */
export const addTier = (tiers: readonly PriceTierRow[]): PriceTierRow[] => [
	...tiers.slice(0, -1),
	emptyTier(),
	...tiers.slice(-1),
];

/** A table always has a row to price the units above the last bound. */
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

/** The single reading of a typed bound, so the tier editor and validation never disagree. */
export const boundFrom = (text: string): number | undefined => {
	const count = countFrom(text);
	return count !== undefined && Number.isInteger(count) && count > 0
		? count
		: undefined;
};

/** A bound still being typed shows as "…" rather than a range that is not true. */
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
	/** Row index to that row's messages. */
	tierRows?: Record<number, PriceTierErrors>;
	/** The metadata bag as a whole, when the schema rejects the assembled map. */
	metadata?: string;
	/** Row id to message: a key the row is missing, or one it shares. */
	metadataRows?: Record<string, string>;
	/** A rejection no box owns, kept so an invalid verdict always carries a message. */
	form?: string;
};

export type PriceCreateVerdict =
	| { state: "invalid"; errors: PriceFormErrors }
	| { state: "ready"; input: PriceCreateInput };

/** A price before the product it belongs to exists: the create, less its product. */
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

type Money =
	| { state: "empty" }
	| { state: "negative" }
	| { state: "invalid" }
	| { state: "too_large" }
	| { state: "ok"; minor: number };

/** A minus sign gets its own message, since "at most two decimals" means nothing to someone who typed `-5`. */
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

/** Checks tier order on the breaking row only, so one mistyped bound is not blamed on every row below. */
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

/** The form pre-checks the SDK's path-less refinements; other box-less issues show only if nothing else explains the rejection. */
const issueErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
	values: PriceFormValues,
	errors: PriceFormErrors,
): PriceFormErrors => {
	let unplaced: string | undefined;
	for (const issue of issues) {
		const [field, part, leaf] = issue.path;
		switch (field) {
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
				errors.aggregation ??= issue.message;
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
				if (tierField === null) {
					errors.tiers ??= values.tiers.length > 50 ? MAX_TIERS : issue.message;
					break;
				}
				const message = tierField === "upTo" ? BOUND_FORMAT : AMOUNT_FORMAT;
				// SAFETY: a tier path is `tiers.<index>.<leaf>`, so `part` is the row index.
				tierError(errors, part as number, tierField, message);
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

/** The SDK rejects a metered price whose aggregation differs from its meter's, so it takes the meter's. */
export const priceAggregation = (
	values: Pick<PriceFormValues, "billing" | "aggregation" | "meterAggregation">,
): UsageAggregation | null => {
	if (values.billing !== "METERED") return values.aggregation;
	return isAggregation(values.meterAggregation)
		? values.meterAggregation
		: null;
};

/** Sends only visible fields, since the SDK and check constraints reject, say, an aggregation on a Standard price. */
export const validatePriceCreate = (
	values: PriceFormValues,
	productId: string,
): PriceCreateVerdict => {
	const visible = visibleFields(values);
	const errors: PriceFormErrors = {};
	const body: PriceCreateInputDraft = {
		product_id: productId,
		type: values.billing,
		pricing_model: values.model,
		active: values.active,
		makeDefault: values.makeDefault,
	};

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
		if (aggregation !== null) body.usage_aggregation = aggregation;
		// A duplicate's meter may be gone from the list, leaving no aggregation to send.
		else if (values.meterId !== null) errors.meterId = METER_UNLISTED;
	}
	if (visible.has("packageSize")) {
		const size = countFrom(values.packageSize);
		if (size === undefined) errors.packageSize = PACKAGE_SIZE_REQUIRED;
		// `transform_quantity_divide_by` is an integer column: the SDK's
		// positive-number check lets 1.5 through to a failed insert.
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
		if (days !== undefined && days > INTEGER_MAX) {
			errors.trialDays = COUNT_TOO_LARGE;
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

/** A placeholder id: zod refuses `.omit` on a refined object and skips refinements while a key is missing. */
const UNSAVED_PRODUCT = "prod_0";

export const validatePriceDraft = (
	values: PriceFormValues,
): PriceDraftVerdict => {
	const verdict = validatePriceCreate(values, UNSAVED_PRODUCT);
	if (verdict.state === "invalid") return verdict;
	const { product_id: _unsaved, ...price } = verdict.input;
	return { state: "ready", price };
};

/** Shows the lane's sentence, since a refused tier table leaves the price archived and the toast says nothing was saved. */
export const priceCreateFailure = (error: Error): string | null => {
	if (!(error instanceof DomainLaneError)) return null;
	if (error.code !== "invalid_input" && error.code !== "write_failed") {
		return null;
	}
	// The lane's own sentences start in lower case, for embedding.
	return `${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}`;
};
