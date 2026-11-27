import {
	PAYOUT_AMOUNT_MAX,
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
} from "../../../../src/lanes/domain/contract";
import type { PayoutCreateInput } from "../../../../src/lanes/domain/contract";
import { toMinorUnits } from "../prices/price-form";

export type PayoutFormValues = {
	customerId: string | null;
	currency: string;
	account: string;
	amount: string;
	fromBalance: boolean;
	description: string;
};

export type PayoutFormErrors = {
	customer?: string;
	currency?: string;
	amount?: string;
	description?: string;
};

export type PayoutDraft = Omit<PayoutCreateInput, "idempotencyKey">;

export const emptyPayoutForm = (
	currency = "",
	account = "",
): PayoutFormValues => ({
	customerId: null,
	currency,
	account,
	amount: "",
	description: "",
	fromBalance: false,
});

export const payoutFormDirty = (values: PayoutFormValues): boolean =>
	values.customerId !== null ||
	values.amount.trim() !== "" ||
	values.fromBalance ||
	values.description.trim() !== "";

export const CUSTOMER_REQUIRED = "Choose the customer to pay";
export const CURRENCY_REQUIRED = "Choose a currency";
export const AMOUNT_REQUIRED = "Enter an amount";
export const AMOUNT_FORMAT = "Enter an amount in whole units, like 1,500";
export const AMOUNT_ZERO = "Enter an amount above 0";
export const AMOUNT_NOT_WHOLE = "Enter whole units, like 1,500 not 1,500.50";
export const AMOUNT_TOO_LARGE = `Enter an amount up to ${new Intl.NumberFormat(
	"en-US",
	{ maximumFractionDigits: 0 },
).format(Math.floor(PAYOUT_AMOUNT_MAX / 100))}`;
export const DESCRIPTION_LENGTH = `Use ${PAYOUT_DESCRIPTION_MIN} to ${PAYOUT_DESCRIPTION_MAX} characters`;

export const validatePayout = (
	values: PayoutFormValues,
):
	| { state: "invalid"; errors: PayoutFormErrors }
	| { state: "ready"; input: PayoutDraft } => {
	const errors: PayoutFormErrors = {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;

	const currency = values.currency.trim().toUpperCase();
	if (!/^[A-Z]{3}$/.test(currency)) errors.currency = CURRENCY_REQUIRED;

	const text = values.amount.trim();
	const minor = toMinorUnits(text);
	if (text === "") errors.amount = AMOUNT_REQUIRED;
	else if (minor === null) errors.amount = AMOUNT_FORMAT;
	else if (minor === 0) errors.amount = AMOUNT_ZERO;
	else if (minor > PAYOUT_AMOUNT_MAX) errors.amount = AMOUNT_TOO_LARGE;

	const description = values.description.trim();
	if (
		description !== "" &&
		(description.length < PAYOUT_DESCRIPTION_MIN ||
			description.length > PAYOUT_DESCRIPTION_MAX)
	) {
		errors.description = DESCRIPTION_LENGTH;
	}

	if (
		values.customerId === null ||
		minor === null ||
		errors.currency !== undefined ||
		errors.amount !== undefined ||
		errors.description !== undefined
	) {
		return { state: "invalid", errors };
	}
	const account = values.account.trim();
	const input: PayoutDraft = {
		customerId: values.customerId,
		amount: minor,
		currency,
	};
	if (account !== "") input.account = account;
	if (values.fromBalance) input.fromBalance = true;
	if (description !== "") input.description = description;
	return { state: "ready", input };
};
