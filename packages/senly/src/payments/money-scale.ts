import { ApiError } from "@senly/errors";

export const KES_MINOR_UNITS_PER_SHILLING = 100;

export const minorUnitsToUnits = (minorUnits: number, unit: number): number =>
	Math.ceil(minorUnits / unit);

export const unitsToMinorUnits = (units: number, unit: number): number =>
	Math.round(units * unit);

export const quantizeToUnit = (minorUnits: number, unit: number): number =>
	unitsToMinorUnits(minorUnitsToUnits(minorUnits, unit), unit);

/** Rounds up so a sub-shilling remainder never requests less than is owed. */
export const minorUnitsToShillings = (minorUnits: number): number =>
	minorUnitsToUnits(minorUnits, KES_MINOR_UNITS_PER_SHILLING);

export const shillingsToMinorUnits = (shillings: number): number =>
	unitsToMinorUnits(shillings, KES_MINOR_UNITS_PER_SHILLING);

export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

export const minorUnitsToShillingText = (minorUnits: number): string =>
	isWholeShillingAmount(minorUnits)
		? String(minorUnits / KES_MINOR_UNITS_PER_SHILLING)
		: (minorUnits / KES_MINOR_UNITS_PER_SHILLING).toFixed(2);

export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));

export const MPESA_MAX_TRANSACTION_MINOR_UNITS =
	250_000 * KES_MINOR_UNITS_PER_SHILLING;

export const refuseAmountAboveMpesaLimit = (minorUnits: number): void => {
	if (minorUnits > MPESA_MAX_TRANSACTION_MINOR_UNITS) {
		throw new ApiError(
			`Amount ${minorUnits} is above the M-PESA limit of ${MPESA_MAX_TRANSACTION_MINOR_UNITS} (KES 250,000) per payment`,
			"PAYMENT_AMOUNT_EXCEEDS_LIMIT",
			400,
			{ amount: minorUnits, limit: MPESA_MAX_TRANSACTION_MINOR_UNITS },
		);
	}
};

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

export const refuseUnchargeableAmount = (minorUnits: number): void => {
	refuseAmountAboveMpesaLimit(minorUnits);
	refuseAmountNotWholeShillings(minorUnits);
};

export const minorUnitsToWholeShillings = (minorUnits: number): number => {
	refuseAmountNotWholeShillings(minorUnits);
	return minorUnits / KES_MINOR_UNITS_PER_SHILLING;
};
