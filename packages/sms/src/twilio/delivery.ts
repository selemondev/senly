import Twilio from "twilio";
import { z } from "zod";

import { readCallbackBody } from "../callback-body.js";
import type { SmsDelivery } from "../contract.js";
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

async function readForm(request: Request, signal?: AbortSignal) {
	const raw = await readCallbackBody(request, signal);
	if (!raw) return null;
	try {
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
	} catch {
		return null;
	}
}

export function verifier(
	accountSid: string,
	authToken: string,
	callbackUrl: string,
) {
	return async (request: Request, signal?: AbortSignal) => {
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
		const fields = await readForm(request, signal);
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
