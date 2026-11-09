import { describe, expect, test } from "vitest";

import { KENYAN_PHONE_PATTERN, toKenyanPhoneNumber } from "../src/index.js";

describe("Kenyan M-PESA number ranges", () => {
	test("the API phone pattern refuses numbers outside the Kenyan mobile ranges", () => {
		expect({
			nairobiLandline: KENYAN_PHONE_PATTERN.test("+254202345678"),
			zeroPrefix: KENYAN_PHONE_PATTERN.test("+254012345678"),
		}).toEqual({ nairobiLandline: false, zeroPrefix: false });
	});

	test("toKenyanPhoneNumber returns null for numbers outside the Kenyan mobile ranges", () => {
		expect({
			nairobiLandline: toKenyanPhoneNumber("0202345678"),
			zeroPrefix: toKenyanPhoneNumber("0012345678"),
			allZeros: toKenyanPhoneNumber("254000000000"),
		}).toEqual({ nairobiLandline: null, zeroPrefix: null, allZeros: null });
	});
});
