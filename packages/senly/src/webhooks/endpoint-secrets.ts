import { randomBytes } from "node:crypto";

import { addPrefix } from "@/core/db/utils";
import type { WebhookEndpointSecretResponse } from "@/core/schemas";
import { openSecret, sealSecret } from "@/core/security/secret-box";
import type { WebhookEndpointSigningState } from "@/core/types/context";

const SECRET_PREFIX = "whsec_";
const GENERATED_SECRET_BYTES = 32;
const MIN_IMPORTED_SECRET_BYTES = 24;
const MAX_IMPORTED_SECRET_BYTES = 64;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

export class WebhookSecretUnreadableError extends Error {}

export const sealWebhookSecret = (
	secret: string,
	instanceSecret: string,
): string => sealSecret(secret, instanceSecret);

export const generateWebhookSecret = (): string =>
	`${SECRET_PREFIX}${randomBytes(GENERATED_SECRET_BYTES).toString("base64")}`;

export const isValidWebhookSecret = (value: string): boolean => {
	if (!value.startsWith(SECRET_PREFIX)) return false;
	const encoded = value.slice(SECRET_PREFIX.length);
	if (!BASE64_PATTERN.test(encoded)) return false;
	const bytes = Buffer.from(encoded, "base64");
	if (
		bytes.length < MIN_IMPORTED_SECRET_BYTES ||
		bytes.length > MAX_IMPORTED_SECRET_BYTES
	) {
		return false;
	}
	return bytes.toString("base64") === encoded;
};

const openWebhookSecret = (sealed: string, instanceSecret: string): string => {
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

export type SigningSecrets = {
	secrets: string[];
	previousUnreadable: boolean;
};

export const signingSecrets = (
	endpoint: Pick<
		WebhookEndpointSigningState,
		"secret_sealed" | "previous_secret_sealed" | "previous_secret_expires_at"
	>,
	instanceSecret: string,
	now: Date,
): SigningSecrets => {
	const current =
		endpoint.secret_sealed === null
			? instanceSecret
			: openWebhookSecret(endpoint.secret_sealed, instanceSecret);
	const secrets = [current];

	if (
		endpoint.previous_secret_expires_at === null ||
		endpoint.previous_secret_expires_at <= now
	) {
		return { secrets, previousUnreadable: false };
	}
	if (endpoint.previous_secret_sealed === null) {
		if (instanceSecret !== current) secrets.push(instanceSecret);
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

export const webhookEndpointSecretResponse = (
	endpointId: string,
	signing: WebhookEndpointSigningState,
	instanceSecret: string,
	now: Date,
): WebhookEndpointSecretResponse => {
	const expiresAt = signing.previous_secret_expires_at;

	return {
		object: "webhook_endpoint_secret",
		endpoint_id: addPrefix("webhook_endpoints", endpointId),
		shared: signing.secret_sealed === null,
		secret:
			signing.secret_sealed === null
				? null
				: openWebhookSecret(signing.secret_sealed, instanceSecret),
		previous_secret_expires_at:
			expiresAt !== null && expiresAt > now
				? Math.floor(expiresAt.getTime() / 1000)
				: null,
	};
};
