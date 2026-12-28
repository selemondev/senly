import type { SenlyOptions } from "@senly/core";
import {
	CURRENCIES_2026_11_26,
	CURRENCIES_2026_12_27,
	isActiveCurrency,
} from "@senly/shared";

const versions = {
	"2026-11-26": CURRENCIES_2026_11_26,
	"2026-12-27": Object.keys(CURRENCIES_2026_12_27).filter(isActiveCurrency),
} satisfies Record<SenlyOptions["version"], readonly string[]>;

const knownVersion = (value: string): value is keyof typeof versions =>
	Object.hasOwn(versions, value);

export const billingCurrencies = (
	version: string,
	payable: readonly string[],
) => {
	const currencies: readonly string[] = knownVersion(version)
		? versions[version]
		: [];
	const defaultCurrency =
		payable.find((code) => currencies.includes(code)) ?? "";
	return { currencies, defaultCurrency };
};
