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

/**
 * The model picker, in the order Stripe's dashboard offers them. Labels are
 * Stripe's names, not the SDK's: "Graduated" is what a reader who has priced
 * anything before calls `TIERED`.
 */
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

/**
 * `UsageAggregation` in `@senly/shared`, restated because studio does not
 * depend on it; the SDK schema types the field as a bare string.
 */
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

/**
 * One row of the tier editor. Every box is text because every box is typed
 * into; the amounts are major units, converted once when the form is sent.
 */
export type PriceTierRow = {
	upTo: string;
	unitAmount: string;
	flatAmount: string;
};

/**
 * The whole of the price form. It holds every model's boxes at once, so a
 * reader who switches model and back finds what they typed; what is sent is
 * decided by {@link visibleFields}, never by what the boxes happen to hold.
 */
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
	/**
	 * The chosen meter's own aggregation, as the meter list names it. A
	 * usage-based price is sent with this, never with `aggregation`.
	 */
	meterAggregation: string | null;
	tiers: PriceTierRow[];
	active: boolean;
	makeDefault: boolean;
	metadata: MetadataRow[];
};

/**
 * The boxes that come and go with the billing and the model. Billing, model,
 * active, "make default" and metadata are always shown, so they are not here.
 */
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

/**
 * A function rather than a constant, so no caller can share its arrays. The
 * selects start on the SDK's own defaults where it has one (`UP`), and on the
 * common case where it has none (monthly, summed).
 */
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
 * Exactly the SDK's refinements, which the `prices` check constraints repeat:
 * usage aggregation for Per unit, Graduated and Volume and null otherwise; a
 * unit amount for every model but the tiered two; a quantity transform for
 * Package. A usage-based price bills on an interval too, because the SDK
 * requires one for `METERED` as for `RECURRING`; a trial is a subscription's,
 * so it is offered with Recurring only.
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

/**
 * KES, the one currency the SDK accepts, has two decimals. The conversion is
 * integer arithmetic on the digits rather than `Math.round(x * 100)`, which
 * turns `1.005` into `100` and hides that the reader typed a third decimal.
 */
export const toMinorUnits = (major: string): number | null => {
	const match = MAJOR_UNITS.exec(major.trim());
	if (match === null) return null;
	const whole = Number(match[1]!.replaceAll(",", ""));
	const cents = Number((match[2] ?? "").padEnd(2, "0"));
	const minor = whole * 100 + cents;
	return Number.isSafeInteger(minor) ? minor : null;
};

/** The inverse of {@link toMinorUnits}, without a grouping to retype. */
const majorText = (minor: number): string => {
	const cents = minor % 100;
	const whole = (minor - cents) / 100;
	return cents === 0
		? String(whole)
		: `${whole}.${String(cents).padStart(2, "0")}`;
};

/**
 * An empty box is no number at all, and `Number("")` would be 0. A box that
 * is not a number becomes `NaN`, which the schema rejects on that box's path.
 */
const countFrom = (text: string): number | undefined => {
	const trimmed = text.trim();
	if (trimmed === "") return undefined;
	return Number(
		GROUPED_COUNT.test(trimmed) ? trimmed.replaceAll(",", "") : trimmed,
	);
};

const COUNT_FORMAT = new Intl.NumberFormat("en-US");

/**
 * Every number a price stores is a Postgres `integer`: the amounts (in minor
 * units), the tier bounds, the package size, the interval count and the trial
 * days. The SDK checks none against the column, so a larger one reaches the
 * insert and fails there as a 500.
 */
const INTEGER_MAX = 2_147_483_647;
const COUNT_TOO_LARGE = `Enter a number up to ${COUNT_FORMAT.format(INTEGER_MAX)}`;
const AMOUNT_TOO_LARGE = `Enter an amount up to ${new Intl.NumberFormat(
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

/**
 * Duplicate is how a price "changes" (spec Ruling 2): the copy is the price
 * that will replace this one, so it starts active and takes over as the
 * default if this one was it. Settings the price does not use fall back to
 * the empty form's, so switching model from the copy still starts sensibly.
 */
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

/**
 * A new row goes above the final one: the "and above" tier is the table's
 * floor price, and the reader who priced it should not have to retype it
 * because they wanted another band in between.
 */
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

/**
 * A bound as a whole number of units, or nothing while it is unfinished. The
 * one reading of a typed bound, so what the tier editor shows never argues
 * with what validation decides.
 */
export const boundFrom = (text: string): number | undefined => {
	const count = countFrom(text);
	return count !== undefined && Number.isInteger(count) && count > 0
		? count
		: undefined;
};

/**
 * The units a row covers: "1–100", "101–1,000", "1,001 and above". A bound
 * still being typed shows as "…" rather than as a range that is not true.
 */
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
	/**
	 * A rejection no box owns, such as a malformed product id from the page.
	 * Kept so an invalid verdict always carries at least one message.
	 */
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

/**
 * A minus sign is told apart from a malformed amount, because "at most two
 * decimals" is no instruction to someone who typed `-5`.
 */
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

/**
 * The table as the SDK takes it, with the ordering the tiers route enforces
 * checked here, on the row that breaks it: a bound must pass the last good
 * bound above it, so one mistyped row is reported once rather than making
 * every row below it look wrong too.
 */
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

/**
 * Validity is the schema's; only the wording is the form's. The form checks
 * what the SDK's path-less refinements check before parsing, so those never
 * reach a reader as parser prose; anything else with no box is kept aside
 * and shown only if nothing else explains the rejection.
 */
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
				// SAFETY: a tier field's path is `tiers.<index>.<leaf>`, so with a
				// leaf named, `part` is the row index.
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

/**
 * The aggregation a price is sent with. A usage-based price bills what its
 * meter adds up, and the SDK refuses one whose aggregation differs from the
 * meter's, so it takes the meter's own: null until a meter is chosen. Every
 * other price takes the reader's pick.
 */
export const priceAggregation = (
	values: Pick<PriceFormValues, "billing" | "aggregation" | "meterAggregation">,
): UsageAggregation | null => {
	if (values.billing !== "METERED") return values.aggregation;
	return isAggregation(values.meterAggregation)
		? values.meterAggregation
		: null;
};

/**
 * The body is built key by key from the visible fields alone, so a box left
 * over from another model is never sent: the SDK and the `prices` check
 * constraints refuse, for instance, an aggregation on a Standard price.
 * Currency is left to the SDK's default, KES, the only one it accepts.
 */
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
		// A duplicate names its source's meter by id alone once that meter is
		// gone from the list, so there is no aggregation to send.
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

/**
 * A well-formed id for the product a draft does not have yet. The schema
 * cannot drop `product_id` (zod refuses `.omit` on a refined object), and it
 * skips every refinement while a key is missing, so a draft is parsed with
 * this in its place; it never leaves {@link validatePriceDraft}.
 */
const UNSAVED_PRODUCT = "prod_0";

/**
 * The product create's first price, checked before the product exists,
 * through the very path {@link validatePriceCreate} runs.
 */
export const validatePriceDraft = (
	values: PriceFormValues,
): PriceDraftVerdict => {
	const verdict = validatePriceCreate(values, UNSAVED_PRODUCT);
	if (verdict.state === "invalid") return verdict;
	const { product_id: _unsaved, ...price } = verdict.input;
	return { state: "ready", price };
};

/**
 * What the Add price or Duplicate sheet says when the lane refuses a price,
 * or null for a failure that is no verdict on this price (a stale pairing,
 * a read-only connector), which the shared toast explains. The lane's own
 * sentence is the one that knows what was left behind: a tier table the
 * instance refused leaves the price archived, which the generic write
 * copy's "nothing was saved" would deny.
 */
export const priceCreateFailure = (error: Error): string | null => {
	if (!(error instanceof DomainLaneError)) return null;
	if (error.code !== "invalid_input" && error.code !== "write_failed") {
		return null;
	}
	// The lane's own sentences start in lower case, for embedding.
	return `${error.message.charAt(0).toUpperCase()}${error.message.slice(1)}`;
};
