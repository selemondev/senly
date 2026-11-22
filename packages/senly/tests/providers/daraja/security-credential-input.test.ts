import { Buffer } from "node:buffer";
import {
	constants,
	generateKeyPairSync,
	privateDecrypt,
	type KeyObject,
} from "node:crypto";

import { describe, expect, it } from "vitest";

import { generateSecurityCredential } from "@/core/providers/daraja/security-credential";

const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const certificate = keyPair.publicKey
	.export({ type: "spki", format: "pem" })
	.toString();

const decrypt = (
	credential: string,
	padding: number,
	key: KeyObject = keyPair.privateKey,
) => privateDecrypt({ key, padding }, Buffer.from(credential, "base64"));

// Trade-off: Bun refuses RSA_PKCS1_PADDING for private decryption, so the test removes the PKCS #1 v1.5 block by hand.
const decryptPkcs1 = (credential: string) => {
	const block = decrypt(credential, constants.RSA_NO_PADDING);
	expect([block[0], block[1]]).toEqual([0x00, 0x02]);
	const separator = block.indexOf(0x00, 2);
	expect(separator).toBeGreaterThanOrEqual(10);
	return block.subarray(separator + 1);
};

describe("the input of the security credential", () => {
	const password = "Safaricom999!*!";

	it("encrypts the plain initiator password as UTF-8 bytes", () => {
		const credential = generateSecurityCredential(password, { certificate });

		expect(decryptPkcs1(credential).equals(Buffer.from(password, "utf8"))).toBe(
			true,
		);
	});

	it("does not encrypt the base64 form of the password", () => {
		const credential = generateSecurityCredential(password, { certificate });

		expect(decryptPkcs1(credential).toString()).not.toBe(
			Buffer.from(password, "utf8").toString("base64"),
		);
	});

	it("uses PKCS #1 v1.5 padding and refuses to decrypt as OAEP", () => {
		const credential = generateSecurityCredential(password, { certificate });

		expect(() =>
			decrypt(credential, constants.RSA_PKCS1_OAEP_PADDING),
		).toThrow();
	});

	it("encodes the ciphertext as standard base64 without line breaks", () => {
		const credential = generateSecurityCredential(password, { certificate });

		expect(credential).toMatch(/^[A-Za-z0-9+/]+=*$/);
		expect(Buffer.from(credential, "base64").toString("base64")).toBe(
			credential,
		);
	});

	it("trims surrounding whitespace before encrypting", () => {
		const credential = generateSecurityCredential(`  ${password}\n`, {
			certificate,
		});

		expect(decryptPkcs1(credential).toString("utf8")).toBe(password);
	});

	it("encrypts a non-ASCII password as its UTF-8 bytes", () => {
		const unicode = "pässwörd-ß";
		const credential = generateSecurityCredential(unicode, { certificate });

		expect(decryptPkcs1(credential).equals(Buffer.from(unicode, "utf8"))).toBe(
			true,
		);
	});
});
