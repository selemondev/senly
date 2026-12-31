import Twilio from "twilio";
import { z } from "zod";

import { SmsBodyTooLargeError, type SmsDelivery } from "../contract.js";
import { smsId, attemptId } from "../storage.js";
import { messageSid } from "./catalog.js";

const states: ReadonlyMap<string, SmsDelivery["status"]> = new Map([
	["accepted", "accepted"],
	["scheduled", "accepted"],
	["queued", "accepted"],
	["sending", "accepted"],
	["sent", "sent"],
	["delivered", "delivered"],
	["undelivered", "undelivered"],
	["failed", "failed"],
	["canceled", "failed"],
]);
const deliveryState = z.string().transform((state) => states.get(state));
const failureCode = z
	.union([z.int().positive(), z.string().regex(/^[0-9]{1,10}$/)])
	.transform(String);
export function delivery(
	sid: unknown,
	state: unknown,
	code: unknown,
): SmsDelivery | null {
	const id = messageSid.safeParse(sid);
	const status = deliveryState.safeParse(state).data;
	if (!id.success || !status) return null;
	const error = failureCode.safeParse(code);
	if (!error.success && code != null && code !== "") return null;
	return {
		providerMessageId: id.data,
		status,
		...(error.success && { failureCode: error.data }),
		...(error.success && error.data === "21610" && { optedOut: true as const }),
	};
}

export function statusCallbackUrl(base: string, id: string, attempt: string) {
	const url = new URL(base);
	url.searchParams.set("id", id);
	url.searchParams.set("attemptId", attempt);
	return url.href;
}

const maxBytes = 64 * 1024;
const timeoutMs = 5000;
async function readForm(request: Request) {
	const { body, signal } = request;
	if (!body || body.locked || signal.aborted) return null;
	const reader = body.getReader();
	const bytes = new Uint8Array(maxBytes);
	let offset = 0;
	let canceled = false;
	const cancel = () => {
		if (canceled) return;
		canceled = true;
		void reader.cancel().catch(() => {});
	};
	const end = Date.now() + timeoutMs;
	const timer = setTimeout(cancel, timeoutMs);
	signal.addEventListener("abort", cancel, { once: true });
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (canceled || Date.now() >= end) {
				cancel();
				return null;
			}
			if (done) break;
			if (!(value instanceof Uint8Array)) {
				cancel();
				return null;
			}
			if (value.byteLength > maxBytes - offset) {
				cancel();
				throw new SmsBodyTooLargeError();
			}
			bytes.set(value, offset);
			offset += value.byteLength;
		}
		const raw = new TextDecoder("utf-8", {
			fatal: true,
			ignoreBOM: true,
		}).decode(bytes.subarray(0, offset));
		const fields: Record<string, string> = Object.create(null);
		for (const field of raw.split("&")) {
			const split = field.indexOf("=");
			if (split < 1) return null;
			const name = decodeURIComponent(
				field.slice(0, split).replaceAll("+", " "),
			);
			if (Object.hasOwn(fields, name)) return null;
			fields[name] = decodeURIComponent(
				field.slice(split + 1).replaceAll("+", " "),
			);
		}
		return fields;
	} catch (error) {
		if (error instanceof SmsBodyTooLargeError) throw error;
		return null;
	} finally {
		signal.removeEventListener("abort", cancel);
		clearTimeout(timer);
		reader.releaseLock();
	}
}

export function verifier(
	accountSid: string,
	authToken: string,
	callbackUrl: string,
) {
	return async (request: Request) => {
		const signature = request.headers.get("x-twilio-signature");
		const contentType = request.headers
			.get("content-type")
			?.split(";")[0]
			?.trim()
			.toLowerCase();
		if (
			request.method !== "POST" ||
			!signature ||
			request.bodyUsed ||
			contentType !== "application/x-www-form-urlencoded"
		)
			return null;
		const params = new URL(request.url).searchParams;
		const id = smsId.safeParse(params.get("id"));
		const attempt = attemptId.safeParse(params.get("attemptId"));
		if (
			!id.success ||
			!attempt.success ||
			request.url !== statusCallbackUrl(callbackUrl, id.data, attempt.data)
		)
			return null;
		const fields = await readForm(request);
		if (!fields || fields.AccountSid !== accountSid) return null;
		if (!Twilio.validateRequest(authToken, signature, request.url, fields))
			return null;
		const report = delivery(
			fields.MessageSid,
			fields.MessageStatus,
			fields.ErrorCode,
		);
		if (!report) return null;
		return { id: id.data, attemptId: attempt.data, delivery: report };
	};
}
