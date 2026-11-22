/** An integer amount in the currency's minor units, paired with its ISO 4217 code. */
export interface Money<C extends string = string> {
	readonly amount: number;
	readonly currency: C;
}

const CURRENCY_CODE = /^[A-Z]{3}$/;

const refuseUnsafeAmount = (amount: number, currency: string): void => {
	if (!Number.isSafeInteger(amount)) {
		throw new RangeError(
			`Money amount ${amount} ${currency} is not a safe integer of minor units`,
		);
	}
};

const refuseCurrencyMix = (left: Money, right: Money): void => {
	if (left.currency !== right.currency) {
		throw new TypeError(
			`Money in ${left.currency} cannot be combined with ${right.currency}`,
		);
	}
	refuseUnsafeAmount(left.amount, left.currency);
	refuseUnsafeAmount(right.amount, right.currency);
};

/** Builds a money value; throws unless the amount is a safe integer and the code is three capital letters. */
export const money = <C extends string>(
	amount: number,
	currency: C,
): Money<C> => {
	if (!CURRENCY_CODE.test(currency)) {
		throw new RangeError(`Currency ${currency} is not a three-letter code`);
	}
	refuseUnsafeAmount(amount, currency);
	return { amount, currency };
};

/** Adds two amounts of one currency. */
export const addMoney = <C extends string>(
	left: Money<C>,
	right: Money<NoInfer<C>>,
): Money<C> => {
	refuseCurrencyMix(left, right);
	return money(left.amount + right.amount, left.currency);
};

/** Subtracts the right amount from the left amount of one currency. */
export const subtractMoney = <C extends string>(
	left: Money<C>,
	right: Money<NoInfer<C>>,
): Money<C> => {
	refuseCurrencyMix(left, right);
	return money(left.amount - right.amount, left.currency);
};

/** Returns -1, 0 or 1 for two amounts of one currency. */
export const compareMoney = <C extends string>(
	left: Money<C>,
	right: Money<NoInfer<C>>,
): -1 | 0 | 1 => {
	refuseCurrencyMix(left, right);
	if (left.amount === right.amount) return 0;
	return left.amount < right.amount ? -1 : 1;
};

/** Sums amounts of one currency; an empty list gives zero in that currency. */
export const sumMoney = <C extends string>(
	currency: C,
	amounts: readonly Money<NoInfer<C>>[],
): Money<C> => {
	let total = money(0, currency);
	for (const amount of amounts) total = addMoney(total, amount);
	return total;
};

/** Sums amounts per currency, in the order each currency first appears. */
export const totalsByCurrency = <C extends string>(
	amounts: readonly Money<C>[],
): ReadonlyMap<C, Money<C>> => {
	const totals = new Map<C, Money<C>>();
	for (const amount of amounts) {
		const total = totals.get(amount.currency);
		totals.set(
			amount.currency,
			total === undefined
				? money(amount.amount, amount.currency)
				: addMoney(total, amount),
		);
	}
	return totals;
};

/** Rounding for applyRatio: floor and ceil go toward minus and plus infinity; half_up rounds a half toward plus infinity; half_away_from_zero rounds a half away from zero. */
export type RatioRounding =
	| "floor"
	| "ceil"
	| "half_up"
	| "half_away_from_zero";

const roundedQuotient = (
	dividend: bigint,
	divisor: bigint,
	rounding: RatioRounding,
): bigint => {
	const quotient = dividend / divisor;
	const remainder = dividend % divisor;
	if (remainder === 0n) return quotient;
	if (rounding === "half_away_from_zero") {
		const negative = dividend < 0n;
		const magnitude = negative ? -dividend : dividend;
		const whole = magnitude / divisor;
		const rounded = 2n * (magnitude % divisor) >= divisor ? whole + 1n : whole;
		return negative ? -rounded : rounded;
	}
	const floor = dividend < 0n ? quotient - 1n : quotient;
	if (rounding === "floor") return floor;
	if (rounding === "ceil") return floor + 1n;
	const twiceRemainder = 2n * (dividend - floor * divisor);
	return twiceRemainder >= divisor ? floor + 1n : floor;
};

/** Multiplies an amount by numerator / denominator in the same currency, rounding to a whole minor unit. */
export const applyRatio = <C extends string>(
	value: Money<C>,
	numerator: number,
	denominator: number,
	rounding: RatioRounding,
): Money<C> => {
	refuseUnsafeAmount(value.amount, value.currency);
	if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
		throw new RangeError(
			`Ratio ${numerator}/${denominator} must use safe integers`,
		);
	}
	if (denominator <= 0) {
		throw new RangeError(`Ratio denominator ${denominator} must be positive`);
	}
	const scaled = roundedQuotient(
		BigInt(value.amount) * BigInt(numerator),
		BigInt(denominator),
		rounding,
	);
	return money(Number(scaled), value.currency);
};
