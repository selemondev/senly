import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import { ENV } from "@senly/std-env";

import type { MpesaEnvironment } from "./certificates";
import { getMpesaCertificate } from "./certificates";

/**
 * Daraja `SecurityCredential` generation.
 *
 * M-Pesa Core authenticates money-out operations (Reversal, B2C/B2B,
 * Transaction Status, Account Balance) by decrypting a `SecurityCredential`
 * with its private key. The credential is produced by encrypting the plaintext
 * initiator password with M-Pesa's public X509 certificate:
 *
 *   1. Take the unencrypted initiator password as bytes.
 *   2. RSA-encrypt those bytes with the environment's public certificate using
 *      PKCS #1 v1.5 padding (NOT OAEP).
 *   3. Base64-encode the ciphertext.
 *
 * PKCS #1 v1.5 padding embeds fresh random bytes on every call, so the output
 * differs each time even for the same password — this is expected and correct;
 * M-Pesa decrypts each credential independently.
 *
 * The certificate MUST match the target environment (sandbox vs production);
 * selection is derived from `NODE_ENV` by default (see
 * `certificates/resolveMpesaEnvironment`), kept in lockstep with the API
 * base-URL choice, and can be overridden per call.
 */

export interface GenerateSecurityCredentialOptions {
	/** Override the auto-selected (`NODE_ENV`-derived) environment certificate. */
	environment?: MpesaEnvironment;
	/** Override the certificate PEM directly (e.g. for a rotated certificate). */
	certificate?: string;
}

/**
 * Encrypt an initiator password into a Daraja `SecurityCredential` (base64).
 *
 * @throws if `initiatorPassword` is empty.
 */
export const generateSecurityCredential = (
	initiatorPassword: string,
	options?: GenerateSecurityCredentialOptions,
): string => {
	const password = initiatorPassword?.trim();
	if (!password) {
		throw new Error(
			"Daraja security credential generation requires a non-empty initiator password.",
		);
	}

	const certificate =
		options?.certificate ?? getMpesaCertificate(options?.environment);

	const encrypted = publicEncrypt(
		{ key: certificate, padding: constants.RSA_PKCS1_PADDING },
		Buffer.from(password, "utf8"),
	);

	return encrypted.toString("base64");
};

/**
 * Resolve the `SecurityCredential` to send with a money-out request.
 *
 * Precedence:
 *   1. An explicit, already-encrypted credential (`explicit` arg, then
 *      `DARAJA_SECURITY_CREDENTIAL`) is used verbatim — an escape hatch for
 *      operators who pre-compute the credential out of band.
 *   2. Otherwise it is generated on demand from `DARAJA_INITIATOR_PASSWORD`
 *      against the environment's certificate.
 *
 * Returns `undefined` when neither a credential nor an initiator password is
 * configured (the caller reports the misconfiguration).
 */
export const resolveSecurityCredential = (
	explicit?: string,
): string | undefined => {
	const preComputed =
		explicit?.trim() || ENV.DARAJA_SECURITY_CREDENTIAL?.trim();
	if (preComputed) return preComputed;

	const initiatorPassword = ENV.DARAJA_INITIATOR_PASSWORD?.trim();
	if (initiatorPassword) return generateSecurityCredential(initiatorPassword);

	return undefined;
};
