import { describe, expect, it } from "vitest";

import {
	redactLogValue,
	redactStringValue,
	registerSecretValues,
} from "../src/redact.js";

describe("registerSecretValues", () => {
	it("prints a registered secret in a log string as [redacted]", () => {
		registerSecretValues(["wh-instance-secret-71"]);

		expect(redactStringValue("signing with wh-instance-secret-71 failed")).toBe(
			"signing with [redacted] failed",
		);
	});

	it("prints a registered secret in an error message and stack as [redacted]", () => {
		registerSecretValues(["DarajaPassKey9031"]);
		const error = new Error("pass key DarajaPassKey9031 rejected");

		const redacted = redactLogValue(error);

		expect(redacted).toMatchObject({
			message: "pass key [redacted] rejected",
			stack: expect.stringContaining("Error: pass key [redacted] rejected"),
		});
		expect(JSON.stringify(redacted)).not.toContain("DarajaPassKey9031");
	});

	it("prints a registered secret in an error cause and details as [redacted]", () => {
		registerSecretValues(["ProviderCredential4410"]);
		const error = Object.assign(
			new Error("charge failed", {
				cause: new Error("token ProviderCredential4410 expired"),
			}),
			{ details: { request: "sent ProviderCredential4410" } },
		);

		expect(JSON.stringify(redactLogValue(error))).not.toContain(
			"ProviderCredential4410",
		);
	});

	it("leaves values under 8 characters untouched", () => {
		registerSecretValues(["short77", undefined, null]);

		expect(redactStringValue("token short77 kept")).toBe("token short77 kept");
	});

	it("replaces a registered connection URL with its origin and masks its password", () => {
		registerSecretValues([
			"postgres://senly:pg-password-4417@db.internal:5432/senly",
		]);

		expect(
			redactStringValue(
				"connect postgres://senly:pg-password-4417@db.internal:5432/senly failed",
			),
		).toBe("connect postgres://db.internal:5432 failed");
		expect(redactStringValue("auth pg-password-4417 refused")).toBe(
			"auth [redacted] refused",
		);
	});

	it("keeps registered secrets out of output when value patterns are off", () => {
		registerSecretValues(["consumer-secret-5520"]);

		expect(
			redactStringValue("secret consumer-secret-5520", {
				redactValuePatterns: false,
			}),
		).toBe("secret [redacted]");
	});

	it("redacts a value registered with a trailing newline", () => {
		registerSecretValues(["NewlinePassKey5521\n"]);

		expect(redactStringValue("key NewlinePassKey5521 sent")).toBe(
			"key [redacted] sent",
		);
	});

	it("keeps words that equal a loopback URL password unchanged", () => {
		registerSecretValues(["postgres://postgres:postgres@localhost:5432/senly"]);

		expect(redactStringValue('dialect: "postgresql"')).toBe(
			'dialect: "postgresql"',
		);
	});
});
