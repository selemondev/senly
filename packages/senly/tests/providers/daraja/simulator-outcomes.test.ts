import { ApiError } from "@senly/errors";
import { daraja } from "@senly/provider/daraja";
import { normalizePhoneNumber } from "@senly/provider/daraja/protocol";
import { describe, expect, it } from "vitest";
const simulation = daraja().methods.mpesa!.simulation!;
it.each([
	["254708000001", "success", null],
	["254708000002", "insufficient_funds", "1"],
	["254708000003", "no_response", "1037"],
	["254708000004", "cancelled", "1032"],
	["254708000005", "wrong_pin", "2001"],
	["254712345678", "success", null],
] as const)(
	"maps %s to %s and the corresponding result code",
	(phone, outcome, code) => {
		for (const number of [phone, "+" + phone])
			expect(simulation.outcome!(number)).toBe(outcome);
		if (outcome !== "success") expect(simulation.failures[outcome]).toBe(code);
	},
);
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
