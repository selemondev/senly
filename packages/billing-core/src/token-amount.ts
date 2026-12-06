/** A token amount split for display: the part up to cents and the extra digits after it. */
export type TokenAmountParts = {
	lead: string;
	extra: string;
};

const CENT_DIGITS = 2;

/**
 * Splits a formatted token amount such as `"10.354213"` into `"10.35"` and `"4213"`, so a checkout
 * can show the exact amount while the extra digits read as secondary. Joining both parts gives
 * back the input.
 */
export function splitTokenAmount(amount: string): TokenAmountParts {
	const point = amount.indexOf(".");
	if (point === -1) return { lead: amount, extra: "" };
	const end = Math.min(amount.length, point + 1 + CENT_DIGITS);
	return { lead: amount.slice(0, end), extra: amount.slice(end) };
}
