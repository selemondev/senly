import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { deriveInstanceKey, type InstanceKeyPurpose } from "./instance-key";

const VERSION = "sb1";
const SEPARATOR = ".";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const b64url = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("base64url");

export const sealSecret = (
	plaintext: string,
	masterSecret: string,
	purpose: InstanceKeyPurpose = "field-encryption",
): string => {
	const key = deriveInstanceKey(masterSecret, purpose);
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	return [VERSION, b64url(iv), b64url(tag), b64url(ciphertext)].join(SEPARATOR);
};

export const openSecret = (
	sealed: string,
	masterSecret: string,
	purpose: InstanceKeyPurpose = "field-encryption",
): string => {
	const parts = sealed.split(SEPARATOR);
	if (parts.length !== 4 || parts[0] !== VERSION) {
		throw new Error("secret-box: unrecognised or malformed sealed envelope");
	}
	const [, ivPart, tagPart, ctPart] = parts;
	if (ivPart === undefined || tagPart === undefined || ctPart === undefined) {
		throw new Error("secret-box: unrecognised or malformed sealed envelope");
	}
	const iv = Buffer.from(ivPart, "base64url");
	const tag = Buffer.from(tagPart, "base64url");
	const ciphertext = Buffer.from(ctPart, "base64url");
	if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
		throw new Error("secret-box: sealed envelope has invalid IV or tag length");
	}
	const key = deriveInstanceKey(masterSecret, purpose);
	const decipher = createDecipheriv("aes-256-gcm", key, iv);
	decipher.setAuthTag(tag);
	const plaintext = Buffer.concat([
		decipher.update(ciphertext),
		decipher.final(),
	]);
	return plaintext.toString("utf8");
};

export const isSealed = (value: string | null | undefined): boolean =>
	typeof value === "string" && value.startsWith(`${VERSION}${SEPARATOR}`);
