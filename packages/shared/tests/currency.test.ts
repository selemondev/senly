import { expect, test } from "vitest";

import {
	Currency,
	CURRENCY_EXPONENTS,
	currencyExponent,
	defineCurrencyRevision,
	isCurrency,
	parseCurrency,
} from "../src/currency";

test("every listed currency has one canonical code and numeric minor-unit precision", () => {
	const precision = new Map<number, number>();
	for (const code of Object.values(Currency)) {
		expect(code).toMatch(/^[A-Z]{3}$/);
		expect(Currency[code]).toBe(code);
		expect(parseCurrency(code)).toBe(code);
		const exponent = currencyExponent(code);
		precision.set(exponent, (precision.get(exponent) ?? 0) + 1);
	}
	expect(Object.fromEntries(precision)).toEqual({ 0: 17, 2: 139, 3: 7, 4: 2 });
	expect(Object.isFrozen(Currency)).toBe(true);
	expect(Object.isFrozen(CURRENCY_EXPONENTS)).toBe(true);
});

test("rejects non-currency codes and ISO entries without defined minor units", () => {
	for (const code of [
		"",
		"usd",
		"USD ",
		"XYZ",
		"XXX",
		"XAU",
		"XDR",
		"XTS",
		"USDC",
		"toString",
		"__proto__",
	]) {
		expect(isCurrency(code)).toBe(false);
		expect(() => currencyExponent(code)).toThrow(RangeError);
	}
});

test("retirement keeps historical amounts readable and blocks new sales", () => {
	const revision = defineCurrencyRevision(
		{ HRK: 2, JPY: 0 },
		{ JPY: 0, KWD: 3 },
	);
	expect(revision.known.HRK).toBe(2);
	expect(revision.isActive("HRK")).toBe(false);
	expect(revision.isActive("KWD")).toBe(true);
	expect(
		revision.mismatch([
			{ code: "HRK", exponent: 2, active: 0 },
			{ code: "JPY", exponent: 0, active: 1 },
			{ code: "KWD", exponent: 3, active: 1 },
		]),
	).toBeUndefined();
	expect(
		revision.mismatch([{ code: "HRK", exponent: 2, active: 1 }]),
	).toContain("HRK");
	// @ts-expect-error A new release cannot reinterpret existing minor units.
	expect(() => defineCurrencyRevision({ KWD: 3 }, { KWD: 2 })).toThrow(
		/historical precision/,
	);
});
