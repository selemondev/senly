import { WebhookVerificationError } from "@senly/errors";
import type { WebHookTrigger } from "@senly/shared";
import { subtle } from "uncrypto";

import {
	SECRET_PREFIX,
	SENLY_HEADERS,
	STANDARD_HEADERS,
	TOLERANCE_SECONDS,
} from "./constants";
import {
	signAsymmetric,
	verifyAsymmetric,
	type PublicKeyVerification,
} from "./ed25519";

export {
	generateSigningKeyPair,
	importSigningKey,
	signAsymmetric,
	type PublicKeyVerification,
} from "./ed25519";
export {
	processWebhookOnce,
	type WebhookReceiptStore,
	type WebhookProcessingOptions,
} from "./deduplication";

export type {
	HostnameResolver,
	WebhookDestinationValidationOptions,
} from "./validate-destination";
export {
	assertAllowedWebhookAddress,
	findWebhookUrlProblem,
	resolveAllowedWebhookAddresses,
	validateWebhookDestinationUrl,
} from "./validate-destination";

export type VerifyWebhookOptions = (
	| { secret: string; publicKeys?: never; endpointId?: never }
	| (PublicKeyVerification & { secret?: never })
) & { tolerance?: number };

export interface WebhookSignatureHeaders {
	[header: string]: string;
	[STANDARD_HEADERS.ID]: string;
	[STANDARD_HEADERS.TIMESTAMP]: string;
	[STANDARD_HEADERS.SIGNATURE]: string;
}

export interface WebhookDeliveryHeaders extends WebhookSignatureHeaders {
	"Content-Type": "application/json";
	"User-Agent": string;
	[SENLY_HEADERS.EVENT_TYPE]: string;
	[SENLY_HEADERS.API_VERSION]: string;
	[SENLY_HEADERS.TRIGGER]: WebHookTrigger;
	[SENLY_HEADERS.ATTEMPT]: string;
}

export interface HeaderOptions {
	/** Signing secrets; each one adds a space-separated v1 signature to webhook-signature. */
	secrets: string[];
	ed25519?: CryptoKey | undefined;
	/** Delivery id (whd_…), sent as the webhook-id header. */
	deliveryId: string;
	body: string;
	eventType: string;
	apiVersion: string;
	trigger: WebHookTrigger;
	attempt: number;
	endpointId: string;
}

export interface VerifiedWebhook<T = unknown> {
	ok: true;
	body: string;
	event: T;
	headers: WebhookSignatureHeaders;
	id: string;
	timestamp: number;
	signature: string;
}

export interface FailedWebhookVerification {
	ok: false;
	error: WebhookVerificationError;
}

export type VerifyWebhookResult<T = unknown> =
	| VerifiedWebhook<T>
	| FailedWebhookVerification;

const HMAC_KEY_ALGORITHM = { name: "HMAC", hash: "SHA-256" } as const;
const V1_SIGNATURE_PATTERN =
	/^v1,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/;
const textEncoder = new TextEncoder();
const UNPADDED_SECRET_PATTERN = /^[A-Za-z0-9+/_-]*$/;

/** Fewest bytes a Standard Webhooks signing secret decodes to. */
export const WEBHOOK_SECRET_MIN_BYTES = 24;
/** Most bytes a Standard Webhooks signing secret decodes to. */
export const WEBHOOK_SECRET_MAX_BYTES = 64;

const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> => {
	const binary = atob(value);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
};

const encodeBase64 = (value: ArrayBuffer): string => {
	const bytes = new Uint8Array(value);
	let binary = "";
	for (const byte of bytes) {
		binary += String.fromCharCode(byte);
	}
	return btoa(binary);
};

export const extractKey = (secret: string): Uint8Array<ArrayBuffer> => {
	if (secret.startsWith("whpk_") || secret.startsWith("whsk_"))
		throw new Error("Expected a symmetric webhook secret");
	const encoded = secret.startsWith(SECRET_PREFIX)
		? secret.slice(SECRET_PREFIX.length)
		: secret;
	const unpadded = encoded.replace(/={1,2}$/, "");
	if (!UNPADDED_SECRET_PATTERN.test(unpadded) || unpadded.length % 4 === 1) {
		throw new Error("webhooks: the signing secret is not base64 or base64url");
	}
	const base64 = unpadded.replaceAll("-", "+").replaceAll("_", "/");
	return decodeBase64(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
};

/** Describes why a signing secret is unusable, or returns undefined for a secret of 24 to 64 bytes. */
export const findWebhookSecretProblem = (
	secret: string,
): string | undefined => {
	let bytes: number;
	try {
		bytes = extractKey(secret).length;
	} catch {
		return "is not base64 or base64url, with or without the whsec_ prefix";
	}
	if (bytes < WEBHOOK_SECRET_MIN_BYTES || bytes > WEBHOOK_SECRET_MAX_BYTES) {
		return `decodes to ${bytes} bytes; it needs ${WEBHOOK_SECRET_MIN_BYTES} to ${WEBHOOK_SECRET_MAX_BYTES}`;
	}
	return undefined;
};

const importHmacKey = (secret: string, usages: KeyUsage[]) =>
	subtle.importKey(
		"raw",
		extractKey(secret),
		HMAC_KEY_ALGORITHM,
		false,
		usages,
	);

const assertValidWebhookId = (msgId: string) => {
	if (!msgId || msgId.includes(".")) {
		throw new WebhookVerificationError(
			"Invalid webhook identifier",
			"VERIFICATION_FAILED",
		);
	}
};

export const sign = async (
	msgId: string,
	timestamp: number,
	body: string,
	secret: string,
): Promise<string> => {
	assertValidWebhookId(msgId);
	const key = await importHmacKey(secret, ["sign"]);
	const content = textEncoder.encode(`${msgId}.${timestamp}.${body}`);
	const signature = await subtle.sign("HMAC", key, content);
	return `v1,${encodeBase64(signature)}`;
};

export const signPayload = async (
	msgId: string,
	body: string,
	secret: string,
): Promise<WebhookSignatureHeaders> => {
	const timestamp = Math.floor(Date.now() / 1000);
	const signature = await sign(msgId, timestamp, body, secret);

	return {
		[STANDARD_HEADERS.ID]: msgId,
		[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
		[STANDARD_HEADERS.SIGNATURE]: signature,
	};
};

export const webhookDeliveryHeaders = async (
	options: HeaderOptions,
): Promise<WebhookDeliveryHeaders> => {
	if (options.secrets.length === 0 && !options.ed25519) {
		throw new Error("webhooks: at least one signing secret is required");
	}
	const timestamp = Math.floor(Date.now() / 1000);
	const signatures = await Promise.all(
		options.secrets.map((secret) =>
			sign(options.deliveryId, timestamp, options.body, secret),
		),
	);

	if (options.ed25519)
		signatures.push(
			await signAsymmetric(
				options.endpointId,
				options.deliveryId,
				timestamp,
				options.body,
				options.ed25519,
			),
		);

	const headers: WebhookDeliveryHeaders = {
		"Content-Type": "application/json",
		"User-Agent": `Senly-Webhook/${options.deliveryId}`,
		[STANDARD_HEADERS.ID]: options.deliveryId,
		[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
		[STANDARD_HEADERS.SIGNATURE]: signatures.join(" "),
		[SENLY_HEADERS.EVENT_TYPE]: options.eventType,
		[SENLY_HEADERS.API_VERSION]: options.apiVersion,
		[SENLY_HEADERS.TRIGGER]: options.trigger,
		[SENLY_HEADERS.ATTEMPT]: String(options.attempt),
	};
	// v2a receivers must use the endpoint identity provisioned out of band.
	if (!options.ed25519) headers[SENLY_HEADERS.ENDPOINT_ID] = options.endpointId;
	return headers;
};

const normalizeHeaders = (
	headers: Headers | Record<string, string | undefined>,
) => {
	if (headers instanceof Headers) {
		const normalized: Record<string, string> = {};
		headers.forEach((value, key) => {
			normalized[key.toLowerCase()] = value;
		});
		return normalized;
	}

	return Object.fromEntries(
		Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
	);
};

const extractVerifiedHeaders = (
	headers: Record<string, string | undefined>,
): WebhookSignatureHeaders => {
	const id = headers[STANDARD_HEADERS.ID];
	const timestamp = headers[STANDARD_HEADERS.TIMESTAMP];
	const signature = headers[STANDARD_HEADERS.SIGNATURE];

	if (!id || !timestamp || !signature) {
		throw new WebhookVerificationError(
			"Missing required webhook headers (webhook-id, webhook-timestamp, webhook-signature)",
			"MISSING_HEADERS",
		);
	}

	return {
		[STANDARD_HEADERS.ID]: id,
		[STANDARD_HEADERS.TIMESTAMP]: timestamp,
		[STANDARD_HEADERS.SIGNATURE]: signature,
	};
};

export const verifyWebhookFromRequest = async <T = unknown>(
	request: Request,
	options: VerifyWebhookOptions,
): Promise<VerifyWebhookResult<T>> => {
	let body: string;
	try {
		body = await request.clone().text();
	} catch {
		return {
			ok: false,
			error: new WebhookVerificationError(
				"The webhook request body could not be read",
				"BODY_UNREADABLE",
			),
		};
	}

	try {
		const normalizedHeaders = normalizeHeaders(request.headers);

		await verifyWithOptions(body, normalizedHeaders, options);

		const headers = extractVerifiedHeaders(normalizedHeaders);
		let event: T;
		try {
			// SAFETY: The signature covers this body. The caller supplies the expected event type.
			event = JSON.parse(body) as T;
		} catch {
			return {
				ok: false,
				error: new WebhookVerificationError(
					"The signed webhook body is not valid JSON",
					"INVALID_JSON",
				),
			};
		}

		return {
			ok: true,
			body,
			event,
			headers,
			id: headers[STANDARD_HEADERS.ID],
			timestamp: Number(headers[STANDARD_HEADERS.TIMESTAMP]),
			signature: headers[STANDARD_HEADERS.SIGNATURE],
		};
	} catch (error) {
		return {
			ok: false,
			error:
				error instanceof WebhookVerificationError
					? error
					: new WebhookVerificationError(
							"Webhook verification could not be completed",
							"VERIFICATION_FAILED",
						),
		};
	}
};

export { WebhookVerificationError } from "@senly/errors";
export { SECRET_PREFIX, SENLY_HEADERS, STANDARD_HEADERS, TOLERANCE_SECONDS };

export const verify = (
	body: string,
	headers: Record<string, string | undefined>,
	secret: string,
	tolerance = TOLERANCE_SECONDS,
): Promise<void> => verifyWithOptions(body, headers, { secret, tolerance });

export const verifyWithOptions = async (
	body: string,
	headers: Record<string, string | undefined>,
	options: VerifyWebhookOptions,
): Promise<void> => {
	const msgId = headers[STANDARD_HEADERS.ID];
	const msgTimestamp = headers[STANDARD_HEADERS.TIMESTAMP];
	const msgSignature = headers[STANDARD_HEADERS.SIGNATURE];

	if (!msgId || !msgTimestamp || !msgSignature) {
		throw new WebhookVerificationError(
			"Missing required webhook headers (webhook-id, webhook-timestamp, webhook-signature)",
			"MISSING_HEADERS",
		);
	}
	assertValidWebhookId(msgId);

	const ts = Number(msgTimestamp);
	const now = Math.floor(Date.now() / 1000);
	const tol = options.tolerance ?? TOLERANCE_SECONDS;

	if (
		!Number.isSafeInteger(ts) ||
		String(ts) !== msgTimestamp ||
		!Number.isFinite(tol) ||
		tol < 0
	) {
		throw new WebhookVerificationError(
			"Invalid webhook-timestamp header",
			"INVALID_TIMESTAMP",
		);
	}

	if (now - ts > tol) {
		throw new WebhookVerificationError(
			`Webhook timestamp too old (${now - ts}s > ${tol}s tolerance)`,
			"TIMESTAMP_TOO_OLD",
		);
	}

	if (ts > now + tol) {
		throw new WebhookVerificationError(
			"Webhook timestamp is in the future",
			"TIMESTAMP_TOO_NEW",
		);
	}

	if (options.publicKeys !== undefined)
		return verifyAsymmetric(options, msgId, ts, body, msgSignature);
	let key: CryptoKey;
	try {
		key = await importHmacKey(options.secret, ["verify"]);
	} catch {
		throw new WebhookVerificationError(
			"The webhook signing secret is empty or is not base64 or base64url",
			"INVALID_SECRET",
		);
	}
	const content = textEncoder.encode(`${msgId}.${ts}.${body}`);

	for (const candidate of msgSignature.split(" ")) {
		const hash = V1_SIGNATURE_PATTERN.exec(candidate)?.[1];
		if (!hash) continue;

		if (await subtle.verify("HMAC", key, decodeBase64(hash), content)) {
			return;
		}
	}

	throw new WebhookVerificationError(
		"Webhook signature does not match",
		"SIGNATURE_MISMATCH",
	);
};
