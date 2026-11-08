import { Buffer } from "node:buffer";
import {
	createCipheriv,
	createDecipheriv,
	hkdfSync,
	randomBytes,
} from "node:crypto";

const VERSION = "sb1";
const SEPARATOR = ".";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

const HKDF_SALT = "senly:secret-box:v1";
const HKDF_INFO = "senly:field-encryption:aes-256-gcm";

const b64url = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("base64url");

const deriveKey = (masterSecret: string): Uint8Array => {
	if (!masterSecret) {
		throw new Error(
			"secret-box: a non-empty instance secret is required to derive the field-encryption key",
		);
	}
	const derived = hkdfSync(
		"sha256",
		Buffer.from(masterSecret, "utf8"),
		Buffer.from(HKDF_SALT, "utf8"),
		Buffer.from(HKDF_INFO, "utf8"),
		KEY_BYTES,
	);
	return Buffer.from(derived);
};

/** Seals a plaintext value with AES-256-GCM under a key derived from the instance secret. */
export const sealSecret = (plaintext: string, masterSecret: string): string => {
	const key = deriveKey(masterSecret);
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	const ciphertext = Buffer.concat([
		cipher.update(plaintext, "utf8"),
		cipher.final(),
	]);
	const tag = cipher.getAuthTag();
	return [VERSION, b64url(iv), b64url(tag), b64url(ciphertext)].join(SEPARATOR);
};

/** Opens a value sealed by `sealSecret`; throws when the envelope is malformed or the instance secret differs. */
export const openSecret = (sealed: string, masterSecret: string): string => {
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
	const key = deriveKey(masterSecret);
	const decipher = createDecipheriv("aes-256-gcm", key, iv);
	decipher.setAuthTag(tag);
	const plaintext = Buffer.concat([
		decipher.update(ciphertext),
		decipher.final(),
	]);
	return plaintext.toString("utf8");
};

/** True when the value carries the `sealSecret` envelope prefix. */
export const isSealed = (value: string | null | undefined): boolean =>
	typeof value === "string" && value.startsWith(`${VERSION}${SEPARATOR}`);
