export const CURRENCY_EXPONENTS = {
	KES: 2,
	USD: 2,
} as const;

export type Currency = keyof typeof CURRENCY_EXPONENTS;

export const Currency = {
	KES: "KES",
	USD: "USD",
} as const satisfies { [Code in Currency]: Code };

export const DEFAULT_CURRENCY: Currency = Currency.KES;

export const isCurrency = (currency: string): currency is Currency =>
	Object.hasOwn(CURRENCY_EXPONENTS, currency);

export const parseCurrency = (value: string): Currency => {
	if (!isCurrency(value)) {
		throw new RangeError(`Currency ${value} is not in the currency table`);
	}
	return value;
};

export const currencyExponent = (currency: string): number =>
	CURRENCY_EXPONENTS[parseCurrency(currency)];
