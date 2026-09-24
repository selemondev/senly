/**
 * Senly stores money as integer minor units (KES cents) everywhere, but M-PESA moves
 * only whole shillings. Conversion happens here, and ONLY at the Daraja boundary.
 */
export const KES_MINOR_UNITS_PER_SHILLING = 100;

/**
 * Minor units → whole shillings for an outgoing Daraja request, rounding UP so a
 * sub-shilling remainder never requests less than is owed.
 */
export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

/**
 * Whole shillings from M-PESA → minor units at the callback boundary. `Math.round`
 * guards float input; NaN passes through for downstream validation to reject.
 */
export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings) * KES_MINOR_UNITS_PER_SHILLING;

/** True when a minor-unit amount is an exact whole number of shillings. */
export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

/**
 * The amount M-PESA actually moves (the ceil'd shilling), in minor units. Compare
 * provider-reported amounts against this, not raw sub-shilling minor units.
 */
export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));
