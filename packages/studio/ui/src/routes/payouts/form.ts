import {
	payoutAmountIssue,
	PAYOUT_AMOUNT_MAX,
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
} from "../../../../src/lanes/domain/contract";
import type {
	AccountBalanceSnapshot,
	PayoutTerms,
	PayoutCreateInput,
} from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import { validatePositiveAmount } from "../../lib/money-input";

export type PayoutFormValues = {
	expectedPhoneNumber: string | null;
	testClock: boolean;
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

export const emptyPayoutForm = (currency = ""): PayoutFormValues => ({
	customerId: null,
	expectedPhoneNumber: null,
	testClock: false,
	currency,
	account: "",
	amount: "",
	description: "",
	fromBalance: false,
});

export const payoutAccountNames = (
	accounts: AccountBalanceSnapshot["accounts"],
	currency: string,
): string[] => [
	...new Set(
		accounts
			.filter((account) => account.currency.toUpperCase() === currency)
			.map((account) => account.name),
	),
];

export const payoutFormDirty = (
	values: PayoutFormValues,
	defaultCurrency = "",
): boolean =>
	values.customerId !== null ||
	values.currency !== defaultCurrency ||
	values.account !== "" ||
	values.amount.trim() !== "" ||
	values.fromBalance ||
	values.description.trim() !== "";

export const CUSTOMER_REQUIRED = "Choose the customer to pay";
export const DESCRIPTION_LENGTH = `Use ${PAYOUT_DESCRIPTION_MIN} to ${PAYOUT_DESCRIPTION_MAX} characters`;

export const validatePayout = (
	values: PayoutFormValues,
	terms: PayoutTerms | null,
):
	| { state: "invalid"; errors: PayoutFormErrors }
	| { state: "ready"; input: PayoutDraft } => {
	const money = validatePositiveAmount(
		values.amount,
		values.currency,
		PAYOUT_AMOUNT_MAX,
	);
	const errors: PayoutFormErrors =
		money.state === "invalid" ? money.errors : {};
	if (values.customerId === null) errors.customer = CUSTOMER_REQUIRED;
	else if (!values.expectedPhoneNumber?.trim())
		errors.customer = "Choose a customer with a phone number";
	if (money.state === "ready") {
		const issue = payoutAmountIssue(terms, money);
		if (!terms || issue === "currency")
			errors.currency =
				"No payout provider supports this currency for this customer";
		else if (issue === "step")
			errors.amount = `Enter a multiple of ${formatMoney(terms.step, terms.currency)}`;
		else if (issue === "min" || issue === "max")
			errors.amount = `Enter an amount from ${formatMoney(terms.min, terms.currency)} to ${formatMoney(terms.max, terms.currency)}`;
	}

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
		money.state === "invalid" ||
		!values.expectedPhoneNumber ||
		Object.keys(errors).length > 0
	) {
		return { state: "invalid", errors };
	}
	const account = values.account.trim();
	const input: PayoutDraft = {
		customerId: values.customerId,
		expectedPhoneNumber: values.expectedPhoneNumber,
		amount: money.amount,
		currency: money.currency,
	};
	if (account !== "") input.account = account;
	if (values.fromBalance) input.fromBalance = true;
	if (description !== "") input.description = description;
	return { state: "ready", input };
};
