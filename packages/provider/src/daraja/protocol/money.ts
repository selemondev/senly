import { ApiError } from "@senly/errors";

import type { Money, PaymentMoney } from "../../contract";

export const KES_MINOR_UNITS_PER_SHILLING = 100;

export const MAX_TRANSACTION_MINOR_UNITS =
	250_000 * KES_MINOR_UNITS_PER_SHILLING;

export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings * KES_MINOR_UNITS_PER_SHILLING);

export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isSafeInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

export const validPaybillAmount = (amount: bigint) =>
	amount > 0n &&
	amount <= BigInt(MAX_TRANSACTION_MINOR_UNITS) &&
	amount % BigInt(KES_MINOR_UNITS_PER_SHILLING) === 0n;

export function validTransaction(value: PaymentMoney): value is Money<"KES"> {
	const { amount, currency } = value;
	return (
		currency === "KES" &&
		amount > 0 &&
		amount <= MAX_TRANSACTION_MINOR_UNITS &&
		isWholeShillingAmount(amount)
	);
}

export const minorUnitsToShillingText = (minorUnits: number): string =>
	isWholeShillingAmount(minorUnits)
		? String(minorUnits / KES_MINOR_UNITS_PER_SHILLING)
		: (minorUnits / KES_MINOR_UNITS_PER_SHILLING).toFixed(2);

export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));

export const refuseAmountNotWholeShillings = (
	minorUnits: number,
	subject = "Amount",
): void => {
	if (!isWholeShillingAmount(minorUnits)) {
		throw new ApiError(
			`${subject} is ${minorUnits} minor units (KES ${minorUnitsToShillingText(minorUnits)}), but M-PESA charges whole shillings; use a multiple of ${KES_MINOR_UNITS_PER_SHILLING} minor units`,
			"INVALID_AMOUNT",
			400,
			{ param: "amount", amount: minorUnits },
		);
	}
};

export const minorUnitsToWholeShillings = (minorUnits: number): number => {
	refuseAmountNotWholeShillings(minorUnits);
	return minorUnits / KES_MINOR_UNITS_PER_SHILLING;
};
