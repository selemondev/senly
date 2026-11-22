import type { Currency } from "./constants";

export const CURRENCY_EXPONENTS = {
	KES: 2,
} as const satisfies Record<`${Currency}`, number>;

export type CurrencyCode = keyof typeof CURRENCY_EXPONENTS;

const isCurrencyCode = (currency: string): currency is CurrencyCode =>
	Object.hasOwn(CURRENCY_EXPONENTS, currency);

export const currencyExponent = (currency: string): number => {
	if (!isCurrencyCode(currency)) {
		throw new RangeError(`Currency ${currency} is not in the currency table`);
	}
	return CURRENCY_EXPONENTS[currency];
};
