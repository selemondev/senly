import { KENYAN_PHONE_MESSAGE } from "@senly/shared";
import { describe, expect, test } from "vitest";

import { testClockPaybillSchema } from "@/core/schemas";

const paybill = (phone: string) =>
	testClockPaybillSchema.safeParse({ account: "INV-1", amount: 100, phone });

describe("testClockPaybillSchema", () => {
	test.each([
		["254708000001", "+254708000001"],
		["+254708000001", "+254708000001"],
		["0712 345 678", "+254712345678"],
	])("reads the phone %s as %s", (phone, expected) => {
		expect(paybill(phone).data?.phone).toBe(expected);
	});

	test("rejects a non-Kenyan phone with the shared message", () => {
		expect(paybill("+15551234567").error?.issues[0]?.message).toBe(
			KENYAN_PHONE_MESSAGE,
		);
	});
});
