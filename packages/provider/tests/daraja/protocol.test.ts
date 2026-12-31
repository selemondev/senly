import { expect, test } from "vitest";

import {
	comparePhones,
	generatePassword,
	isAllowedDarajaCallbackIp,
	normalizePhoneNumber,
	normalizeShortCode,
	resolveC2BUrls,
	resolveReversalUrls,
	resolveTransactionStatusUrls,
	tryNormalizeShortCode,
} from "../../src/daraja/api/protocol";

test("an STK password preserves the leading zeros in a short code", () => {
	const businessShortCode = normalizeShortCode(" 00123 ");
	expect(
		generatePassword({ businessShortCode, passKey: "test" }, "20260203040506"),
	).toBe("MDAxMjN0ZXN0MjAyNjAyMDMwNDA1MDY=");
	expect(tryNormalizeShortCode(1234)).toBeNull();
	expect(() => normalizeShortCode("1234567890")).toThrow(/short code/);
});

test("a masked payer needs three matching subscriber digits", () => {
	const payer = normalizePhoneNumber("0110 123 456");
	expect(comparePhones("2541*******6", payer)).toBe("unknown");
	expect(comparePhones("2541******56", payer)).toBe("match");
	expect(comparePhones("2541******57", payer)).toBe("mismatch");
});

test("an extra IPv4 callback source only applies to the configured merchant", () => {
	const mapped = "::ffff:c000:201";
	expect(isAllowedDarajaCallbackIp(mapped, ["192.0.2.1"])).toBe(true);
	expect(isAllowedDarajaCallbackIp(mapped)).toBe(false);
});

test("the missing C2B URL uses the base path and the explicit URL keeps its query", () => {
	expect(
		resolveC2BUrls("https://merchant.test/pay", {
			validation_url: "https://hooks.test/check?merchant=4",
		}),
	).toEqual({
		confirmation_url:
			"https://merchant.test/pay/providers/daraja/c2b/confirmation",
		validation_url: "https://hooks.test/check?merchant=4",
	});
});

test("explicit callback URLs work without a base and a missing timeout URL fails", () => {
	expect(
		resolveReversalUrls(undefined, {
			result_url: "https://hooks.test/result",
			timeout_url: "https://hooks.test/timeout",
		}),
	).toEqual({
		result_url: "https://hooks.test/result",
		timeout_url: "https://hooks.test/timeout",
	});
	expect(() =>
		resolveTransactionStatusUrls(undefined, {
			result_url: "https://hooks.test/result",
		}),
	).toThrow(/payment_intents\/callback/);
});
