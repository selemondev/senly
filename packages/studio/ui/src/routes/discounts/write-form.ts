import {
	discountCreateInputSchema,
	discountUpdateInputSchema,
	publishedCurrencySchema,
} from "../../../../src/lanes/domain/contract";
import type {
	DiscountCreateInput,
	DiscountDuration,
	DiscountFull,
	DiscountSummary,
	DiscountType,
	DiscountUpdateInput,
} from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import { formatMoney } from "../../lib/domain-format";
import { amountFormat, INTEGER_MAX, toMinorUnits } from "../../lib/money-input";
import {
	assembleMetadata,
	blankToUndefined,
	metadataPatch,
	metadataRows,
	metadataTrace,
	NO_SEEDED_KEYS,
} from "../customers/write-form";
import type { MetadataRow } from "../customers/write-form";
import { COUNT_TOO_LARGE } from "../prices/price-form";

export type DiscountCurrencyOptionRow = {
	id: string;
	currency: string;
	amountOff: string;
	minimumAmount: string;
	maximumDiscountAmount: string;
};

export type DiscountFormValues = {
	code: string;
	name: string;
	description: string;
	type: DiscountType;
	value: string;
	currency: string;
	minimumAmount: string;
	maximumDiscountAmount: string;
	currencyOptions: DiscountCurrencyOptionRow[];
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

export const emptyDiscountForm = (currency = ""): DiscountFormValues => ({
	code: "",
	name: "",
	description: "",
	type: "PERCENTAGE",
	value: "",
	currency,
	minimumAmount: "",
	maximumDiscountAmount: "",
	currencyOptions: [],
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

type CurrencyOptionErrors = Partial<
	Record<Exclude<keyof DiscountCurrencyOptionRow, "id">, string>
>;

export type DiscountFormErrors = {
	code?: string;
	name?: string;
	description?: string;
	value?: string;
	currency?: string;
	minimumAmount?: string;
	maximumDiscountAmount?: string;
	currencyOptions?: Record<string, CurrencyOptionErrors>;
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
const PERCENTAGE =
	"Enter a percentage from 0.01 to 100 with at most two decimals, like 12.5";
const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_POSITIVE = "Enter an amount above 0";
const AMOUNT_NON_NEGATIVE = "Enter an amount of 0 or more";
const MAX_USES = "Enter a whole number of 1 or more, or leave it empty";
const PER_CUSTOMER = "Enter a whole number of 1 or more";
const MONTHS_REQUIRED = "Enter how many months the discount repeats";
const MONTHS = "Enter a whole number of months, 1 or more";
const DATE_FORMAT = "Enter a date and time";
const WINDOW_ORDER = "Choose an expiry after the start";

const CODE_MAX = 50;

export const DISCOUNT_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const CODE_SUFFIX_LENGTH = 4;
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
const PERCENT_TEXT = /^\d{1,3}(?:\.\d{1,2})?$/u;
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

const moneyFrom = (
	text: string,
	currency: string,
	negative: string,
): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	if (trimmed.startsWith("-")) return { state: "invalid", message: negative };
	const minor = toMinorUnits(trimmed, currency);
	return minor === null
		? { state: "invalid", message: amountFormat(currency) }
		: { state: "ok", value: minor };
};

const countFrom = (text: string, message: string): Parsed<number> => {
	const trimmed = text.trim();
	if (trimmed === "") return { state: "empty" };
	const count = wholeFrom(trimmed);
	if (count !== null && count > INTEGER_MAX)
		return { state: "invalid", message: COUNT_TOO_LARGE };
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

const sameCalendarDay = (text: string, ms: number): boolean => {
	const at = new Date(ms);
	return (
		text.slice(0, 10) ===
		`${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`
	);
};

export const localDateTimeMs = (text: string): number | null => {
	const ms = LOCAL_DATE_TIME.test(text) ? Date.parse(text) : Number.NaN;
	return Number.isNaN(ms) || !sameCalendarDay(text, ms) ? null : ms;
};

const discountValueFrom = (
	values: DiscountFormValues,
	currency: string,
): Parsed<number> => {
	const text = values.value.trim();
	if (values.type === "PERCENTAGE") {
		const percent = PERCENT_TEXT.test(text) ? Number(text) : null;
		return percent === null || percent < 0.01 || percent > 100
			? { state: "invalid", message: PERCENTAGE }
			: { state: "ok", value: percent };
	}
	const money = moneyFrom(text, currency, AMOUNT_POSITIVE);
	if (money.state === "empty") {
		return { state: "invalid", message: AMOUNT_REQUIRED };
	}
	if (money.state === "ok" && money.value === 0) {
		return { state: "invalid", message: AMOUNT_POSITIVE };
	}
	return money;
};

type DiscountCurrencyOptionPayload = {
	amount_off?: number;
	minimum_amount?: number;
	maximum_discount_amount?: number;
};

type AssembledMetadata = ReturnType<typeof assembleMetadata>["map"];

type CreateBody = {
	code: string;
	name?: string;
	description?: string;
	type: DiscountType;
	percent_off?: number;
	amount_off?: number;
	currency?: string;
	minimum_amount?: number;
	maximum_discount_amount?: number;
	currency_options?: Record<string, DiscountCurrencyOptionPayload>;
	max_uses?: number;
	max_uses_per_customer?: number;
	duration: DiscountDuration;
	duration_in_months?: number;
	starts_at?: number;
	expires_at?: number;
	first_time_customer_only: boolean;
	applies_to_all_products?: boolean;
	applies_to_all_prices?: boolean;
	applies_to_all_customers?: boolean;
	product_ids?: string[];
	price_ids?: string[];
	customer_ids?: string[];
	metadata?: AssembledMetadata;
};

type UpdateBody = {
	name?: string;
	description?: string | null;
	active?: boolean;
	metadata?: AssembledMetadata;
};

type Bag =
	| DiscountFormErrors
	| CreateBody
	| UpdateBody
	| Readonly<Record<string, string>>
	| AssembledMetadata;

const hasKeys = (bag: Bag): boolean => Object.keys(bag).length > 0;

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
			case "product_ids":
				errors.productIds ??= issue.message;
				break;
			case "price_ids":
				errors.priceIds ??= issue.message;
				break;
			case "customer_ids":
				errors.customerIds ??= issue.message;
				break;
			case "metadata":
				errors.metadata ??= issue.message;
				break;
			default:
				break;
		}
	}
	return errors;
};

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

	const currency = values.currency.trim().toUpperCase();
	let needsCurrency = values.type === "FIXED_AMOUNT";

	const value = discountValueFrom(values, currency);
	if (value.state === "ok") {
		if (values.type === "PERCENTAGE") {
			body.percent_off = value.value;
		} else {
			body.amount_off = value.value;
		}
	} else if (value.state === "invalid") {
		errors.value = value.message;
	}

	for (const [field, key] of [
		["minimumAmount", "minimum_amount"],
		["maximumDiscountAmount", "maximum_discount_amount"],
	] as const) {
		const text = values[field].trim();
		if (currency === "" && values.type === "PERCENTAGE") {
			if (text !== "" && !/^0+(?:\.0+)?$/u.test(text)) needsCurrency = true;
			body[key] = 0;
			continue;
		}
		const money = moneyFrom(text, currency, AMOUNT_NON_NEGATIVE);
		if (money.state === "invalid") errors[field] = money.message;
		body[key] = money.state === "ok" ? money.value : 0;
	}

	if (needsCurrency || currency !== "") {
		if (!publishedCurrencySchema.safeParse(currency).success) {
			errors.currency = "Choose a currency";
		} else {
			body.currency = currency;
		}
	}

	const options: Record<string, DiscountCurrencyOptionPayload> = {};
	for (const row of values.currencyOptions) {
		const codeKey = row.currency.trim().toUpperCase();
		const rowErrors: CurrencyOptionErrors = {};
		if (!publishedCurrencySchema.safeParse(codeKey).success) {
			errors.currencyOptions ??= {};
			errors.currencyOptions[row.id] = { currency: "Choose a currency" };
			continue;
		} else if (currency === codeKey || Object.hasOwn(options, codeKey)) {
			rowErrors.currency = "Choose a different currency";
		}
		const entry: DiscountCurrencyOptionPayload = {};
		if (values.type === "FIXED_AMOUNT") {
			const off = moneyFrom(row.amountOff, codeKey, AMOUNT_POSITIVE);
			if (off.state === "invalid") rowErrors.amountOff = off.message;
			else if (off.state === "empty") rowErrors.amountOff = AMOUNT_REQUIRED;
			else if (off.value === 0) rowErrors.amountOff = AMOUNT_POSITIVE;
			else entry.amount_off = off.value;
		}
		for (const [field, key] of [
			["minimumAmount", "minimum_amount"],
			["maximumDiscountAmount", "maximum_discount_amount"],
		] as const) {
			const money = moneyFrom(row[field], codeKey, AMOUNT_NON_NEGATIVE);
			if (money.state === "invalid") rowErrors[field] = money.message;
			else if (money.state === "ok") entry[key] = money.value;
		}
		if (Object.keys(rowErrors).length > 0) {
			errors.currencyOptions ??= {};
			errors.currencyOptions[row.id] = rowErrors;
		}
		if (rowErrors.currency === undefined) options[codeKey] = entry;
	}
	if (Object.keys(options).length > 0) body.currency_options = options;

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
		else if (months.state === "invalid")
			errors.durationInMonths = months.message;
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

export const discountUpdatePatch = (
	shown: DiscountEditValues,
	values: DiscountEditValues,
): DiscountUpdateVerdict => {
	const errors: DiscountFormErrors = {};
	const patch: UpdateBody = {};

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

	const parsed = hasKeys(patch)
		? discountUpdateInputSchema.safeParse(patch)
		: null;
	if (parsed !== null && !parsed.success) {
		return {
			state: "invalid",
			errors: issueErrors(parsed.error.issues, errors),
		};
	}
	if (hasKeys(errors)) return { state: "invalid", errors };
	return parsed === null
		? { state: "unchanged" }
		: { state: "ready", input: parsed.data };
};

const createTrace = (values: DiscountFormValues): string =>
	JSON.stringify([
		values.code.trim(),
		values.name.trim(),
		values.description.trim(),
		values.type,
		values.value.trim(),
		values.currency.trim().toUpperCase(),
		values.minimumAmount.trim(),
		values.maximumDiscountAmount.trim(),
		values.currencyOptions.map((row) => [
			row.currency.trim().toUpperCase(),
			row.amountOff.trim(),
			row.minimumAmount.trim(),
			row.maximumDiscountAmount.trim(),
		]),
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

export const createFormDirty = (
	values: DiscountFormValues,
	defaultCurrency = "",
): boolean =>
	createTrace(values) !== createTrace(emptyDiscountForm(defaultCurrency));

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

export const discountValueLabel = (
	discount: Pick<
		DiscountSummary,
		| "type"
		| "value"
		| "percentOff"
		| "amountOff"
		| "currency"
		| "currencyOptions"
	>,
): string => {
	if (discount.type === "PERCENTAGE") {
		const percent = discount.percentOff ?? discount.value;
		return `${percent}%`;
	}
	const amount = discount.amountOff ?? discount.value;
	const primary =
		discount.currency !== null && discount.currency !== undefined
			? formatMoney(amount, discount.currency)
			: String(amount);
	const optionEntries = Object.entries(discount.currencyOptions ?? {});
	if (optionEntries.length === 0) return primary;
	const extras = optionEntries
		.filter(([code]) => code !== discount.currency)
		.flatMap(([code, entry]) =>
			entry.amountOff !== undefined && entry.amountOff !== null
				? [formatMoney(entry.amountOff, code)]
				: [],
		);
	return extras.length === 0 ? primary : `${primary} · ${extras.join(" · ")}`;
};

export const durationLabel = (
	discount: Pick<DiscountSummary, "duration" | "durationInMonths">,
): string => {
	if (discount.duration === "ONCE") return "Once";
	if (discount.duration === "FOREVER") return "Forever";
	const months = discount.durationInMonths;
	if (months === null) return "Repeating";
	return months === 1 ? "1 month" : `${months} months`;
};

export const deleteConfirmationTarget = (discount: DiscountSummary): string =>
	discount.code;
