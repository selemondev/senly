import { expect, test } from "vitest";

import { meteredRemainder } from "@/core/db/adapters/internal/usage-math";
import type { DbPrice } from "@/core/types/db/schema/db";
import { exactInteger } from "@/core/utils/exact-integer";
import { partialFake } from "@/test-support/partial-fake";

test("reads exact integer database cells without rounding a fractional or unsafe value", () => {
	for (const value of [
		9007199254740991n,
		"9007199254740991.0000",
		Number.MAX_SAFE_INTEGER,
	]) {
		expect(exactInteger(value)).toBe(Number.MAX_SAFE_INTEGER);
	}
	for (const value of [
		"9007199254740991.1",
		"-9007199254740993",
		9007199254740992n,
		Number.MAX_SAFE_INTEGER + 1,
		false,
		null,
		"",
		[1],
	]) {
		expect(() => exactInteger(value)).toThrow("cannot be represented exactly");
	}
});

test("usage credits offset an exact intermediate total above the safe limit", () => {
	const price = partialFake<DbPrice>({ model: "PER_UNIT", unit_amount: 1 });
	const covered = {
		usage: Number.MAX_SAFE_INTEGER,
		amount: Number.MAX_SAFE_INTEGER,
		credited: 0,
	};
	expect(meteredRemainder(price, undefined, covered, 2, 2).amount).toBe(0);
	expect(() => meteredRemainder(price, undefined, covered, 2, 1)).toThrow(
		"cannot be represented exactly",
	);
});
