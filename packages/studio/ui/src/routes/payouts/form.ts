import {
	PAYOUT_AMOUNT_MAX,
	PAYOUT_DESCRIPTION_MAX,
	PAYOUT_DESCRIPTION_MIN,
} from "../../../../src/lanes/domain/contract";
import type { PayoutCreateInput } from "../../../../src/lanes/domain/contract";
import { toMinorUnits } from "../prices/price-form";

export type PayoutFormValues = {
	customerId: string | null;
	amount: string;
	fromBalance: boolean;
	description: string;
};

export type PayoutFormErrors = {
	customer?: string;
	amount?: string;
	description?: string;
};

export type PayoutDraft = Omit<PayoutCreateInput, "idempotencyKey">;

export const emptyPayoutForm = (): PayoutFormValues => ({
	customerId: null,
	amount: "",
	description: "",
	fromBalance: false,
});

export const payoutFormDirty = (values: PayoutFormValues): boolean =>
	values.customerId !== null ||
	values.amount.trim() !== "" ||
	values.fromBalance ||
	values.description.trim() !== "";

const ERROR_FIELD: Record<
	Exclude<keyof PayoutFormValues, "fromBalance">,
	keyof PayoutFormErrors
> = {
	customerId: "customer",
	amount: "amount",
	description: "description",
};

export const withoutEditedErrors = (
	errors: PayoutFormErrors,
	patch: Partial<PayoutFormValues>,
): PayoutFormErrors => {
	const next = { ...errors };
	for (const [field, error] of Object.entries(ERROR_FIELD)) {
		if (field in patch) delete next[error];
	}
	return next;
};

export const CUSTOMER_REQUIRED = "Choose the customer to pay";
export const AMOUNT_REQUIRED = "Enter an amount";
export const AMOUNT_FORMAT = "Enter an amount in whole shillings, like 1,500";
export const AMOUNT_ZERO = "Enter an amount above 0";
export const AMOUNT_NOT_WHOLE =
	"Enter whole shillings, like 1,500 not 1,500.50";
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

	const text = values.amount.trim();
	const minor = toMinorUnits(text);
	if (text === "") errors.amount = AMOUNT_REQUIRED;
	else if (minor === null) errors.amount = AMOUNT_FORMAT;
	else if (minor === 0) errors.amount = AMOUNT_ZERO;
	else if (minor > PAYOUT_AMOUNT_MAX) errors.amount = AMOUNT_TOO_LARGE;
	else if (minor % 100 !== 0) errors.amount = AMOUNT_NOT_WHOLE;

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
		errors.amount !== undefined ||
		errors.description !== undefined
	) {
		return { state: "invalid", errors };
	}
	const balance = values.fromBalance ? { fromBalance: true } : {};
	return {
		state: "ready",
		input:
			description === ""
				? { customerId: values.customerId, amount: minor, ...balance }
				: {
						customerId: values.customerId,
						amount: minor,
						...balance,
						description,
					},
	};
};
