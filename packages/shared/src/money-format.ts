import { currencyExponent } from "./currency";
import type { Money } from "./money";

const DEFAULT_LOCALE = "en-KE";

interface LocaleFormat {
	whole: Intl.NumberFormat;
	decimal: string;
}

const localeFormats = new Map<string, LocaleFormat>();

const localeFormat = (
	locales: Intl.LocalesArgument,
	useGrouping: boolean,
): LocaleFormat => {
	const key = JSON.stringify([locales, useGrouping]);
	let format = localeFormats.get(key);
	if (format === undefined) {
		const whole = new Intl.NumberFormat(locales, {
			maximumFractionDigits: 0,
			useGrouping,
		});
		const decimal =
			new Intl.NumberFormat(locales)
				.formatToParts(1.5)
				.find((part) => part.type === "decimal")?.value ?? ".";
		format = { whole, decimal };
		localeFormats.set(key, format);
	}
	return format;
};

/** Formats money as its currency code and amount, such as `KES 1,500.00`, with the currency's minor-unit digits. */
export const formatMoney = (
	value: Money,
	locales: Intl.LocalesArgument = DEFAULT_LOCALE,
	{ useGrouping = true }: { useGrouping?: boolean } = {},
): string => {
	if (!Number.isSafeInteger(value.amount)) {
		throw new RangeError(
			`Money amount ${value.amount} ${value.currency} is not a safe integer of minor units`,
		);
	}
	const exponent = currencyExponent(value.currency);
	const { whole, decimal } = localeFormat(locales, useGrouping);
	const magnitude = BigInt(Math.abs(value.amount));
	const scale = 10n ** BigInt(exponent);
	const sign = value.amount < 0 ? "-" : "";
	const integerText = whole.format(magnitude / scale);
	const fractionText =
		exponent === 0
			? ""
			: `${decimal}${String(magnitude % scale).padStart(exponent, "0")}`;
	return `${sign}${value.currency} ${integerText}${fractionText}`;
};
