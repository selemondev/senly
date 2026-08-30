/**
 * The M-PESA money-scale boundary.
 *
 * Senly stores every monetary amount as an integer number of MINOR UNITS
 * (KES cents), Stripe-style — one convention end to end through the ledger,
 * invoices, payment intents, and the public API.
 *
 * M-PESA / Daraja, however, transacts only in whole Kenyan shillings: there
 * is no sub-shilling on the rail. So amounts are converted at — and ONLY at —
 * the provider boundary. Internal code never divides or multiplies money by
 * 100; it calls one of these two functions when a value crosses into or out
 * of Daraja, and stays in minor units everywhere else. Keeping the scale fact
 * in this single module is what makes the boundary auditable.
 */
export const KES_MINOR_UNITS_PER_SHILLING = 100;

/**
 * Minor units (cents) → whole shillings for an outgoing Daraja request.
 * Rounds UP to the next whole shilling so a sub-shilling remainder never
 * results in requesting less than is owed (M-PESA cannot move cents). For
 * amounts that are already whole-shilling multiples — which every M-PESA
 * amount should be — this is exact.
 */
export const minorUnitsToShillings = (minorUnits: number): number =>
	Math.ceil(minorUnits / KES_MINOR_UNITS_PER_SHILLING);

/**
 * Whole shillings reported by M-PESA → minor units (cents) for internal use.
 * Applied at the callback/parse boundary so downstream comparisons (callback
 * amount vs requested amount, transaction amount vs invoice) and persistence
 * all operate in the internal minor-unit scale. `Math.round` guards against a
 * provider value arriving as a float; a non-numeric input passes NaN through
 * unchanged for downstream validation to reject.
 */
export const shillingsToMinorUnits = (shillings: number): number =>
	Math.round(shillings) * KES_MINOR_UNITS_PER_SHILLING;

/** True when a minor-unit amount is an exact whole number of shillings. */
export const isWholeShillingAmount = (minorUnits: number): boolean =>
	Number.isInteger(minorUnits) &&
	minorUnits % KES_MINOR_UNITS_PER_SHILLING === 0;

/**
 * The whole-shilling amount M-PESA will actually move for an internal amount,
 * expressed back in minor units. Because M-PESA settles only whole shillings,
 * an internal amount carrying sub-shilling precision (VAT/proration can produce
 * this) is collected at the ceil'd shilling — so THIS is the value a
 * provider-reported amount must be compared against, not the raw minor units.
 * Comparing raw sub-shilling cents against a provider amount (which is always a
 * whole-shilling multiple) would falsely reject a legitimate settlement. For an
 * amount that is already a whole shilling this is the identity, so whole-shilling
 * flows are unaffected.
 */
export const quantizeToShillingMinorUnits = (minorUnits: number): number =>
	shillingsToMinorUnits(minorUnitsToShillings(minorUnits));
