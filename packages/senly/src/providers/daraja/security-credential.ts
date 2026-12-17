import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import type { DarajaEnvironment } from "./certificates";
import { getDarajaCertificate } from "./certificates";
import type { DarajaInitiator } from "./settings";

export interface GenerateSecurityCredentialOptions {
	environment?: DarajaEnvironment;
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
		options?.certificate ?? getDarajaCertificate(options?.environment);

	const encrypted = publicEncrypt(
		{ key: certificate, padding: constants.RSA_PKCS1_PADDING },
		Buffer.from(password, "utf8"),
	);

	return encrypted.toString("base64");
};

export const resolveSecurityCredential = (
	explicit: string | undefined,
	initiator: DarajaInitiator | undefined,
	environment: DarajaEnvironment,
): string | undefined => {
	const preComputed = explicit?.trim() || initiator?.securityCredential;
	if (preComputed) return preComputed;

	if (initiator?.password) {
		return generateSecurityCredential(initiator.password, { environment });
	}

	return undefined;
};
