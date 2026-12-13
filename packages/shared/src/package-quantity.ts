/** Counts billable packages. NEAREST rounds a half package up. */
export const packageQuantity = (
	quantity: number,
	divideBy: number | null,
	round: string | null,
): number => {
	if (!Number.isSafeInteger(quantity) || quantity < 0) {
		throw new RangeError("Quantity must be a nonnegative safe integer");
	}
	if (divideBy == null) return quantity;
	if (!Number.isSafeInteger(divideBy) || divideBy <= 0) {
		throw new RangeError("Package size must be a positive safe integer");
	}
	const remainder = quantity % divideBy;
	const whole = (quantity - remainder) / divideBy;
	switch (round ?? "UP") {
		case "DOWN":
			return whole;
		case "UP":
			return remainder === 0 ? whole : whole + 1;
		case "NEAREST":
			return remainder >= divideBy - remainder ? whole + 1 : whole;
		default:
			throw new RangeError(`Unknown package rounding mode: ${round}`);
	}
};
