import {
	BALANCE_TRANSACTION_AMOUNT_MAX,
	BALANCE_TRANSACTION_DESCRIPTION_MAX,
} from "../../../../src/lanes/domain/contract";
import type { CustomerBalanceTransactionCreateInput } from "../../../../src/lanes/domain/contract";
import { formatMoney } from "../../lib/domain-format";
import { validatePositiveAmount } from "../../lib/money-input";

type Direction = "grant" | "debit";

export const isDirection = (value: unknown): value is Direction =>
	value === "grant" || value === "debit";

export type AdjustValues = {
	direction: Direction;
	currency: string;
	amount: string;
	description: string;
};

type Adjustment = Omit<CustomerBalanceTransactionCreateInput, "idempotencyKey">;

type AdjustErrors = {
	currency?: string;
	amount?: string;
	description?: string;
};

export const emptyAdjustValues = (currency: string): AdjustValues => ({
	direction: "grant",
	currency,
	amount: "",
	description: "",
});

export const validateAdjust = (
	values: AdjustValues,
	balances: Readonly<Record<string, number>>,
):
	| { state: "invalid"; errors: AdjustErrors }
	| {
			state: "ready";
			input: Adjustment;
	  } => {
	const money = validatePositiveAmount(
		values.amount,
		values.currency,
		BALANCE_TRANSACTION_AMOUNT_MAX,
	);
	const errors: AdjustErrors = money.state === "invalid" ? money.errors : {};
	if (money.state === "ready" && values.direction === "debit") {
		const balance = balances[money.currency] ?? 0;
		if (money.amount > balance)
			errors.amount = `Debit at most ${formatMoney(balance, money.currency)}`;
	}
	const description = values.description.trim();
	if (description.length > BALANCE_TRANSACTION_DESCRIPTION_MAX) {
		errors.description = `Use ${BALANCE_TRANSACTION_DESCRIPTION_MAX} characters or fewer`;
	}
	if (
		money.state === "invalid" ||
		errors.amount !== undefined ||
		errors.description !== undefined
	) {
		return { state: "invalid", errors };
	}
	const input: Adjustment = {
		amount: values.direction === "grant" ? money.amount : -money.amount,
		currency: money.currency,
	};
	if (description !== "") input.description = description;
	return { state: "ready", input };
};
