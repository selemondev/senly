import { ApiError } from "@senly/errors";
import { describe, expect, it } from "vitest";

import { decideOutcome } from "@/core/providers/daraja/simulator";
import { normalizePhoneNumber } from "@/core/providers/daraja/utils";

describe("simulator outcome choice", () => {
	it.each([
		["254708000001", null, "success"],
		["254708000002", null, "insufficient_funds"],
		["254708000003", null, "no_response"],
		["254708000004", null, "cancelled"],
		["254708000005", null, "wrong_pin"],
		["254712345678", null, "success"],
		["254708000001", "insufficient_funds", "insufficient_funds"],
	] as const)(
		"phone %s with queued %s decides %s",
		(phone, queued, expected) => {
			expect(decideOutcome({ phone, queued })).toBe(expected);
		},
	);
});

describe("Daraja phone validation", () => {
	it("reports a malformed number as invalid_phone_number, not the wrong-PIN code", () => {
		let thrown: unknown;
		try {
			normalizePhoneNumber("0712");
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(ApiError);
		expect(thrown).toMatchObject({ errorCode: "invalid_phone_number" });
	});
});
