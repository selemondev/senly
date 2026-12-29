import { currencyExponent, money } from "@senly/shared";

import type { PaymentMoney } from "../contract";

export function decimalAmount(value: PaymentMoney) {
	const places = currencyExponent(value.currency);
	const digits = String(value.amount).padStart(places + 1, "0");
	return places
		? digits.slice(0, -places) + "." + digits.slice(-places)
		: digits;
}

export function readMoney(value: string, unit: PaymentMoney["currency"]) {
	const places = currencyExponent(unit);
	const [whole, fraction = ""] = value.split(".");
	if (!whole || /[1-9]/.test(fraction.slice(places))) return;
	const amount = Number(whole + fraction.slice(0, places).padEnd(places, "0"));
	return Number.isSafeInteger(amount) ? money(amount, unit) : undefined;
}

export function matchesAmount(expected: PaymentMoney, value: string) {
	return readMoney(value, expected.currency)?.amount === expected.amount;
}
