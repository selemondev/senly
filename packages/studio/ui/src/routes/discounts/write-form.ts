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
import { DomainLaneError } from "../../lib/domain-client";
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

/** Amounts and counts are typed text; dates are `YYYY-MM-DDTHH:mm` wall-clock values in the reader's zone. */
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

/** A function so no caller shares its arrays; "applies to all" starts on, so an unscoped discount needs no targets. */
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

/** Code, value, duration and targets are fixed once a code can be redeemed, so the edit form omits them. */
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
	metadata?: string;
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

/** The SDK's cap on a code, checked here because the schema's own message names the parser. */
const CODE_MAX = 50;

/** No 0/O or 1/I, so a code read aloud or off a receipt is typed right; 32 symbols keep `byte % 32` unbiased. */
export const DISCOUNT_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_SUFFIX_LENGTH = 4;
/** Leaves room for the hyphen and suffix well inside {@link CODE_MAX}. */
export const CODE_STEM_MAX = 10;

export const CODE_FALLBACK_WORDS = [
	"SAVE",
	"DEAL",
	"WELCOME",
	"PROMO",
	"BONUS",
	"EXTRA",
	"SPRING",
	"SUMMER",
	"AUTUMN",
	"WINTER",
	"HOLIDAY",
	"LAUNCH",
	"THANKS",
	"FRIEND",
] as const;

/** The name's first two words as capitals and digits, accents folded: "Black Friday 2026" gives "BLACKFRIDA". */
export const codeStemFromName = (name: string): string =>
	(
		name
			.normalize("NFKD")
			.replace(/\p{M}/gu, "")
			.toUpperCase()
			.match(/[A-Z0-9]+/gu) ?? []
	)
		.slice(0, 2)
		.join("")
		.slice(0, CODE_STEM_MAX);

/** A readable stem from the name, or a promo word when the name gives none, then a random suffix: "SUMMERSALE-7KQ4". */
export const generateDiscountCode = (name: string): string => {
	const bytes = crypto.getRandomValues(new Uint8Array(CODE_SUFFIX_LENGTH + 1));
	let suffix = "";
	for (const byte of bytes.subarray(0, CODE_SUFFIX_LENGTH))
		suffix += DISCOUNT_CODE_ALPHABET[byte % DISCOUNT_CODE_ALPHABET.length];
	const stem =
		codeStemFromName(name) ||
		CODE_FALLBACK_WORDS[
			(bytes[CODE_SUFFIX_LENGTH] ?? 0) % CODE_FALLBACK_WORDS.length
		];
	return `${stem}-${suffix}`;
};

const CODE_TAKEN =
	"Another discount uses this code. Generate or enter a new one.";

/** The duplicate-code refusal belongs under the code box; every other refusal stays in the panel. */
export const discountCodeRefusal = (error: Error | null): string | undefined =>
	error instanceof DomainLaneError &&
	error.code === "invalid_input" &&
	/already exists/iu.test(error.message)
		? CODE_TAKEN
		: undefined;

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

const wholeFrom = (text: string): number | null => {
	if (!WHOLE.test(text) && !GROUPED_WHOLE.test(text)) return null;
	const number = Number(text.replaceAll(",", ""));
	return Number.isSafeInteger(number) ? number : null;
};

type Parsed<T> =
	| { state: "empty" }
	| { state: "invalid"; message: string }
	| { state: "ok"; value: T };

/** A minus sign gets its own message, since "at most two decimals" means nothing to someone who typed `-5`. */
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

const LOCAL_DATE_TIME =
	/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/u;

const unixFrom = (text: string): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	const ms = localDateTimeMs(trimmed);
	return ms === null
		? { state: "invalid", message: DATE_FORMAT }
		: { state: "ok", value: Math.floor(ms / 1000) };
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

/** An offset-less date-time parses as local time; the shape check and round trip reject what `Date.parse` over-accepts. */
export const localDateTimeMs = (text: string): number | null => {
	const ms = LOCAL_DATE_TIME.test(text) ? Date.parse(text) : Number.NaN;
	return Number.isNaN(ms) || !sameCalendarDay(text, ms) ? null : ms;
};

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

/** Any value per SDK key: the schema decides validity, and the SDK's enum types differ from the lane's literals. */
type CreateBody = { [Key in keyof DiscountCreateInputDraft]?: unknown };
type UpdateBody = { [Key in keyof DiscountUpdateInput]?: unknown };

type Bag =
	| DiscountFormErrors
	| CreateBody
	| UpdateBody
	| Readonly<Record<string, string>>
	| NonNullable<DiscountCreateInputDraft["metadata"]>;

const hasKeys = (bag: Bag): boolean => Object.keys(bag).length > 0;

/** The schema's refinements report against the whole body, so the form checks those itself and maps the rest per field. */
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
			// Other paths are numbers or ids the form already vetted; a message on the wrong box is worse than none.
			default:
				break;
		}
	}
	return errors;
};

/** Builds the body key by key so omitted fields are absent; hidden months and target picks are never sent. */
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

/** Diffs against `shown`, so a refetch under the sheet never becomes a revert; metadata is sent whole or not at all. */
export const discountUpdatePatch = (
	shown: DiscountEditValues,
	values: DiscountEditValues,
): DiscountUpdateVerdict => {
	const errors: DiscountFormErrors = {};
	const patch: UpdateBody = {};

	// The update schema makes `name` non-nullable, so "" is how it is cleared; `description` takes null.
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

/** Leaves out hidden boxes and untouched metadata rows, since those are never sent. */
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

/** The SDK's discount has no currency field; amounts are KES minor units, the only currency it accepts. */
export const DISCOUNT_CURRENCY = "KES";

export const discountValueLabel = (
	discount: Pick<DiscountSummary, "type" | "value">,
): string =>
	discount.type === "PERCENTAGE"
		? `${discount.value}%`
		: formatMoney(discount.value, DISCOUNT_CURRENCY);

export const durationLabel = (
	discount: Pick<DiscountSummary, "duration" | "durationInMonths">,
): string => {
	if (discount.duration === "ONCE") return "Once";
	if (discount.duration === "FOREVER") return "Forever";
	const months = discount.durationInMonths;
	// The SDK rejects a repeat without months, but a row stored another way still gets a label.
	if (months === null) return "Repeating";
	return months === 1 ? "1 month" : `${months} months`;
};

/** The code is what customers enter and the reader recognises, and every discount has one. */
export const deleteConfirmationTarget = (discount: DiscountSummary): string =>
	discount.code;
