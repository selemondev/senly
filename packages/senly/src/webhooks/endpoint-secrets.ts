import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";

import {
	WEBHOOK_SECRET_MAX_BYTES,
	WEBHOOK_SECRET_MIN_BYTES,
} from "@senly/webhooks";

import { addPrefix } from "@/core/db/utils";
import type { WebhookEndpointSecretResponse } from "@/core/schemas";
import { sealSecret } from "@/core/security/secret-box";
import { openWebhookSecret } from "@/core/security/webhook-signing";
import type { WebhookEndpointSigningState } from "@/core/types/context";

const SECRET_PREFIX = "whsec_";
const GENERATED_SECRET_BYTES = 32;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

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
		bytes.length < WEBHOOK_SECRET_MIN_BYTES ||
		bytes.length > WEBHOOK_SECRET_MAX_BYTES
	) {
		return false;
	}
	return bytes.toString("base64") === encoded;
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
