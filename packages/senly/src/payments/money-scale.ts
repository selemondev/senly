// Senly stores integer minor units, but M-PESA moves only whole shillings; convert only at the Daraja boundary.
export const KES_MINOR_UNITS_PER_SHILLING = 100;

/** Rounds up so a sub-shilling remainder never requests less than is owed. */
export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

/** `Math.round` guards float input; NaN passes through for downstream validation to reject. */
export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings) * KES_MINOR_UNITS_PER_SHILLING;

export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

/** The amount M-PESA actually moves; compare provider-reported amounts against this. */
export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));
