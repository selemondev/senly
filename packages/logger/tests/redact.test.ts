import { describe, expect, it } from "vitest";

import {
	ensureGlobalRegExp,
	redactLogValue,
	redactStringValue,
} from "../src/redact.js";

describe("redactStringValue", () => {
	it("masks credentials, cards, phones, and every custom pattern match", () => {
		const value = [
			"Bearer short",
			"eyJabcd.efgh.ijkl",
			"4111 1111 1111 1111",
			"+123456789012345",
			"secret secret",
		].join(" ");

		const redacted = redactStringValue(value, {
			patterns: [/secret/],
			redactPhoneNumbers: true,
		});

		expect(redacted).toContain("Bearer ***");
		expect(redacted).toContain("eyJ***.***");
		expect(redacted).toContain("****1111");
		expect(redacted).toContain("****345");
		expect(redacted.match(/\[redacted\]/g)).toHaveLength(2);
	});

	it("keeps Luhn-valid timestamps inside identifiers unmasked", () => {
		const ids = [
			"repeat:payment-status-poll:1761901931002",
			"job_1761901931002",
			"evt-1761901931002",
			"poll1761901931002",
			"1761901931002:retry",
			"1761901931002_retry",
		];

		for (const id of ids) {
			expect(redactStringValue(id)).toBe(id);
		}
	});

	it("masks card numbers in text with or without separators", () => {
		expect(redactStringValue("card 4242424242424242 declined")).toBe(
			"card ****4242 declined",
		);
		expect(redactStringValue("card 4242-4242-4242-4242")).toBe("card ****4242");
		expect(redactStringValue("pan=4242 4242 4242 4242.")).toBe("pan=****4242.");
		expect(redactStringValue("4242424242424242")).toBe("****4242");
	});

	it("adds the global flag without changing other regular expression flags", () => {
		const pattern = ensureGlobalRegExp(/secret/i);

		expect(pattern.global).toBe(true);
		expect(pattern.ignoreCase).toBe(true);
	});
});

describe("redactLogValue", () => {
	it("redacts sensitive keys without case sensitivity and keeps the input unchanged", () => {
		const input = {
			AUTHORIZATION: "Bearer abcdefghijkl",
			CustomSecret: "hidden",
			"api-key": "kebab-key",
			"customer-email": "customer@example.test",
			customer_Email: "customer@example.test",
			nested: { apiKey: "key", safe: "visible" },
			payload: { private: true },
		};

		const redacted = redactLogValue(input, {
			keys: ["customsecret"],
			redactEmails: true,
		});

		expect(redacted).toEqual({
			AUTHORIZATION: "[redacted]",
			CustomSecret: "[redacted]",
			"api-key": "[redacted]",
			"customer-email": "[redacted]",
			customer_Email: "[redacted]",
			nested: { apiKey: "[redacted]", safe: "visible" },
			payload: "[redacted]",
		});
		expect(input.nested.apiKey).toBe("key");
	});

	it("preserves object identity when no value changes", () => {
		const input = { safe: "visible", when: new Date(0) };

		expect(redactLogValue(input)).toBe(input);
		expect(redactLogValue(input.when)).toBe(input.when);
	});

	it("marks circular references instead of recursing indefinitely", () => {
		interface CircularNode {
			password: string;
			self?: CircularNode;
		}
		const input: CircularNode = { password: "secret" };
		input.self = input;

		expect(redactLogValue(input)).toEqual({
			password: "[redacted]",
			self: "[Circular]",
		});
	});

	it("redacts URL credentials, query keys, and serialization-hook output", () => {
		const url = new URL(
			"https://user:password@example.test/path?access-token=secret&safe=visible",
		);
		const serialized = {
			toJSON: () => ({ password: "secret", safe: "visible" }),
		};

		expect(redactLogValue(url)).toBe(
			"https://example.test/path?access-token=%5Bredacted%5D&safe=visible",
		);
		expect(redactLogValue(serialized)).toEqual({
			password: "[redacted]",
			safe: "visible",
		});
	});

	it("stops traversal at the configured maximum depth", () => {
		const input = { one: { two: { password: "secret" } } };

		expect(redactLogValue(input, { maxDepth: 2 })).toEqual({
			one: { two: "[MaxDepth]" },
		});
	});

	it("respects explicit redaction opt-outs", () => {
		const input = { password: "secret" };

		expect(redactLogValue(input, { enabled: false })).toBe(input);
		expect(redactStringValue("Bearer short", { enabled: false })).toBe(
			"Bearer short",
		);
		expect(
			redactLogValue("Bearer abcdefghijkl", {
				redactValuePatterns: false,
			}),
		).toBe("Bearer abcdefghijkl");
		expect(
			redactStringValue("Bearer abcdefghijkl", {
				redactValuePatterns: false,
			}),
		).toBe("Bearer abcdefghijkl");
	});
});

describe("phone masking defaults", () => {
	it("masks phone numbers in text when no settings are passed", () => {
		const masked = redactStringValue("call 0712345678");

		expect(masked).toBe("call ****678");
		expect(redactStringValue("call +254712345678")).not.toContain(
			"254712345678",
		);
	});

	it("masks phone keys in records when no settings are passed", () => {
		const masked = redactLogValue({
			phone: "0712345678",
			msisdn: "254712345678",
			note: "ring 0712345678",
			orderId: "ord_1",
		});

		expect(masked).toEqual({
			phone: "[redacted]",
			msisdn: "[redacted]",
			note: "ring ****678",
			orderId: "ord_1",
		});
	});

	it("masks phone numbers when other settings leave redactPhoneNumbers unset", () => {
		expect(redactStringValue("call 0712345678", { enabled: true })).toBe(
			"call ****678",
		);
		expect(redactLogValue({ phone: "0712345678" }, { maxDepth: 4 })).toEqual({
			phone: "[redacted]",
		});
	});

	it("keeps phone numbers and phone keys when redactPhoneNumbers is false", () => {
		const settings = { redactPhoneNumbers: false };

		expect(redactStringValue("call 0712345678", settings)).toBe(
			"call 0712345678",
		);
		expect(
			redactLogValue(
				{ phone: "0712345678", note: "ring 0712345678" },
				settings,
			),
		).toEqual({ phone: "0712345678", note: "ring 0712345678" });
	});

	it("still masks credentials and payer identifiers when phone masking is off", () => {
		const settings = { redactPhoneNumbers: false };
		const wallet = "0x52908400098527886E0F7030069857D2E4169EE7";

		expect(redactStringValue("Bearer abcdefghijkl 0712345678", settings)).toBe(
			"Bearer *** 0712345678",
		);
		expect(
			redactLogValue(
				{
					password: "x",
					phone: "0712345678",
					payer_identifier: wallet,
					payerIdentifier: wallet,
					recipient_identifier: wallet,
					recipientIdentifier: wallet,
					payer_address: wallet,
					payerAddress: wallet,
				},
				settings,
			),
		).toEqual({
			password: "[redacted]",
			phone: "0712345678",
			payer_identifier: "[redacted]",
			payerIdentifier: "[redacted]",
			recipient_identifier: "[redacted]",
			recipientIdentifier: "[redacted]",
			payer_address: "[redacted]",
			payerAddress: "[redacted]",
		});
	});
});

describe("Kenyan mobile numbers inside log strings", () => {
	const subscribers = [
		"712345678",
		"110345678",
		"115345678",
		"140345678",
		"146345678",
	];
	const forms = [
		(subscriber: string) => `0${subscriber}`,
		(subscriber: string) => `254${subscriber}`,
		(subscriber: string) => `+254${subscriber}`,
	];

	it.each(
		subscribers.flatMap((subscriber) => forms.map((form) => form(subscriber))),
	)("masks %s so no 9-digit subscriber number survives", (phone) => {
		const redacted = redactStringValue(`STK push to ${phone} sent`, {
			redactPhoneNumbers: true,
		});

		expect(redacted).toBe(`STK push to ****${phone.slice(-3)} sent`);
		expect(redacted).not.toMatch(/\d{9}/);
	});
});
