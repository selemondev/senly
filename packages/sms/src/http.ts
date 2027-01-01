import { z } from "zod";

import {
	smsMessage,
	type SmsAttempt,
	type SmsMessage,
	type SmsSendResult,
	type SmsTransport,
} from "./contract.js";
import { retryAfterMs } from "./retry-after.js";

const connectionError = z.object({
	code: z.enum([
		"ENOTFOUND",
		"EAI_AGAIN",
		"ECONNREFUSED",
		"UND_ERR_CONNECT_TIMEOUT",
	]),
});
const connectionFailure = z.union([
	connectionError,
	z.object({ cause: connectionError }),
]);

const maxBytes = 64 * 1024;

export async function readText(response: Response) {
	if (!response.body) return "";
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let size = 0;
	let text = "";
	for await (const chunk of response.body) {
		size += chunk.byteLength;
		if (size > maxBytes)
			throw new RangeError("SMS provider response exceeds 64 KiB.");
		text += decoder.decode(chunk, { stream: true });
	}
	return text + decoder.decode();
}

export async function rateLimit(
	response: Response,
	noReceipt: z.ZodType,
): Promise<SmsSendResult> {
	const text = (await readText(response)).trimStart();
	if (
		(text.startsWith("{") || text.startsWith("[")) &&
		!noReceipt.safeParse(JSON.parse(text)).success
	)
		return { type: "unknown" };
	const delay = retryAfterMs(response.headers.get("retry-after"));
	return {
		type: "not_sent",
		reason: "rate_limited",
		...(delay !== undefined && { retryAfterMs: delay }),
	};
}

export function providerRequest(
	url: string | URL,
	signal: AbortSignal,
	init: Pick<RequestInit, "method" | "headers" | "body">,
) {
	return fetch(url, {
		...init,
		signal: AbortSignal.any([signal]),
		redirect: "error",
	});
}

export function httpSender(
	url: string,
	encode: (message: SmsMessage & SmsAttempt) => {
		headers: Record<string, string>;
		body: URLSearchParams | string;
	},
	submission: (response: Response, to: string) => Promise<SmsSendResult>,
	additionalStatuses: readonly number[] = [],
): SmsTransport["send"] {
	return async (message, signal) => {
		const { to, text } = message;
		if (signal.aborted) return { type: "not_sent", reason: "canceled" };
		if (!smsMessage.shape.to.safeParse(to).success)
			return { type: "rejected", reason: "invalid_recipient" };
		if (!smsMessage.shape.text.safeParse(text).success)
			return { type: "rejected", reason: "invalid_message" };
		let response: Response;
		try {
			response = await providerRequest(url, signal, {
				method: "POST",
				...encode(message),
			});
		} catch (error) {
			if (!signal.aborted && connectionFailure.safeParse(error).success)
				return { type: "not_sent", reason: "unavailable" };
			return { type: "unknown" };
		}
		if (
			response.ok ||
			response.status === 429 ||
			additionalStatuses.includes(response.status)
		) {
			try {
				return await submission(response, to);
			} catch {
				return { type: "unknown" };
			}
		}
		void response.body?.cancel().catch(() => {});
		if (response.status === 401 || response.status === 403)
			return { type: "rejected", reason: "authentication" };
		if (
			response.status >= 400 &&
			response.status < 500 &&
			response.status !== 408
		)
			return { type: "rejected", reason: "provider_rejected" };
		return { type: "unknown" };
	};
}
