import {
	discountCreateInputSchema,
	discountUpdateInputSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	DiscountCreateInput,
	DiscountCreateInputDraft,
	DiscountDuration,
	DiscountFull,
	DiscountSummary,
	DiscountType,
	DiscountUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import {
	assembleMetadata,
	blankToUndefined,
	metadataPatch,
	metadataRows,
	metadataTrace,
	NO_SEEDED_KEYS,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { toMinorUnits } from "../prices/price-form";

/**
 * The whole of the create form. Amounts are major units and counts are text,
 * because both are typed; dates are what a `datetime-local` input holds, a
 * wall-clock time in the reader's zone. The targets are ids alone: the
 * pickers own the names they show.
 */
export type DiscountFormValues = {
	code: string;
	name: string;
	description: string;
	type: DiscountType;
	/** A whole percentage, or a fixed amount in major units. */
	value: string;
	minimumAmount: string;
	/** 0 or empty is no cap, as the SDK reads it. */
	maximumDiscountAmount: string;
	maxUses: string;
	maxUsesPerCustomer: string;
	duration: DiscountDuration;
	durationInMonths: string;
	startsAt: string;
	expiresAt: string;
	firstTimeCustomerOnly: boolean;
	appliesToAllProducts: boolean;
	productIds: string[];
	appliesToAllPrices: boolean;
	priceIds: string[];
	appliesToAllCustomers: boolean;
	customerIds: string[];
	metadata: MetadataRow[];
};

/**
 * A function rather than a constant, so no caller can share its arrays.
 *
 * Every "applies to all" starts on: a discount the reader has not scoped is
 * one they mean for everything, and a form that opened on three empty
 * pickers would refuse its first submit for targets nobody asked for. The
 * per-customer limit shows the SDK's own default rather than hiding it.
 */
export const emptyDiscountForm = (): DiscountFormValues => ({
	code: "",
	name: "",
	description: "",
	type: "PERCENTAGE",
	value: "",
	minimumAmount: "",
	maximumDiscountAmount: "",
	maxUses: "",
	maxUsesPerCustomer: "1",
	duration: "ONCE",
	durationInMonths: "",
	startsAt: "",
	expiresAt: "",
	firstTimeCustomerOnly: false,
	appliesToAllProducts: true,
	productIds: [],
	appliesToAllPrices: true,
	priceIds: [],
	appliesToAllCustomers: true,
	customerIds: [],
	metadata: [],
});

/**
 * The edit form holds only what `discountUpdateRequestSchema` accepts: code,
 * value, duration and targets are fixed once a code can be redeemed, so the
 * edit sheet shows them read-only and never measures them for a change.
 */
export type DiscountEditValues = {
	name: string;
	description: string;
	active: boolean;
	metadata: MetadataRow[];
};

export const discountEditForm = (
	discount: DiscountFull,
): DiscountEditValues => ({
	name: discount.name ?? "",
	description: discount.description ?? "",
	active: discount.active,
	metadata: metadataRows(discount.metadata),
});

export type DiscountFormErrors = {
	code?: string;
	name?: string;
	description?: string;
	value?: string;
	minimumAmount?: string;
	maximumDiscountAmount?: string;
	maxUses?: string;
	maxUsesPerCustomer?: string;
	durationInMonths?: string;
	startsAt?: string;
	expiresAt?: string;
	productIds?: string;
	priceIds?: string;
	customerIds?: string;
	/** The metadata bag as a whole, when the schema rejects the assembled map. */
	metadata?: string;
	/** Row id to message: a key the row is missing, or one it shares. */
	metadataRows?: Record<string, string>;
};

export type DiscountCreateVerdict =
	| { state: "invalid"; errors: DiscountFormErrors }
	| { state: "ready"; input: DiscountCreateInput };

export type DiscountUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: DiscountFormErrors }
	| { state: "ready"; input: DiscountUpdateInput };

const CODE_REQUIRED = "Enter a code";
const CODE_LENGTH = "Shorten the code to 50 characters or fewer";
const NAME_LENGTH = "Shorten the name to 255 characters or fewer";
const PERCENTAGE = "Enter a whole percentage from 1 to 100";
const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_POSITIVE = "Enter an amount above 0";
const AMOUNT_NON_NEGATIVE = "Enter an amount of 0 or more";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const MAX_USES = "Enter a whole number of 1 or more, or leave it empty";
const PER_CUSTOMER = "Enter a whole number of 1 or more";
const MONTHS_REQUIRED = "Enter how many months the discount repeats";
const MONTHS = "Enter a whole number of months, 1 or more";
const DATE_FORMAT = "Enter a date and time";
const WINDOW_ORDER = "Choose an expiry after the start";

/** The SDK's cap on a code; the schema's own message names the parser. */
const CODE_MAX = 50;

/**
 * Each "applies to all" beside the list it switches off, and the sentence a
 * scoped list with nothing in it earns.
 */
const TARGETS = [
	{
		all: "appliesToAllProducts",
		ids: "productIds",
		allKey: "applies_to_all_products",
		idsKey: "product_ids",
		empty: "Choose at least one product, or apply to all products",
	},
	{
		all: "appliesToAllPrices",
		ids: "priceIds",
		allKey: "applies_to_all_prices",
		idsKey: "price_ids",
		empty: "Choose at least one price, or apply to all prices",
	},
	{
		all: "appliesToAllCustomers",
		ids: "customerIds",
		allKey: "applies_to_all_customers",
		idsKey: "customer_ids",
		empty: "Choose at least one customer, or apply to all customers",
	},
] as const;

const WHOLE = /^\d+$/u;
const GROUPED_WHOLE = /^\d{1,3}(?:,\d{3})+$/u;

/** A count as the reader types it, commas allowed; `null` is not a count. */
const wholeFrom = (text: string): number | null => {
	if (!WHOLE.test(text) && !GROUPED_WHOLE.test(text)) return null;
	const number = Number(text.replaceAll(",", ""));
	return Number.isSafeInteger(number) ? number : null;
};

type Parsed<T> =
	| { state: "empty" }
	| { state: "invalid"; message: string }
	| { state: "ok"; value: T };

/**
 * Money in major units, told apart by what went wrong: a minus sign is no
 * formatting mistake, and "at most two decimals" is no instruction to
 * someone who typed `-5`.
 */
const moneyFrom = (text: string, negative: string): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	if (trimmed.startsWith("-")) return { state: "invalid", message: negative };
	const minor = toMinorUnits(trimmed);
	return minor === null
		? { state: "invalid", message: AMOUNT_FORMAT }
		: { state: "ok", value: minor };
};

const countFrom = (text: string, message: string): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	const count = wholeFrom(trimmed);
	return count === null || count < 1
		? { state: "invalid", message }
		: { state: "ok", value: count };
};

/** `2026-10-01T09:00`, optionally with seconds, as `datetime-local` gives it. */
const LOCAL_DATE_TIME =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/u;

/**
 * A `datetime-local` value as the unix seconds the SDK stores. A date-time
 * with no offset parses as local time, which is what the reader chose. The
 * shape is checked first because `Date.parse` accepts far more than the input
 * produces, and a round trip catches a day the calendar does not have.
 */
const unixFrom = (text: string): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	const ms = LOCAL_DATE_TIME.test(trimmed) ? Date.parse(trimmed) : Number.NaN;
	if (Number.isNaN(ms) || !sameCalendarDay(trimmed, ms)) {
		return { state: "invalid", message: DATE_FORMAT };
	}
	return { state: "ok", value: Math.floor(ms / 1000) };
};

const pad = (part: number): string => String(part).padStart(2, "0");

/** Engines roll `2026-02-30` over to March rather than refusing it. */
const sameCalendarDay = (text: string, ms: number): boolean => {
	const at = new Date(ms);
	return (
		text.slice(0, 10) ===
		`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
	);
};

/** The value box, read by the type it is a value of. */
const discountValueFrom = (values: DiscountFormValues): Parsed<number> => {
	const text = values.value.trim();
	if (values.type === "PERCENTAGE") {
		const percent = wholeFrom(text);
		return percent === null || percent < 1 || percent > 100
			? { state: "invalid", message: PERCENTAGE }
			: { state: "ok", value: percent };
	}
	const money = moneyFrom(text, AMOUNT_POSITIVE);
	if (money.state === "empty") {
		return { state: "invalid", message: AMOUNT_REQUIRED };
	}
	if (money.state === "ok" && money.value === 0) {
		return { state: "invalid", message: AMOUNT_POSITIVE };
	}
	return money;
};

/**
 * A body as the form assembles it: only the SDK's keys, but any value, since
 * the schema is what decides whether a value is one it takes. The SDK types
 * `type` and `duration` as its own enums, which the lane's literals are not.
 */
type CreateBody = { [Key in keyof DiscountCreateInputDraft]?: unknown };
type UpdateBody = { [Key in keyof DiscountUpdateInput]?: unknown };

/** Everything the form asks "is anything in here" of. */
type Bag =
	| DiscountFormErrors
	| CreateBody
	| UpdateBody
	| Readonly<Record<string, string>>
	| NonNullable<DiscountCreateInputDraft["metadata"]>;

const hasKeys = (bag: Bag): boolean => Object.keys(bag).length > 0;

/**
 * Validity is the SDK schema's where the schema can say which field is wrong;
 * its three refinements (percentage range, repeating months, window order)
 * report against the body as a whole, so the form checks those itself and
 * puts each message on the box that causes it.
 */
const issueErrors = (
	issues: readonly { path: PropertyKey[]; message: string }[],
	errors: DiscountFormErrors,
): DiscountFormErrors => {
	for (const issue of issues) {
		switch (issue.path[0]) {
			case "code":
				errors.code ??= CODE_LENGTH;
				break;
			case "name":
				errors.name ??= NAME_LENGTH;
				break;
			case "description":
				errors.description ??= issue.message;
				break;
			case "metadata":
				errors.metadata ??= issue.message;
				break;
			// Every other path is a number or id the form already vetted, and a
			// message shown against the wrong box is worse than none.
			default:
				break;
		}
	}
	return errors;
};

/**
 * The body is built key by key so an omitted field is absent, not present as
 * `undefined`. Months go only with a repeating duration and ids only with a
 * scoped list. The months box keeps what was typed while hidden, so switching
 * back restores it, but a hidden box is never sent; target picks are dropped
 * when "All …" is ticked, so they are never sent either.
 */
export const validateDiscountCreate = (
	values: DiscountFormValues,
): DiscountCreateVerdict => {
	const errors: DiscountFormErrors = {};
	const code = values.code.trim();
	if (code === "") errors.code = CODE_REQUIRED;
	else if (code.length > CODE_MAX) errors.code = CODE_LENGTH;

	const body: CreateBody = {
		code,
		type: values.type,
		duration: values.duration,
		first_time_customer_only: values.firstTimeCustomerOnly,
	};
	const name = blankToUndefined(values.name);
	if (name !== undefined) body.name = name;
	const description = blankToUndefined(values.description);
	if (description !== undefined) body.description = description;

	const value = discountValueFrom(values);
	if (value.state === "ok") body.value = value.value;
	else if (value.state === "invalid") errors.value = value.message;

	for (const [field, key] of [
		["minimumAmount", "minimum_amount"],
		["maximumDiscountAmount", "maximum_discount_amount"],
	] as const) {
		const money = moneyFrom(values[field], AMOUNT_NON_NEGATIVE);
		if (money.state === "invalid") errors[field] = money.message;
		body[key] = money.state === "ok" ? money.value : 0;
	}

	for (const [field, key, message] of [
		["maxUses", "max_uses", MAX_USES],
		["maxUsesPerCustomer", "max_uses_per_customer", PER_CUSTOMER],
	] as const) {
		const count = countFrom(values[field], message);
		if (count.state === "invalid") errors[field] = count.message;
		else if (count.state === "ok") body[key] = count.value;
	}

	if (values.duration === "REPEATING") {
		const months = countFrom(values.durationInMonths, MONTHS);
		if (months.state === "empty") errors.durationInMonths = MONTHS_REQUIRED;
		else if (months.state === "invalid") errors.durationInMonths = MONTHS;
		else body.duration_in_months = months.value;
	}

	const startsAt = unixFrom(values.startsAt);
	const expiresAt = unixFrom(values.expiresAt);
	if (startsAt.state === "invalid") errors.startsAt = startsAt.message;
	else if (startsAt.state === "ok") body.starts_at = startsAt.value;
	if (expiresAt.state === "invalid") errors.expiresAt = expiresAt.message;
	else if (expiresAt.state === "ok") body.expires_at = expiresAt.value;
	if (
		startsAt.state === "ok" &&
		expiresAt.state === "ok" &&
		startsAt.value >= expiresAt.value
	) {
		errors.expiresAt = WINDOW_ORDER;
	}

	for (const target of TARGETS) {
		const all = values[target.all];
		body[target.allKey] = all;
		if (all) continue;
		const ids = values[target.ids];
		if (ids.length === 0) errors[target.ids] = target.empty;
		else body[target.idsKey] = [...ids];
	}

	const metadata = assembleMetadata(values.metadata, NO_SEEDED_KEYS);
	if (hasKeys(metadata.rows)) {
		errors.metadataRows = metadata.rows;
	} else if (hasKeys(metadata.map)) {
		body.metadata = metadata.map;
	}

	if (hasKeys(errors)) return { state: "invalid", errors };
	const parsed = discountCreateInputSchema.safeParse(body);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: issueErrors(parsed.error.issues, errors) };
};

/**
 * What the reader changed, measured against `shown` — the values on screen
 * when the sheet opened — so a refetch under an open sheet cannot turn an
 * external change into a reversion. Metadata is sent whole or not at all,
 * because the column is assigned rather than merged.
 */
export const discountUpdatePatch = (
	shown: DiscountEditValues,
	values: DiscountEditValues,
): DiscountUpdateVerdict => {
	const errors: DiscountFormErrors = {};
	const patch: UpdateBody = {};

	// `name` is not nullable in the update schema, so a cleared box is sent
	// as "" — the one way the API offers to empty it. `description` is.
	const name = values.name.trim();
	if (name !== shown.name.trim()) patch.name = name;
	const description = values.description.trim();
	if (description !== shown.description.trim()) {
		patch.description = description === "" ? null : description;
	}
	if (values.active !== shown.active) patch.active = values.active;

	const metadata = metadataPatch(shown.metadata, values.metadata);
	if (metadata.state === "invalid") errors.metadataRows = metadata.rows;
	else if (metadata.state === "changed") patch.metadata = metadata.map;

	if (hasKeys(errors)) return { state: "invalid", errors };
	if (!hasKeys(patch)) return { state: "unchanged" };
	const parsed = discountUpdateInputSchema.safeParse(patch);
	return parsed.success
		? { state: "ready", input: parsed.data }
		: { state: "invalid", errors: issueErrors(parsed.error.issues, errors) };
};

/**
 * Everything a create could send, as comparable text: trimmed, untouched
 * metadata rows ignored, and hidden boxes (months off a repeat, picks under
 * "applies to all") left out, since they are never sent either.
 */
const createTrace = (values: DiscountFormValues): string =>
	JSON.stringify([
		values.code.trim(),
		values.name.trim(),
		values.description.trim(),
		values.type,
		values.value.trim(),
		values.minimumAmount.trim(),
		values.maximumDiscountAmount.trim(),
		values.maxUses.trim(),
		values.maxUsesPerCustomer.trim(),
		values.duration,
		values.duration === "REPEATING" ? values.durationInMonths.trim() : null,
		values.startsAt.trim(),
		values.expiresAt.trim(),
		values.firstTimeCustomerOnly,
		TARGETS.map((target) => (values[target.all] ? true : values[target.ids])),
		metadataTrace(values.metadata),
	]);

const EMPTY_TRACE = createTrace(emptyDiscountForm());

/** Whether closing the sheet would throw work away. */
export const createFormDirty = (values: DiscountFormValues): boolean =>
	createTrace(values) !== EMPTY_TRACE;

const editTrace = (values: DiscountEditValues): string =>
	JSON.stringify([
		values.name.trim(),
		values.description.trim(),
		values.active,
		metadataTrace(values.metadata),
	]);

export const editFormDirty = (
	shown: DiscountEditValues,
	values: DiscountEditValues,
): boolean => editTrace(values) !== editTrace(shown);

/**
 * The SDK's discount carries no currency: its amounts are KES minor units,
 * KES being the one currency it accepts.
 */
export const DISCOUNT_CURRENCY = "KES";

/** "20%", or a fixed amount formatted in its currency. */
export const discountValueLabel = (
	discount: Pick<DiscountSummary, "type" | "value">,
): string =>
	discount.type === "PERCENTAGE"
		? `${discount.value}%`
		: formatMoney(discount.value, DISCOUNT_CURRENCY);

/** "Once", "Forever", "3 months". */
export const durationLabel = (
	discount: Pick<DiscountSummary, "duration" | "durationInMonths">,
): string => {
	if (discount.duration === "ONCE") return "Once";
	if (discount.duration === "FOREVER") return "Forever";
	const months = discount.durationInMonths;
	// The SDK refuses a repeat without months; a row stored some other way
	// still says what it is rather than inventing a count.
	if (months === null) return "Repeating";
	return months === 1 ? "1 month" : `${months} months`;
};

/**
 * What the delete dialog makes the reader type: the code is what customers
 * enter and what the reader recognises, and every discount has one.
 */
export const deleteConfirmationTarget = (discount: DiscountSummary): string =>
	discount.code;
