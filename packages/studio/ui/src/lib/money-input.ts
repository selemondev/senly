import {
	currencyExponent,
	formatMoney,
	isActiveCurrency,
	isCurrency,
} from "@senly/shared";
import type { Currency } from "@senly/shared";

export const CURRENCY_REQUIRED = "Choose a currency";
export const INTEGER_MAX = 2_147_483_647;

const MAJOR_UNITS = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/u;

export const toMinorUnits = (text: string, currency: string): number | null => {
	if (!isCurrency(currency)) return null;
	const match = MAJOR_UNITS.exec(text.trim());
	if (match === null) return null;
	const digits = currencyExponent(currency);
	const fraction = match[2] ?? "";
	if (fraction.length > digits) return null;
	const whole = match[1]!.replaceAll(",", "");
	const minor = Number(whole + fraction.padEnd(digits, "0"));
	return Number.isSafeInteger(minor) ? minor : null;
};

const decimalText = (
	amount: number,
	currency: string,
	useGrouping: boolean,
): string =>
	isCurrency(currency)
		? formatMoney({ amount, currency }, "en-US", { useGrouping }).replace(
				`${currency} `,
				"",
			)
		: "";

export const majorText = (minor: number, currency: string): string =>
	decimalText(minor, currency, false).replace(/\.0+$/u, "");

export const amountExample = (whole: number, currency: string): string =>
	isCurrency(currency)
		? decimalText(whole * 10 ** currencyExponent(currency), currency, true)
		: "";

export const amountLimit = (currency: string, maximum = INTEGER_MAX): string =>
	decimalText(maximum, currency, true);

export const amountTooLarge = (
	currency: string,
	maximum = INTEGER_MAX,
): string =>
	isCurrency(currency)
		? `Enter an amount up to ${amountLimit(currency, maximum)}`
		: CURRENCY_REQUIRED;

const precision = [
	"",
	"one decimal",
	"two decimals",
	"three decimals",
	"four decimals",
];

export const positiveAmountFormat = (currency: string): string => {
	if (!isCurrency(currency)) return CURRENCY_REQUIRED;
	const digits = currencyExponent(currency);
	return digits === 0
		? "Enter a whole amount above 0"
		: `Enter an amount above 0 with at most ${precision[digits]}`;
};

export const amountFormat = (currency: string): string => {
	if (!isCurrency(currency)) return CURRENCY_REQUIRED;
	const digits = currencyExponent(currency);
	if (digits === 0) return "Enter a whole amount, like 1,500";
	return `Enter an amount with at most ${precision[digits]}, like 1,500.${"5".padEnd(digits, "0")}`;
};

export const validatePositiveAmount = (
	text: string,
	currency: string,
	maximum: number,
):
	| { state: "invalid"; errors: { currency?: string; amount?: string } }
	| { state: "ready"; currency: Currency; amount: number } => {
	const code = currency.trim().toUpperCase();
	const validCurrency = isCurrency(code) && isActiveCurrency(code);
	const input = text.trim();
	if (!validCurrency || input === "") {
		return {
			state: "invalid",
			errors: {
				...(!validCurrency && { currency: CURRENCY_REQUIRED }),
				...(input === "" && { amount: "Enter an amount" }),
			},
		};
	}
	const amount = toMinorUnits(input, code);
	if (input.startsWith("-") || amount === 0) {
		return { state: "invalid", errors: { amount: "Enter an amount above 0" } };
	}
	if (amount === null) {
		return { state: "invalid", errors: { amount: amountFormat(code) } };
	}
	if (amount > maximum) {
		return {
			state: "invalid",
			errors: { amount: amountTooLarge(code, maximum) },
		};
	}
	return { state: "ready", currency: code, amount };
};
