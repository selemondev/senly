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
	AMOUNT_TOO_LARGE,
	INTEGER_MAX,
	majorText,
	toMinorUnits,
} from "../prices/price-form";

export const COLLECTION_METHOD_LABELS: Record<InvoiceCollectionMethod, string> =
	{
		CHARGE_AUTOMATICALLY: "Charge automatically",
		SEND_INVOICE: "Send invoice",
	};

const DEFAULT_DAYS_UNTIL_DUE = "30";

const CUSTOMER_REQUIRED = "Choose a customer";
const DAYS = "Enter a whole number of days, 1 or more";
const DESCRIPTION_REQUIRED = "Enter a description";
export const QUANTITY = "Enter a whole quantity, 1 or more";
const AMOUNT_REQUIRED = "Enter an amount";
const AMOUNT_FORMAT =
	"Enter an amount with at most two decimals, like 1,500.50";
const LINE_TOO_LARGE =
	"Lower the quantity or the unit amount: a line can bill up to 21,474,836.47";

const WHOLE = /^\d+$/u;

export const positiveWhole = (text: string): number | null => {
	const trimmed = text.trim();
	if (!WHOLE.test(trimmed)) return null;
	const count = Number(trimmed);
	return count >= 1 && count <= INTEGER_MAX ? count : null;
};

export type InvoiceEditValues = {
	collectionMethod: InvoiceCollectionMethod;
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
	collectionMethod: "CHARGE_AUTOMATICALLY",
	daysUntilDue: DEFAULT_DAYS_UNTIL_DUE,
	description: "",
	customerId: null,
	currency,
});

const numberOrText = (parsed: number | null, text: string): number | string =>
	parsed ?? text.trim();

const invoiceTrace = (values: InvoiceEditValues): string =>
	JSON.stringify([
		values.collectionMethod,
		values.collectionMethod === "SEND_INVOICE"
			? numberOrText(positiveWhole(values.daysUntilDue), values.daysUntilDue)
			: null,
		values.description.trim(),
	]);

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
	const sendInvoice = values.collectionMethod === "SEND_INVOICE";
	const days = sendInvoice ? positiveWhole(values.daysUntilDue) : null;
	if (sendInvoice && days === null) errors.daysUntilDue = DAYS;
	if (
		customerId === null ||
		!parsedCurrency.success ||
		errors.daysUntilDue !== undefined
	) {
		return { state: "invalid", errors };
	}
	const input: InvoiceCreateInputDraft = {
		customer_id: customerId,
		currency: parsedCurrency.data,
		collection_method: values.collectionMethod,
	};
	if (days !== null) input.days_until_due = days;
	const description = values.description.trim();
	if (description !== "") input.description = description;
	return { state: "ready", input };
};

export const invoiceEditForm = (invoice: InvoiceFull): InvoiceEditValues => ({
	collectionMethod: invoice.collectionMethod,
	daysUntilDue:
		invoice.daysUntilDue === null
			? DEFAULT_DAYS_UNTIL_DUE
			: String(invoice.daysUntilDue),
	description: invoice.description ?? "",
});

export const invoiceUpdatePatch = (
	shown: InvoiceEditValues,
	values: InvoiceEditValues,
): InvoiceUpdateVerdict => {
	const input: InvoiceUpdateInput = {};
	const methodChanged = values.collectionMethod !== shown.collectionMethod;
	if (methodChanged) input.collection_method = values.collectionMethod;
	const daysChanged =
		positiveWhole(values.daysUntilDue) !== positiveWhole(shown.daysUntilDue);
	if (
		values.collectionMethod === "SEND_INVOICE" &&
		(methodChanged || daysChanged)
	) {
		const days = positiveWhole(values.daysUntilDue);
		if (days === null) {
			return { state: "invalid", errors: { daysUntilDue: DAYS } };
		}
		input.days_until_due = days;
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

export const lineFormFrom = (line: InvoiceLine): LineFormValues => ({
	priceId: line.priceId,
	description: line.description,
	quantity: String(line.quantity),
	unitAmount: majorText(line.unitAmount),
});

export const withPickedPrice = (
	values: LineFormValues,
	pick: PickedPrice | null,
): LineFormValues => {
	if (pick === null) return { ...values, priceId: null };
	const { price, productName } = pick;
	return {
		...values,
		priceId: price.id,
		description: productName,
		unitAmount:
			price.unitAmount === null
				? values.unitAmount
				: majorText(price.unitAmount),
	};
};

const lineTrace = (values: LineFormValues): string =>
	JSON.stringify([
		values.priceId,
		values.description.trim(),
		numberOrText(positiveWhole(values.quantity), values.quantity),
		numberOrText(toMinorUnits(values.unitAmount.trim()), values.unitAmount),
	]);

export const lineFormDirty = (
	shown: LineFormValues,
	values: LineFormValues,
): boolean => lineTrace(values) !== lineTrace(shown);

type ParsedAmount =
	| { ok: true; value: number }
	| { ok: false; message: string };

const unitAmountFrom = (text: string): ParsedAmount => {
	const trimmed = text.trim();
	if (trimmed === "") return { ok: false, message: AMOUNT_REQUIRED };
	const minor = toMinorUnits(trimmed);
	if (minor === null) return { ok: false, message: AMOUNT_FORMAT };
	if (minor > INTEGER_MAX) return { ok: false, message: AMOUNT_TOO_LARGE };
	return { ok: true, value: minor };
};

type ParsedLine =
	| { state: "invalid"; errors: LineFormErrors }
	| { state: "ok"; description: string; quantity: number; unitAmount: number };

const parseLine = (values: LineFormValues): ParsedLine => {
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
	const unit = unitAmountFrom(values.unitAmount);
	if (!unit.ok) errors.unitAmount = unit.message;
	if (quantity !== null && unit.ok && quantity * unit.value > INTEGER_MAX) {
		errors.quantity = LINE_TOO_LARGE;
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
	const parsed = parseLine(values);
	if (parsed.state === "invalid") return parsed;
	const parsedCurrency = publishedCurrencySchema.safeParse(
		currency.trim().toUpperCase(),
	);
	if (!parsedCurrency.success) {
		return {
			state: "invalid",
			errors: { description: "Choose a supported currency" },
		};
	}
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
): LineUpdateVerdict => {
	const parsed = parseLine(values);
	if (parsed.state === "invalid") return parsed;
	const input: InvoiceLineUpdateInput = {};
	if (parsed.description !== shown.description.trim()) {
		input.description = parsed.description;
	}
	if (parsed.quantity !== positiveWhole(shown.quantity)) {
		input.quantity = parsed.quantity;
	}
	if (parsed.unitAmount !== toMinorUnits(shown.unitAmount)) {
		input.unit_amount = parsed.unitAmount;
	}
	if (values.priceId !== shown.priceId) input.price_id = values.priceId;
	return Object.keys(input).length === 0
		? { state: "unchanged" }
		: { state: "ready", input };
};
