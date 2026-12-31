import { Buffer } from "node:buffer";
import { createPublicKey } from "node:crypto";

import {
	generateSecurityCredential,
	getDarajaCertificate,
	PRODUCTION_CERTIFICATE,
	resolveSecurityCredential,
	SANDBOX_CERTIFICATE,
} from "@senly/provider/daraja/credentials";
import type { DarajaInitiator } from "@senly/provider/daraja/protocol";
import { describe, expect, it } from "vitest";

const modulusBytes = (certificate: string): number => {
	const details = createPublicKey(certificate).asymmetricKeyDetails;
	return (details?.modulusLength ?? 0) / 8;
};

describe("generateSecurityCredential", () => {
	it("produces an RSA ciphertext exactly the certificate modulus size", () => {
		const credential = generateSecurityCredential("initiator-pass", {
			environment: "sandbox",
		});
		const decoded = Buffer.from(credential, "base64");
		expect(decoded.byteLength).toBe(modulusBytes(SANDBOX_CERTIFICATE));
	});

	it("emits a fresh credential each call (PKCS #1 v1.5 random padding)", () => {
		const first = generateSecurityCredential("same-password", {
			environment: "production",
		});
		const second = generateSecurityCredential("same-password", {
			environment: "production",
		});
		expect(first).not.toBe(second);
	});

	it("rejects an empty initiator password", () => {
		expect(() =>
			generateSecurityCredential("  ", {
				environment: "sandbox",
			}),
		).toThrow(/non-empty initiator password/);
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
		expect(getDarajaCertificate("sandbox")).toBe(SANDBOX_CERTIFICATE);
		expect(getDarajaCertificate("production")).toBe(PRODUCTION_CERTIFICATE);
	});

	it("requires an explicit environment outside the configured provider", () => {
		expect(() => {
			// @ts-expect-error JavaScript callers must also provide an environment or certificate.
			generateSecurityCredential("password", {});
		}).toThrow("environment or certificate");
	});
});

describe("resolveSecurityCredential", () => {
	const initiator = (
		securityCredential: string | undefined,
		password: string | undefined,
	): DarajaInitiator => ({ name: "testapi", securityCredential, password });

	it("uses an explicit pre-encrypted credential verbatim", () => {
		expect(
			resolveSecurityCredential(
				"already-encrypted==",
				initiator(undefined, "pw"),
				"production",
			),
		).toBe("already-encrypted==");
	});

	it("falls back to the initiator's security credential when no explicit value", () => {
		expect(
			resolveSecurityCredential(
				undefined,
				initiator("env-credential==", "pw"),
				"production",
			),
		).toBe("env-credential==");
	});

	it("generates from the initiator password when no pre-encrypted credential", () => {
		const credential = resolveSecurityCredential(
			undefined,
			initiator(undefined, "initiator-pass"),
			"production",
		);
		expect(credential).toBeDefined();
		if (credential === undefined) throw new Error("Expected credential");
		expect(Buffer.from(credential, "base64").byteLength).toBe(
			modulusBytes(PRODUCTION_CERTIFICATE),
		);
	});

	it("returns undefined when neither credential nor password is set", () => {
		expect(
			resolveSecurityCredential(
				undefined,
				initiator(undefined, undefined),
				"production",
			),
		).toBeUndefined();
	});
});
