import type { CheckoutSessionCreateInput } from "../../../../src/lanes/domain/contract";
import { nextRowId } from "../customers/write-form";
import { positiveWhole, QUANTITY } from "../invoices/write-form";

const CUSTOMER_REQUIRED = "Choose a customer";
const PRICE_REQUIRED = "Choose a price";
const SUCCESS_PATH =
	"Enter a path that starts with a single /, like /checkout/success";
const CANCEL_PATH =
	"Enter a path that starts with a single /, like /checkout/cancel";
const BASE_URL =
	"Enter a full http or https address, like https://shop.example.com";

/** The lane's rule: `//host` would send the buyer off-site. */
const SITE_PATH = /^\/(?!\/)/u;

const isHttpUrl = (text: string): boolean => {
	try {
		const { protocol } = new URL(text);
		return protocol === "http:" || protocol === "https:";
	} catch {
		return false;
	}
};

/** Counts are text until validated; `id` keys the row, never sent. */
export type CheckoutLineValues = {
	id: string;
	priceId: string | null;
	quantity: string;
};

export type CheckoutFormValues = {
	customerId: string | null;
	lines: CheckoutLineValues[];
	successPath: string;
	cancelPath: string;
	/** Empty sends no base, so the session gets no shareable link. */
	linkBaseUrl: string;
};

export type CheckoutLineErrors = { price?: string; quantity?: string };

export type CheckoutFormErrors = {
	customer?: string;
	/** One entry per line, in order, so each row finds its own messages. */
	lines?: CheckoutLineErrors[];
	successPath?: string;
	cancelPath?: string;
	linkBaseUrl?: string;
};

export type CheckoutCreateVerdict =
	| { state: "invalid"; errors: CheckoutFormErrors }
	| { state: "ready"; input: CheckoutSessionCreateInput };

export const emptyCheckoutForm = (): CheckoutFormValues => ({
	customerId: null,
	lines: [{ id: "0", priceId: null, quantity: "1" }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	linkBaseUrl: "",
});

export const withLineAdded = (
	values: CheckoutFormValues,
): CheckoutFormValues => ({
	...values,
	lines: [
		...values.lines,
		{ id: nextRowId(values.lines), priceId: null, quantity: "1" },
	],
});

/** A session needs a line, so the last one stays. */
export const withLineRemoved = (
	values: CheckoutFormValues,
	id: string,
): CheckoutFormValues =>
	values.lines.length <= 1
		? values
		: { ...values, lines: values.lines.filter((line) => line.id !== id) };

/**
 * The remove button that takes focus once row `removedIndex` is gone: the row
 * that moved up into its place, else the one above. `null` when one row is
 * left, because its remove is disabled.
 */
export const removeFocusIndex = (
	remainingLines: number,
	removedIndex: number,
): number | null =>
	remainingLines <= 1 ? null : Math.min(removedIndex, remainingLines - 1);

/** What a create could send, as comparable text; line ids are not part of it. */
const checkoutTrace = (values: CheckoutFormValues): string =>
	JSON.stringify([
		values.customerId,
		values.lines.map((line) => [line.priceId, line.quantity.trim()]),
		values.successPath.trim(),
		values.cancelPath.trim(),
		values.linkBaseUrl.trim(),
	]);

const EMPTY_CHECKOUT_TRACE = checkoutTrace(emptyCheckoutForm());

/** Whether closing the sheet would throw work away. */
export const checkoutCreateDirty = (values: CheckoutFormValues): boolean =>
	checkoutTrace(values) !== EMPTY_CHECKOUT_TRACE;

export const validateCheckoutCreate = (
	values: CheckoutFormValues,
	idempotencyKey: string,
): CheckoutCreateVerdict => {
	const errors: CheckoutFormErrors = {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
	const lineItems: CheckoutSessionCreateInput["lineItems"] = [];
	const lineErrors = values.lines.map((line) => {
		const quantity = positiveWhole(line.quantity);
		const error: CheckoutLineErrors = {};
		if (line.priceId === null) error.price = PRICE_REQUIRED;
		if (quantity === null) error.quantity = QUANTITY;
		if (line.priceId !== null && quantity !== null) {
			lineItems.push({ priceId: line.priceId, quantity });
		}
		return error;
	});
	if (lineItems.length !== values.lines.length) errors.lines = lineErrors;
	const successPath = values.successPath.trim();
	const cancelPath = values.cancelPath.trim();
	const linkBaseUrl = values.linkBaseUrl.trim();
	if (!SITE_PATH.test(successPath)) errors.successPath = SUCCESS_PATH;
	if (!SITE_PATH.test(cancelPath)) errors.cancelPath = CANCEL_PATH;
	if (linkBaseUrl !== "" && !isHttpUrl(linkBaseUrl)) {
		errors.linkBaseUrl = BASE_URL;
	}
	if (values.customerId === null || Object.keys(errors).length > 0) {
		return { state: "invalid", errors };
	}
	const input: CheckoutSessionCreateInput = {
		customerId: values.customerId,
		lineItems,
		successPath,
		cancelPath,
		idempotencyKey,
	};
	if (linkBaseUrl !== "") input.linkBaseUrl = linkBaseUrl;
	return { state: "ready", input };
};
