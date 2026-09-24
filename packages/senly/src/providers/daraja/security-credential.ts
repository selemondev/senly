import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import { ENV } from "@senly/std-env";

import type { MpesaEnvironment } from "./certificates";
import { getMpesaCertificate } from "./certificates";

/**
 * M-Pesa authenticates money-out operations by decrypting a `SecurityCredential`:
 * the initiator password RSA-encrypted with the environment's certificate using
 * PKCS #1 v1.5 padding (NOT OAEP), base64-encoded. The padding is random, so
 * the output differs on every call; that is expected.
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
 * Prefers a pre-computed credential (`explicit`, then
 * `DARAJA_SECURITY_CREDENTIAL`) used verbatim, else generates one from
 * `DARAJA_INITIATOR_PASSWORD`. Returns `undefined` when neither is configured.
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
