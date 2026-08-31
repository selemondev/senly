import { Buffer } from "node:buffer";
import {
	createCipheriv,
	createDecipheriv,
	hkdfSync,
	randomBytes,
} from "node:crypto";

/**
 * Authenticated field-level encryption at rest (AES-256-GCM).
 *
 * Senly stores a handful of THIRD-PARTY SECRETS that it must be able to read
 * back later to act on a customer's behalf — chiefly OAuth access/refresh tokens
 * for the Discord/GitHub benefit integrations (Discord `guilds.join` needs the
 * user's own token). These are not credentials Senly can hash-and-compare; it
 * genuinely needs the plaintext at delivery time. So they are ENCRYPTED at rest:
 * a database dump alone never yields a usable token.
 *
 * Design choices, all in service of "secure by default, same tier as billing":
 *
 *  - **AES-256-GCM** — authenticated encryption. Tampering with the ciphertext,
 *    IV, or tag fails `open()` loudly (the GCM auth tag is verified on decrypt),
 *    so a mutated row can never silently decrypt to attacker-chosen bytes.
 *  - **Key separation via HKDF** — the merchant configures ONE instance secret
 *    (already required at boot for webhook signing). We never use that secret
 *    directly as an encryption key; we HKDF-derive a distinct 256-bit key with a
 *    purpose-specific `info` label, so the field-encryption key is
 *    cryptographically independent from the signing key. One secret to
 *    configure, zero key reuse.
 *  - **Per-message random IV** — a fresh 96-bit IV per `seal()` (GCM's nominal
 *    size). Encrypting the same plaintext twice yields different ciphertexts, and
 *    an IV is never reused under a given key.
 *  - **Versioned envelope** — the output is prefixed `sb1.` so the format (and,
 *    later, the key epoch) can evolve without ambiguity. `open()` rejects
 *    anything it does not recognise, and rotation can accept multiple epochs.
 *
 * Envelope: `sb1.<iv>.<tag>.<ciphertext>`, each segment base64url. The value is
 * opaque; only this module interprets it.
 */

const VERSION = "sb1";
const SEPARATOR = ".";
const IV_BYTES = 12; // 96-bit nonce — the GCM standard size.
const TAG_BYTES = 16; // 128-bit GCM authentication tag.
const KEY_BYTES = 32; // AES-256.

// HKDF context. The salt is a fixed, non-secret application constant; the info
// label binds the derived key to THIS purpose so it can never collide with a key
// derived for another purpose (e.g. a future at-rest use) from the same secret.
const HKDF_SALT = "senly:secret-box:v1";
const HKDF_INFO = "senly:field-encryption:aes-256-gcm";

const b64url = (bytes: Uint8Array): string =>
	Buffer.from(bytes).toString("base64url");

/**
 * Derive the 256-bit field-encryption key from the instance master secret.
 * Deterministic (so any process with the same secret decrypts the same data)
 * and independent from every other use of the secret.
 */
const deriveKey = (masterSecret: string): Uint8Array => {
	if (!masterSecret) {
		// Fail loud: encryption without a key would either crash later or, worse,
		// tempt a plaintext fallback. Secure-by-default means no silent downgrade.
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

/**
 * Encrypt a plaintext secret. Returns the versioned `sb1.<iv>.<tag>.<ct>`
 * envelope, safe to persist in a text column. Never returns plaintext.
 */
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

/**
 * Decrypt an `sb1` envelope produced by {@link sealSecret}. Throws if the
 * envelope is malformed, the version is unknown, or authentication fails
 * (tampered ciphertext/IV/tag, or wrong key). Callers treat a throw as "this
 * secret is unusable" — never fall back to trusting the raw stored value.
 */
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
	// GCM verifies the tag on final(); a mismatch throws here.
	const plaintext = Buffer.concat([
		decipher.update(ciphertext),
		decipher.final(),
	]);
	return plaintext.toString("utf8");
};

/** Whether a stored value is an `sb1` sealed envelope (vs a legacy/plaintext value). */
export const isSealed = (value: string | null | undefined): boolean =>
	typeof value === "string" && value.startsWith(`${VERSION}${SEPARATOR}`);
