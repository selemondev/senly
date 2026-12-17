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

	test("the +254 7XX and +254 10X to 14X ranges are accepted", () => {
		expect({
			pattern: ["+254712345678", "+254110123456", "+254140123456"].map(
				(phone) => KENYAN_PHONE_PATTERN.test(phone),
			),
			converted: [
				toKenyanPhoneNumber("0712345678"),
				toKenyanPhoneNumber("0110123456"),
				toKenyanPhoneNumber("0140123456"),
				toKenyanPhoneNumber("254 110 123456"),
			],
		}).toEqual({
			pattern: [true, true, true],
			converted: [
				"+254712345678",
				"+254110123456",
				"+254140123456",
				"+254110123456",
			],
		});
	});

	test("+254 0 prefixes and the 15X to 19X ranges are refused", () => {
		expect({
			pattern: ["+2540123456789", "+254150123456", "+254190123456"].map(
				(phone) => KENYAN_PHONE_PATTERN.test(phone),
			),
			converted: [
				toKenyanPhoneNumber("+254012345678"),
				toKenyanPhoneNumber("0150123456"),
			],
		}).toEqual({ pattern: [false, false, false], converted: [null, null] });
	});
});
