import { afterEach, describe, expect, it, vi } from "vitest";

import { ENV, getEnvVar } from "../src/env.js";
import { SenlyEnvEncryptedError } from "../src/errors.js";

afterEach(() => {
	vi.unstubAllEnvs();
});

const refusalOf = (read: () => string | undefined): SenlyEnvEncryptedError => {
	try {
		read();
	} catch (error) {
		if (error instanceof SenlyEnvEncryptedError) return error;
		throw error;
	}
	throw new Error("expected SenlyEnvEncryptedError");
};

const printed = (error: SenlyEnvEncryptedError) =>
	[
		error.message,
		String(error),
		error.stack ?? "",
		JSON.stringify(error),
		JSON.stringify({ ...error }),
	].join("\n");

describe("getEnvVar refusal", () => {
	it.each([
		[
			"encrypted",
			"encrypted:BDqDBibm4wsYqMpCjTQ6BsDHmMadg9K3dAt+Z9HPMfLEIRVz50hmLXPXRuDBXaJi",
			"dotenvx run -- <command>",
		],
		[
			"secret_reference",
			"op://acme-billing/senly/webhook-secret",
			"op run -- <command>",
		],
		[
			"secret_reference",
			"bw://acme-billing/senly-webhook-secret",
			"bws run -- <command>",
		],
	])(
		"refuses a %s value and names the variable without the value",
		(reason, value, fix) => {
			vi.stubEnv("SENLY_WEBHOOK_SECRET", value);

			const error = refusalOf(() => getEnvVar("SENLY_WEBHOOK_SECRET"));

			expect(error.code).toBe("SENLY_ENV_ENCRYPTED");
			expect(error.variable).toBe("SENLY_WEBHOOK_SECRET");
			expect(error.reason).toBe(reason);
			expect(error.message).toContain("SENLY_WEBHOOK_SECRET");
			expect(error.message).toContain(fix);
			expect(printed(error)).not.toContain(value);
		},
	);

	it("refuses an encrypted value read through a fallback and through ENV", () => {
		const value = "encrypted:BEvgV7mN0cZ1k2kq3XwJ9a";
		vi.stubEnv("SENLY_WEBHOOK_SECRET", value);

		expect(() => getEnvVar("SENLY_WEBHOOK_SECRET", "fallback")).toThrow(
			SenlyEnvEncryptedError,
		);
		expect(() => ENV.SENLY_WEBHOOK_SECRET).toThrow(SenlyEnvEncryptedError);
	});

	it.each(["DOTENV_PRIVATE_KEY", "DOTENV_PRIVATE_KEY_PRODUCTION"])(
		"refuses the %s name without printing its value",
		(name) => {
			const value =
				"81dac4d2c42e67a2c6542d3b943a4674a05c4be5e7e5a40a689be7a3bd49a07e";
			vi.stubEnv(name, value);

			const error = refusalOf(() => getEnvVar(name));

			expect(error.variable).toBe(name);
			expect(error.reason).toBe("private_key");
			expect(error.message).toContain(name);
			expect(printed(error)).not.toContain(value);
		},
	);

	it("refuses a DOTENV_PRIVATE_KEY name even when it is unset", () => {
		vi.stubEnv("DOTENV_PRIVATE_KEY_CI", undefined);

		expect(() => getEnvVar("DOTENV_PRIVATE_KEY_CI")).toThrow(
			SenlyEnvEncryptedError,
		);
	});

	it.each([
		"5f0c2a9e7b1d4c3a8e6f9b2d1c0a7e4f",
		"https://op.example.test/encrypted:value",
		"",
	])("returns the plain value %j unchanged", (value) => {
		vi.stubEnv("SENLY_WEBHOOK_SECRET", value);

		expect(getEnvVar("SENLY_WEBHOOK_SECRET")).toBe(value);
	});
});
