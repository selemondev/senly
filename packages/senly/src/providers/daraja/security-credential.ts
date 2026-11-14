import { Buffer } from "node:buffer";
import { constants, publicEncrypt } from "node:crypto";

import { type DarajaApp, darajaCredentialSources } from "./apps";
import type { MpesaEnvironment } from "./certificates";
import { getMpesaCertificate } from "./certificates";

export interface GenerateSecurityCredentialOptions {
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

export const resolveSecurityCredential = (
	explicit?: string,
	app: DarajaApp = "primary",
): string | undefined => {
	const sources = darajaCredentialSources(app);
	const preComputed = explicit?.trim() || sources.securityCredential;
	if (preComputed) return preComputed;

	if (sources.password) return generateSecurityCredential(sources.password);

	return undefined;
};
