import {
	invoiceLineCreateInputSchema,
	publishedCurrencySchema,
} from "../../../../src/lanes/domain/contract";
import type {
	InvoiceCollectionMethod,
	InvoiceCreateInputDraft,
	InvoiceFull,
	InvoiceLine,
	InvoiceLineCreateInputDraft,
	InvoiceLineUpdateInput,
	InvoiceUpdateInput,
	PriceSummary,
} from "../../../../src/lanes/domain/contract";
import {
	amountFormat,
	amountLimit,
	amountTooLarge,
	INTEGER_MAX,
	majorText,
	toMinorUnits,
} from "../../lib/money-input";

export const COLLECTION_METHOD_LABELS: Record<InvoiceCollectionMethod, string> =
	{
		SEND_INVOICE: "Email invoice",
	};

const MAX_DAYS_UNTIL_DUE = 3650;

const CUSTOMER_REQUIRED = "Choose a customer";
const DAYS = "Enter a whole number of days from 1 to 3,650";
const DESCRIPTION_REQUIRED = "Enter a description";
export const QUANTITY = "Enter a whole quantity, 1 or more";
const AMOUNT_REQUIRED = "Enter an amount";

const WHOLE = /^\d+$/u;

export const positiveWhole = (text: string): number | null => {
	const trimmed = text.trim();
	if (!WHOLE.test(trimmed)) return null;
	const count = Number(trimmed);
	return count >= 1 && count <= INTEGER_MAX ? count : null;
};

export type InvoiceEditValues = {
	daysUntilDue: string;
	description: string;
};

export type InvoiceFormValues = InvoiceEditValues & {
	customerId: string | null;
	currency: string;
};

export type InvoiceFormErrors = {
	customer?: string;
	currency?: string;
	daysUntilDue?: string;
};

export type InvoiceCreateVerdict =
	| { state: "invalid"; errors: InvoiceFormErrors }
	| { state: "ready"; input: InvoiceCreateInputDraft };

export type InvoiceUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: InvoiceFormErrors }
	| { state: "ready"; input: InvoiceUpdateInput };

export const emptyInvoiceForm = (currency = ""): InvoiceFormValues => ({
	daysUntilDue: "",
	description: "",
	customerId: null,
	currency,
});

const numberOrText = (parsed: number | null, text: string): number | string =>
	parsed ?? text.trim();

const optionalDaysUntilDue = (
	text: string,
): { ok: true; value: number | null } | { ok: false } => {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: true, value: null };
	const count = positiveWhole(trimmed);
	return count !== null && count <= MAX_DAYS_UNTIL_DUE
		? { ok: true, value: count }
		: { ok: false };
};

const invoiceTrace = (values: InvoiceEditValues): string => {
	const parsed = optionalDaysUntilDue(values.daysUntilDue);
	return JSON.stringify([
		parsed.ok ? parsed.value : values.daysUntilDue.trim(),
		values.description.trim(),
	]);
};

const EMPTY_INVOICE_TRACE = invoiceTrace(emptyInvoiceForm());

export const invoiceCreateDirty = (
	values: InvoiceFormValues,
	defaultCurrency = "",
): boolean =>
	values.customerId !== null ||
	values.currency.trim().toUpperCase() !==
		defaultCurrency.trim().toUpperCase() ||
	invoiceTrace(values) !== EMPTY_INVOICE_TRACE;

export const validateInvoiceCreate = (
	values: InvoiceFormValues,
): InvoiceCreateVerdict => {
	const errors: InvoiceFormErrors = {};
	const { customerId } = values;
	if (customerId === null) errors.customer = CUSTOMER_REQUIRED;
	const parsedCurrency = publishedCurrencySchema.safeParse(
		values.currency.trim().toUpperCase(),
	);
	if (!parsedCurrency.success) errors.currency = "Choose a currency";
	const days = optionalDaysUntilDue(values.daysUntilDue);
	if (!days.ok) errors.daysUntilDue = DAYS;
	if (customerId === null || !parsedCurrency.success || !days.ok) {
		return { state: "invalid", errors };
	}
	const input: InvoiceCreateInputDraft = {
		customer_id: customerId,
		currency: parsedCurrency.data,
		collection_method: "SEND_INVOICE",
	};
	if (days.value !== null) input.days_until_due = days.value;
	const description = values.description.trim();
	if (description !== "") input.description = description;
	return { state: "ready", input };
};

export const invoiceEditForm = (invoice: InvoiceFull): InvoiceEditValues => ({
	daysUntilDue:
		invoice.daysUntilDue === null ? "" : String(invoice.daysUntilDue),
	description: invoice.description ?? "",
});

export const invoiceUpdatePatch = (
	shown: InvoiceEditValues,
	values: InvoiceEditValues,
): InvoiceUpdateVerdict => {
	const input: InvoiceUpdateInput = {};
	const nextDays = optionalDaysUntilDue(values.daysUntilDue);
	if (!nextDays.ok) {
		return { state: "invalid", errors: { daysUntilDue: DAYS } };
	}
	const shownDays = optionalDaysUntilDue(shown.daysUntilDue);
	if (!shownDays.ok || nextDays.value !== shownDays.value) {
		input.days_until_due = nextDays.value;
	}
	const description = values.description.trim();
	if (description !== shown.description.trim()) {
		input.description = description;
	}
	return Object.keys(input).length === 0
		? { state: "unchanged" }
		: { state: "ready", input };
};

export const invoiceEditDirty = (
	shown: InvoiceEditValues,
	values: InvoiceEditValues,
): boolean => invoiceTrace(values) !== invoiceTrace(shown);

export type PickedPrice = { price: PriceSummary; productName: string };

export type LineFormValues = {
	priceId: string | null;
	description: string;
	quantity: string;
	unitAmount: string;
};

export type LineFormErrors = {
	description?: string;
	quantity?: string;
	unitAmount?: string;
};

export type LineCreateVerdict =
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ready"; input: InvoiceLineCreateInputDraft };

export type LineUpdateVerdict =
	| { state: "unchanged" }
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ready"; input: InvoiceLineUpdateInput };

export const emptyLineForm = (): LineFormValues => ({
	priceId: null,
	description: "",
	quantity: "1",
	unitAmount: "",
});

export const lineFormFrom = (
	line: InvoiceLine,
	currency: string,
): LineFormValues => ({
	priceId: line.priceId,
	description: line.description,
	quantity: String(line.quantity),
	unitAmount: majorText(line.unitAmount, currency),
});

export const withPickedPrice = (
	values: LineFormValues,
	pick: PickedPrice | null,
	currency: string,
): LineFormValues => {
	if (pick === null) return { ...values, priceId: null };
	const { price, productName } = pick;
	if (price.currency !== currency) return values;
	return {
		...values,
		priceId: price.id,
		description: productName,
		unitAmount:
			price.unitAmount === null
				? values.unitAmount
				: majorText(price.unitAmount, price.currency),
	};
};

const lineTrace = (values: LineFormValues, currency: string): string =>
	JSON.stringify([
		values.priceId,
		values.description.trim(),
		numberOrText(positiveWhole(values.quantity), values.quantity),
		numberOrText(toMinorUnits(values.unitAmount, currency), values.unitAmount),
	]);

export const lineFormDirty = (
	shown: LineFormValues,
	values: LineFormValues,
	currency: string,
): boolean => lineTrace(values, currency) !== lineTrace(shown, currency);

type ParsedAmount =
	| { ok: true; value: number }
	| { ok: false; message: string };

const unitAmountFrom = (text: string, currency: string): ParsedAmount => {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: false, message: AMOUNT_REQUIRED };
	const minor = toMinorUnits(trimmed, currency);
	if (minor === null) return { ok: false, message: amountFormat(currency) };
	if (minor > INTEGER_MAX)
		return { ok: false, message: amountTooLarge(currency) };
	return { ok: true, value: minor };
};

type ParsedLine =
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ok"; description: string; quantity: number; unitAmount: number };

const parseLine = (values: LineFormValues, currency: string): ParsedLine => {
	const errors: LineFormErrors = {};
	const description = values.description.trim();
	if (description === "") errors.description = DESCRIPTION_REQUIRED;
	else {
		const checked =
			invoiceLineCreateInputSchema.shape.description.safeParse(description);
		if (!checked.success)
			errors.description =
				checked.error.issues[0]?.message ?? DESCRIPTION_REQUIRED;
	}
	const quantity = positiveWhole(values.quantity);
	if (quantity === null) errors.quantity = QUANTITY;
	const unit = unitAmountFrom(values.unitAmount, currency);
	if (!unit.ok) errors.unitAmount = unit.message;
	if (quantity !== null && unit.ok && quantity * unit.value > INTEGER_MAX) {
		errors.quantity = `Lower the quantity or the unit amount: a line can bill up to ${amountLimit(currency)}`;
	}
	if (
		errors.description !== undefined ||
		quantity === null ||
		!unit.ok ||
		errors.quantity !== undefined
	) {
		return { state: "invalid", errors };
	}
	return { state: "ok", description, quantity, unitAmount: unit.value };
};

export const validateLineCreate = (
	values: LineFormValues,
	currency: string,
): LineCreateVerdict => {
	const parsedCurrency = publishedCurrencySchema.safeParse(
		currency.trim().toUpperCase(),
	);
	if (!parsedCurrency.success) {
		return {
			state: "invalid",
			errors: { unitAmount: "Choose a supported currency" },
		};
	}
	const parsed = parseLine(values, parsedCurrency.data);
	if (parsed.state === "invalid") return parsed;
	const input: InvoiceLineCreateInputDraft = {
		description: parsed.description,
		quantity: parsed.quantity,
		unit_amount: parsed.unitAmount,
		currency: parsedCurrency.data,
	};
	if (values.priceId !== null) input.price_id = values.priceId;
	return { state: "ready", input };
};

export const lineUpdatePatch = (
	shown: LineFormValues,
	values: LineFormValues,
	currency: string,
): LineUpdateVerdict => {
	const parsed = parseLine(values, currency);
	if (parsed.state === "invalid") return parsed;
	const input: InvoiceLineUpdateInput = {};
	if (parsed.description !== shown.description.trim()) {
		input.description = parsed.description;
	}
	if (parsed.quantity !== positiveWhole(shown.quantity)) {
		input.quantity = parsed.quantity;
	}
	if (parsed.unitAmount !== toMinorUnits(shown.unitAmount, currency)) {
		input.unit_amount = parsed.unitAmount;
	}
	if (values.priceId !== shown.priceId) input.price_id = values.priceId;
	return Object.keys(input).length === 0
		? { state: "unchanged" }
		: { state: "ready", input };
};
