import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import { getCertificate } from "./certificates";
import type { Environment, InitiatorCredentials } from "./protocol/settings";

export {
	getCertificate as getDarajaCertificate,
	PRODUCTION_CERTIFICATE,
	SANDBOX_CERTIFICATE,
} from "./certificates";

export type GenerateSecurityCredentialOptions =
	| { environment: Environment; certificate?: string }
	| { certificate: string; environment?: Environment };

export const generateSecurityCredential = (
	initiatorPassword: string,
	options: GenerateSecurityCredentialOptions,
): string => {
	const password = initiatorPassword?.trim();
	if (!password) {
		throw new Error(
			"Daraja security credential generation requires a non-empty initiator password.",
		);
	}

	let certificate = options?.certificate;
	if (certificate === undefined) {
		if (!options?.environment)
			throw new TypeError("Provide a Daraja environment or certificate.");
		certificate = getCertificate(options.environment);
	}

	const encrypted = publicEncrypt(
		{ key: certificate, padding: constants.RSA_PKCS1_PADDING },
		Buffer.from(password, "utf8"),
	);

	return encrypted.toString("base64");
};

export const resolveSecurityCredential = (
	explicit: string | undefined,
	initiator: InitiatorCredentials | undefined,
	environment: Environment,
): string | undefined => {
	const preComputed = explicit?.trim() || initiator?.securityCredential?.trim();
	if (preComputed) return preComputed;

	if (initiator?.password) {
		return generateSecurityCredential(initiator.password, { environment });
	}

	return undefined;
};
