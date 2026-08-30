import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookVerificationError } from "@senly/errors";
import type { WebHookTrigger } from "@senly/shared";
import {
	SECRET_PREFIX,
	SENLY_HEADERS,
	STANDARD_HEADERS,
	TOLERANCE_SECONDS,
} from "./constants";

export { validateWebhookDestinationUrl } from "./validate-destination";

export interface VerifyWebhookOptions {
	secret: string;
	tolerance?: number;
}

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
	[SENLY_HEADERS.ENDPOINT_ID]: string;
}

export interface HeaderOptions {
	secret: string;
	/** Webhook delivery id (prefixed `whd_…`). Used as the signed message id and
	 * emitted as the `webhook-id` header. */
	deliveryId: string;
	body: string;
	eventType: string;
	apiVersion: string;
	trigger: WebHookTrigger;
	attempt: number;
	/** Webhook endpoint id (prefixed `we_…`). Emitted as `senly-endpoint-id`. */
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
	error: Error;
}

export type VerifyWebhookResult<T = unknown> =
	| VerifiedWebhook<T>
	| FailedWebhookVerification;

export const extractKey = (secret: string): Uint8Array => {
	const base64 = secret.startsWith(SECRET_PREFIX)
		? secret.slice(SECRET_PREFIX.length)
		: secret;
	return Buffer.from(base64, "base64");
};

export const sign = (
	msgId: string,
	timestamp: number,
	body: string,
	secret: string,
): string => {
	const key = extractKey(secret);
	const content = `${msgId}.${timestamp}.${body}`;
	const signature = createHmac("sha256", key).update(content).digest("base64");
	return `v1,${signature}`;
};

export const signPayload = (
	msgId: string,
	body: string,
	secret: string,
): WebhookSignatureHeaders => {
	const timestamp = Math.floor(Date.now() / 1000);
	const signature = sign(msgId, timestamp, body, secret);

	return {
		[STANDARD_HEADERS.ID]: msgId,
		[STANDARD_HEADERS.TIMESTAMP]: String(timestamp),
		[STANDARD_HEADERS.SIGNATURE]: signature,
	};
};

export const webhookDeliveryHeaders = (
	options: HeaderOptions,
): WebhookDeliveryHeaders => {
	const signatureHeaders = signPayload(
		options.deliveryId,
		options.body,
		options.secret,
	);

	return {
		"Content-Type": "application/json",
		"User-Agent": `Senly-Webhook/${options.deliveryId}`,
		...signatureHeaders,
		[SENLY_HEADERS.EVENT_TYPE]: options.eventType,
		[SENLY_HEADERS.API_VERSION]: options.apiVersion,
		[SENLY_HEADERS.TRIGGER]: options.trigger,
		[SENLY_HEADERS.ATTEMPT]: String(options.attempt),
		[SENLY_HEADERS.ENDPOINT_ID]: options.endpointId,
	};
};

const normalizeHeaders = (
	headers: Headers | Record<string, string | undefined>,
): Record<string, string | undefined> => {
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
	try {
		const body = await request.clone().text();
		const normalizedHeaders = normalizeHeaders(request.headers);

		verify(
			body,
			normalizedHeaders,
			options.secret,
			options.tolerance ?? TOLERANCE_SECONDS,
		);

		const headers = extractVerifiedHeaders(normalizedHeaders);
		const event = JSON.parse(body) as T;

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
			error: error instanceof Error ? error : new Error(String(error)),
		};
	}
};

export { WebhookVerificationError } from "@senly/errors";
export { SECRET_PREFIX, SENLY_HEADERS, STANDARD_HEADERS, TOLERANCE_SECONDS };

export const verify = (
	body: string,
	headers: Record<string, string | undefined>,
	secret: string,
	tolerance?: number,
): void => {
	const msgId = headers[STANDARD_HEADERS.ID];
	const msgTimestamp = headers[STANDARD_HEADERS.TIMESTAMP];
	const msgSignature = headers[STANDARD_HEADERS.SIGNATURE];

	if (!msgId || !msgTimestamp || !msgSignature) {
		throw new WebhookVerificationError(
			"Missing required webhook headers (webhook-id, webhook-timestamp, webhook-signature)",
			"MISSING_HEADERS",
		);
	}

	const ts = parseInt(msgTimestamp, 10);
	const now = Math.floor(Date.now() / 1000);
	const tol = tolerance ?? TOLERANCE_SECONDS;

	if (isNaN(ts)) {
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

	const key = extractKey(secret);
	const content = `${msgId}.${ts}.${body}`;
	const expectedHash = createHmac("sha256", key)
		.update(content)
		.digest("base64");

	const signatures = msgSignature.split(" ");
	const matched = signatures.some((sig) => {
		const [version, hash] = sig.split(",");
		if (version !== "v1" || !hash) return false;

		try {
			return timingSafeEqual(
				Buffer.from(hash, "base64"),
				Buffer.from(expectedHash, "base64"),
			);
		} catch {
			return false;
		}
	});

	if (!matched) {
		throw new WebhookVerificationError(
			"Webhook signature does not match",
			"SIGNATURE_MISMATCH",
		);
	}
};
