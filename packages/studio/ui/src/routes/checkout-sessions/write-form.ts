import { MAX_CHECKOUT_SESSION_LINE_ITEMS } from "@senly/core/schemas";

import { checkoutSessionCreateInputSchema } from "../../../../src/lanes/domain/contract";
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

const checkoutFields = checkoutSessionCreateInputSchema.shape;

export type CheckoutLineValues = {
	id: string;
	priceId: string | null;
	currency: string | null;
	quantity: string;
};

export type CheckoutFormValues = {
	customerId: string | null;
	lines: CheckoutLineValues[];
	successPath: string;
	cancelPath: string;
	linkBaseUrl: string;
};

export type CheckoutLineErrors = { price?: string; quantity?: string };

export type CheckoutFormErrors = {
	customer?: string;
	lines?: CheckoutLineErrors[];
	successPath?: string;
	cancelPath?: string;
	linkBaseUrl?: string;
};

export type CheckoutDraft = Omit<CheckoutSessionCreateInput, "idempotencyKey">;

export type CheckoutCreateVerdict =
	| { state: "invalid"; errors: CheckoutFormErrors }
	| { state: "ready"; input: CheckoutDraft };

export const emptyCheckoutForm = (): CheckoutFormValues => ({
	customerId: null,
	lines: [{ id: "0", priceId: null, currency: null, quantity: "1" }],
	successPath: "/checkout/success",
	cancelPath: "/checkout/cancel",
	linkBaseUrl: "",
});

export const withLineAdded = (
	values: CheckoutFormValues,
): CheckoutFormValues =>
	values.lines.length >= MAX_CHECKOUT_SESSION_LINE_ITEMS
		? values
		: {
				...values,
				lines: [
					...values.lines,
					{
						id: nextRowId(values.lines),
						priceId: null,
						currency: null,
						quantity: "1",
					},
				],
			};

export const withLineRemoved = (
	values: CheckoutFormValues,
	id: string,
): CheckoutFormValues =>
	values.lines.length <= 1
		? values
		: { ...values, lines: values.lines.filter((line) => line.id !== id) };

export const removeFocusIndex = (
	remainingLines: number,
	removedIndex: number,
): number | null =>
	remainingLines <= 1 ? null : Math.min(removedIndex, remainingLines - 1);

const checkoutTrace = (values: CheckoutFormValues): string =>
	JSON.stringify([
		values.customerId,
		values.lines.map((line) => [line.priceId, line.quantity.trim()]),
		values.successPath.trim(),
		values.cancelPath.trim(),
		values.linkBaseUrl.trim(),
	]);

const EMPTY_CHECKOUT_TRACE = checkoutTrace(emptyCheckoutForm());

export const checkoutCreateDirty = (values: CheckoutFormValues): boolean =>
	checkoutTrace(values) !== EMPTY_CHECKOUT_TRACE;

export const validateCheckoutCreate = (
	values: CheckoutFormValues,
): CheckoutCreateVerdict => {
	const errors: CheckoutFormErrors = {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
	const currency = values.lines.find(
		(line) => line.currency !== null,
	)?.currency;
	const lineItems: CheckoutSessionCreateInput["lineItems"] = [];
	const lineErrors = values.lines.map((line) => {
		const quantity = positiveWhole(line.quantity);
		const error: CheckoutLineErrors = {};
		if (line.priceId === null || !line.currency) error.price = PRICE_REQUIRED;
		else if (line.currency !== currency)
			error.price = `Choose a price in ${currency}`;
		if (quantity === null) error.quantity = QUANTITY;
		if (line.priceId !== null && quantity !== null && !error.price) {
			lineItems.push({ priceId: line.priceId, quantity });
		}
		return error;
	});
	if (lineItems.length !== values.lines.length) errors.lines = lineErrors;
	const successPath = values.successPath.trim();
	const cancelPath = values.cancelPath.trim();
	const linkBaseUrl = values.linkBaseUrl.trim();
	if (!checkoutFields.successPath.safeParse(successPath).success)
		errors.successPath = SUCCESS_PATH;
	if (!checkoutFields.cancelPath.safeParse(cancelPath).success)
		errors.cancelPath = CANCEL_PATH;
	if (
		linkBaseUrl !== "" &&
		!checkoutFields.linkBaseUrl.safeParse(linkBaseUrl).success
	) {
		errors.linkBaseUrl = BASE_URL;
	}
	if (values.customerId === null || Object.keys(errors).length > 0) {
		return { state: "invalid", errors };
	}
	const input: CheckoutDraft = {
		customerId: values.customerId,
		lineItems,
		successPath,
		cancelPath,
	};
	if (linkBaseUrl !== "") input.linkBaseUrl = linkBaseUrl;
	return { state: "ready", input };
};
