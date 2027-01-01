import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { readCallbackBody } from "../callback-body.js";
import type { SmsTransport } from "../contract.js";
import { providerRequest, readText } from "../http.js";
import { attemptId, smsId } from "../storage.js";
import { messageId } from "./submission.js";

const status = z.union([
	z.literal("Delivered").transform(() => "delivered" as const),
	z.literal("Sent").transform(() => "sent" as const),
	z.enum(["Failed", "Rejected"]).transform(() => "failed" as const),
	z.enum(["Expired", "Unreachable"]).transform(() => "undelivered" as const),
]);
const report = z.object({
	status: z.literal(true),
	responseCode: z.literal("0200"),
	message: status,
	messageId: messageId.optional(),
});
const callback = z.object({
	reference: messageId,
	status,
	trackingId: z
		.string()
		.transform((input) => input.split("."))
		.pipe(z.tuple([smsId, attemptId])),
	isFromSandBox: z.literal(false).optional(),
});

export function lookup(
	headers: Record<string, string>,
): NonNullable<SmsTransport["getDelivery"]> {
	return async (providerMessageId, signal) => {
		if (!messageId.safeParse(providerMessageId).success)
			throw new TypeError("Use the message ID returned by Mobile Sasa.");
		try {
			signal.throwIfAborted();
			const response = await providerRequest(
				"https://api.mobilesasa.com/v1/dlr",
				signal,
				{
					method: "POST",
					headers,
					body: JSON.stringify({ messageId: providerMessageId }),
				},
			);
			if (!response.ok) {
				void response.body?.cancel().catch(() => {});
				if (response.status === 404) return null;
			} else {
				const result = report.parse(JSON.parse(await readText(response)));
				if (!result.messageId || result.messageId === providerMessageId)
					return { providerMessageId, status: result.message };
			}
		} catch {
			if (signal.aborted)
				throw new DOMException("SMS lookup canceled.", "AbortError");
		}
		throw new Error(
			"Mobile Sasa did not confirm delivery. Retry the lookup with the same message ID.",
		);
	};
}

export function verifier(
	secret: string,
	callbackUrl: string,
): NonNullable<SmsTransport["verifyWebhook"]> {
	return async (request, signal) => {
		if (
			request.method !== "POST" ||
			request.url !== callbackUrl ||
			request.bodyUsed ||
			request.headers
				.get("content-type")
				?.split(";")[0]
				?.trim()
				.toLowerCase() !== "application/json"
		)
			return null;
		const signature = request.headers
			.get("x-mobilesasa-signature")
			?.match(/^t=(\d+),v1=([a-fA-F0-9]{64})$/);
		const timestamp = signature?.[1];
		const mac = signature?.[2];
		if (
			!timestamp ||
			!mac ||
			Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
		)
			return null;
		const raw = await readCallbackBody(request, signal);
		if (!raw) return null;
		const expected = createHmac("sha256", secret)
			.update(timestamp + ".")
			.update(raw)
			.digest();
		if (!timingSafeEqual(expected, Buffer.from(mac, "hex"))) return null;
		try {
			const {
				reference,
				status,
				trackingId: [id, attemptId],
			} = callback.parse(JSON.parse(raw));
			return {
				id,
				attemptId,
				delivery: { providerMessageId: reference, status },
			};
		} catch {
			return null;
		}
	};
}
