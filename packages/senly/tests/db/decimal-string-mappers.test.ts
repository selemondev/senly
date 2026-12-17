import { describe, expect, it } from "vitest";

import {
	integerDecimal,
	integerDecimalString,
} from "@/core/db/adapters/internal/adapter-shared";

const NOT_STRINGS = [
	["number", 150_000],
	["bigint", 150_000n],
	["null", null],
] as const;

const DIGITS_38 = "99999999999999999999999999999999999999";

describe("decimal(38, 0) mappers", () => {
	it.each(NOT_STRINGS)(
		"refuse a receipt asset_amount that arrives as %s",
		(kind, value) => {
			expect(() =>
				integerDecimalString("payment_receipts", "asset_amount", value),
			).toThrow(`payment_receipts.asset_amount arrived as ${kind};`);
		},
	);

	it.each(NOT_STRINGS)(
		"refuse a watch cursor order that arrives as %s",
		(kind, value) => {
			expect(() =>
				integerDecimal("provider_watch_cursors", "position_order", value),
			).toThrow(`provider_watch_cursors.position_order arrived as ${kind};`);
		},
	);

	it("keep a 38-digit value exact", () => {
		expect(
			integerDecimalString("payment_receipts", "asset_amount", DIGITS_38),
		).toBe(DIGITS_38);
		expect(
			integerDecimal("provider_watch_cursors", "position_order", DIGITS_38),
		).toBe(BigInt(DIGITS_38));
	});
});
