import { Buffer } from "node:buffer";
import { createPublicKey } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import {
	getMpesaCertificate,
	PRODUCTION_CERTIFICATE,
	SANDBOX_CERTIFICATE,
} from "@/core/providers/daraja/certificates";
import {
	generateSecurityCredential,
	resolveSecurityCredential,
} from "@/core/providers/daraja/security-credential";

const originalEnvironment = { ...process.env };

afterEach(() => {
	for (const key of Object.keys(process.env)) {
		if (!(key in originalEnvironment)) delete process.env[key];
	}
	Object.assign(process.env, originalEnvironment);
});

const modulusBytes = (certificate: string): number => {
	const details = createPublicKey(certificate).asymmetricKeyDetails;
	return (details?.modulusLength ?? 0) / 8;
};

describe("generateSecurityCredential", () => {
	it("produces an RSA ciphertext exactly the certificate modulus size", () => {
		process.env.NODE_ENV = "development";
		const credential = generateSecurityCredential("initiator-pass");
		const decoded = Buffer.from(credential, "base64");
		// PKCS #1 v1.5 RSA encryption output is always one modulus block wide.
		expect(decoded.byteLength).toBe(modulusBytes(SANDBOX_CERTIFICATE));
	});

	it("emits a fresh credential each call (PKCS #1 v1.5 random padding)", () => {
		const first = generateSecurityCredential("same-password", {
			environment: "production",
		});
		const second = generateSecurityCredential("same-password", {
			environment: "production",
		});
		// Static passthrough or OAEP-with-fixed-seed would collide; real
		// PKCS #1 v1.5 encryption never does.
		expect(first).not.toBe(second);
	});

	it("rejects an empty initiator password", () => {
		expect(() => generateSecurityCredential("  ")).toThrow(
			/non-empty initiator password/,
		);
	});

	it("honors an explicit certificate override", () => {
		const credential = generateSecurityCredential("pw", {
			certificate: PRODUCTION_CERTIFICATE,
		});
		expect(Buffer.from(credential, "base64").byteLength).toBe(
			modulusBytes(PRODUCTION_CERTIFICATE),
		);
	});
});

describe("getMpesaCertificate", () => {
	it("selects the certificate for the explicit environment", () => {
		expect(getMpesaCertificate("sandbox")).toBe(SANDBOX_CERTIFICATE);
		expect(getMpesaCertificate("production")).toBe(PRODUCTION_CERTIFICATE);
	});

	it("derives sandbox from a development NODE_ENV and production otherwise", () => {
		process.env.NODE_ENV = "development";
		expect(getMpesaCertificate()).toBe(SANDBOX_CERTIFICATE);

		process.env.NODE_ENV = "production";
		expect(getMpesaCertificate()).toBe(PRODUCTION_CERTIFICATE);
	});
});

describe("resolveSecurityCredential", () => {
	it("uses an explicit pre-encrypted credential verbatim", () => {
		process.env.DARAJA_INITIATOR_PASSWORD = "pw";
		expect(resolveSecurityCredential("already-encrypted==")).toBe(
			"already-encrypted==",
		);
	});

	it("falls back to DARAJA_SECURITY_CREDENTIAL when no explicit value", () => {
		process.env.DARAJA_SECURITY_CREDENTIAL = "env-credential==";
		process.env.DARAJA_INITIATOR_PASSWORD = "pw";
		expect(resolveSecurityCredential()).toBe("env-credential==");
	});

	it("generates from DARAJA_INITIATOR_PASSWORD when no pre-encrypted credential", () => {
		delete process.env.DARAJA_SECURITY_CREDENTIAL;
		process.env.NODE_ENV = "production";
		process.env.DARAJA_INITIATOR_PASSWORD = "initiator-pass";
		const credential = resolveSecurityCredential();
		expect(credential).toBeDefined();
		expect(Buffer.from(credential as string, "base64").byteLength).toBe(
			modulusBytes(PRODUCTION_CERTIFICATE),
		);
	});

	it("returns undefined when neither credential nor password is set", () => {
		delete process.env.DARAJA_SECURITY_CREDENTIAL;
		delete process.env.DARAJA_INITIATOR_PASSWORD;
		expect(resolveSecurityCredential()).toBeUndefined();
	});
});
