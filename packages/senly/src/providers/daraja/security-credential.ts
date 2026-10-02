import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import { ENV } from "@senly/std-env";

import type { MpesaEnvironment } from "./certificates";
import { getMpesaCertificate } from "./certificates";

// Daraja requires PKCS #1 v1.5 padding, not OAEP; the padding is random, so the output differs on every call.

export interface GenerateSecurityCredentialOptions {
	/** Defaults to the `NODE_ENV`-derived environment. */
	environment?: MpesaEnvironment;
	certificate?: string;
}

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

/** A pre-computed credential wins over generating one; `undefined` when neither is configured. */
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
