import { describe, expect, it } from "vitest";

import { formatMoney, money } from "../src/index.js";

describe("formatMoney", () => {
	it("prints the code and the grouped amount with the currency's minor digits", () => {
		expect(formatMoney(money(150_000, "KES"))).toBe("KES 1,500.00");
		expect(formatMoney(money(2_500_000_000, "KES"))).toBe("KES 25,000,000.00");
		expect(formatMoney(money(5, "KES"))).toBe("KES 0.05");
		expect(formatMoney(money(0, "KES"))).toBe("KES 0.00");
		expect(formatMoney(money(-8_000, "KES"))).toBe("-KES 80.00");
	});

	it("keeps every digit of the largest safe amount", () => {
		expect(formatMoney(money(Number.MAX_SAFE_INTEGER, "KES"))).toBe(
			"KES 90,071,992,547,409.91",
		);
	});

	it("uses the separators of the requested locale", () => {
		expect(formatMoney(money(150_050, "KES"), "de-DE")).toBe("KES 1.500,50");
	});

	it("refuses a currency missing from the currency table", () => {
		expect(() => formatMoney({ amount: 100, currency: "XYZ" })).toThrow(
			RangeError,
		);
	});
});

it("uses the ISO minor units, including currencies whose display defaults differ", () => {
	expect(formatMoney(money(12345, "JPY"))).toBe("JPY 12,345");
	expect(formatMoney(money(12345, "NGN"))).toBe("NGN 123.45");
	expect(formatMoney(money(12345, "IQD"))).toBe("IQD 12.345");
	expect(formatMoney(money(12345, "CLF"))).toBe("CLF 1.2345");
	expect(
		formatMoney(money(-1234500, "KWD"), "en-KE", { useGrouping: false }),
	).toBe("-KWD 1234.500");
	expect(formatMoney(money(-1234500, "KWD"))).toBe("-KWD 1,234.500");
});
