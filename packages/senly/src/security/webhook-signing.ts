import { randomBytes, timingSafeEqual } from "node:crypto";

import { extractKey } from "@senly/webhooks";

import { openSecret, sealSecret } from "./secret-box";

export class WebhookSecretUnreadableError extends Error {}

export type SealedSigningSecrets = {
	secret_sealed: string;
	previous_secret_sealed: string | null;
	previous_secret_expires_at: Date | null;
};

export type SigningSecrets = {
	secrets: string[];
	previousUnreadable: boolean;
};

const GENERATED_SECRET_BYTES = 32;

export const generateWebhookSecret = (): string =>
	`whsec_${randomBytes(GENERATED_SECRET_BYTES).toString("base64")}`;

export const sealWebhookSecret = (
	secret: string,
	instanceSecret: string,
): string => sealSecret(secret, instanceSecret);

const keyOf = (secret: string): Uint8Array | null => {
	try {
		return extractKey(secret);
	} catch {
		return null;
	}
};

export const signsWithInstanceKey = (
	secret: string,
	instanceSecret: string,
): boolean => {
	const key = keyOf(secret);
	const instanceKey = keyOf(instanceSecret);
	return (
		key !== null &&
		instanceKey !== null &&
		key.length === instanceKey.length &&
		timingSafeEqual(key, instanceKey)
	);
};

export const openWebhookSecret = (
	sealed: string,
	instanceSecret: string,
): string => {
	try {
		return openSecret(sealed, instanceSecret);
	} catch {
		throw new WebhookSecretUnreadableError(
			"webhooks: a sealed endpoint secret does not open with the instance secret",
		);
	}
};

export const webhookSecretOpens = (
	sealed: string,
	instanceSecret: string,
): boolean => {
	try {
		openSecret(sealed, instanceSecret);
		return true;
	} catch {
		return false;
	}
};

export const signingSecrets = (
	endpoint: SealedSigningSecrets,
	instanceSecret: string,
	now: Date,
): SigningSecrets => {
	const current = openWebhookSecret(endpoint.secret_sealed, instanceSecret);
	const secrets = [current];

	if (
		endpoint.previous_secret_sealed === null ||
		endpoint.previous_secret_expires_at === null ||
		endpoint.previous_secret_expires_at <= now
	) {
		return { secrets, previousUnreadable: false };
	}
	let previous: string;
	try {
		previous = openSecret(endpoint.previous_secret_sealed, instanceSecret);
	} catch {
		return { secrets, previousUnreadable: true };
	}
	if (previous !== current) secrets.push(previous);
	return { secrets, previousUnreadable: false };
};
