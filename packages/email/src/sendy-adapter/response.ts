import { createHmac, timingSafeEqual } from "node:crypto";

import type { EmailDelivery, EmailDeliveryEvent } from "../index.js";
import {
	readErrorField as field,
	readErrorNumber as numberField,
	readErrorString as stringField,
} from "../utils.js";

const deliveryStatuses = [
	"delivered",
	"delayed",
	"bounced",
	"complaint",
	"rejected",
] as const;

const jobStatuses = ["queued", "processing", "accepted", "failed"] as const;
const encoder = new TextEncoder();

export const validId = (id: string): boolean =>
	/^[A-Za-z0-9_-]{1,128}$/.test(id);

// STRUCTURAL: the provider sends a JSON:API document that must be checked before use.
export const parseDelivery = (document: unknown): EmailDelivery | null => {
	const data = field(document, "data");
	const id = stringField(data, "id");
	const attrs = field(data, "attributes");
	const jobStatus = field(attrs, "status");
	const status = jobStatuses.find((s) => s === jobStatus);
	const delivery = field(attrs, "delivery_status");
	const deliveryStatus = deliveryStatuses.find((s) => s === delivery);
	const deliveryAt = numberField(attrs, "delivery_at");
	if (
		field(data, "type") !== "emails" ||
		!id ||
		!validId(id) ||
		!status ||
		(delivery != null && !deliveryStatus) ||
		(field(attrs, "delivery_at") != null &&
			(deliveryAt === undefined ||
				!Number.isSafeInteger(deliveryAt) ||
				deliveryAt < 0 ||
				deliveryAt > 8_640_000_000_000))
	)
		return null;

	const detail =
		stringField(attrs, "delivery_detail") ?? stringField(attrs, "last_error");
	return {
		id,
		status,
		deliveryStatus: deliveryStatus ?? null,
		deliveryAt: deliveryAt ?? null,
		detail: detail?.slice(0, 512) ?? null,
	};
};

export const verifyEvent = (
	secret: string,
	body: Uint8Array,
	headers: Headers,
): EmailDeliveryEvent | null => {
	const mediaType = headers
		.get("Content-Type")
		?.split(";", 1)[0]
		?.trim()
		.toLowerCase();
	if (mediaType !== "application/vnd.api+json") return null;
	const timestamp = headers.get("Sendy-Webhook-Timestamp");
	const signature = headers.get("Sendy-Webhook-Signature");
	if (
		!timestamp ||
		!/^\d{1,11}$/.test(timestamp) ||
		!signature ||
		!/^v1=[a-f0-9]{64}$/.test(signature) ||
		Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
	)
		return null;

	const expected = createHmac("sha256", secret)
		.update(timestamp)
		.update(".")
		.update(body)
		.digest("hex");
	if (
		!timingSafeEqual(
			encoder.encode(expected),
			encoder.encode(signature.slice(3)),
		)
	)
		return null;

	let document: unknown;
	try {
		document = JSON.parse(
			new TextDecoder("utf-8", { fatal: true }).decode(body),
		);
	} catch {
		return null;
	}
	const data = field(document, "data");
	const eventId = stringField(data, "id");
	const message = field(field(field(data, "relationships"), "message"), "data");
	const id = stringField(message, "id");
	const attrs = field(data, "attributes");
	const event = field(attrs, "event");
	const deliveryStatus = deliveryStatuses.find((s) => "email." + s === event);
	const time = stringField(attrs, "occurred_at");
	const occurredAt = Date.parse(time ?? "");
	if (
		field(data, "type") !== "webhook-events" ||
		field(message, "type") !== "emails" ||
		!eventId ||
		!validId(eventId) ||
		!id ||
		!validId(id) ||
		!deliveryStatus ||
		!time ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|\+00:00)$/.test(
			time,
		) ||
		!Number.isFinite(occurredAt) ||
		occurredAt < 0
	)
		return null;

	const code = stringField(field(attrs, "failure"), "code");
	return {
		eventId,
		id,
		deliveryStatus,
		occurredAt: Math.floor(occurredAt / 1000),
		failureCode: code && /^[a-z_]{1,64}$/.test(code) ? code : null,
	};
};
