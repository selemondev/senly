import { z } from "zod";

import type { SmsDelivery, SmsSendResult, SmsTransport } from "../contract.js";
import { rateLimit, readText } from "../http.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/);
const route = z
	.string()
	.trim()
	.toLowerCase()
	.pipe(z.enum(["sms", "generic", "dnd", "plain", "unicode", "text"]));
const successMessage = /^successfully sent\.?$/i;
const accepted = z
	.string()
	.trim()
	.toLowerCase()
	.pipe(
		z.enum(["ok", "success", "sent", "message sent", "accepted", "queued"]),
	);
const noReceipt = z.object({
	message_id: z.never().optional(),
	message_id_str: z.never().optional(),
	code: z
		.union([
			z.number(),
			z
				.string()
				.trim()
				.toLowerCase()
				.refine((code) => code !== "ok"),
		])
		.optional(),
	status: z
		.string()
		.refine((status) => !accepted.safeParse(status).success)
		.optional(),
	message: z
		.string()
		.trim()
		.refine((message) => !successMessage.test(message))
		.optional(),
	success: z.literal(false).optional(),
});
const identifiers = z
	.object({
		message_id: id.optional(),
		message_id_str: id.optional(),
		sms_type: route.optional(),
		channel: route.optional(),
	})
	.refine(
		({ message_id, message_id_str }) =>
			!message_id || !message_id_str || message_id === message_id_str,
	);
const submitted = identifiers.safeExtend({
	code: z.literal("ok").optional(),
	status: accepted.optional(),
	success: z.literal(true).optional(),
	message: z.string().trim().regex(successMessage).optional(),
	error: z.never().optional(),
	errors: z.never().optional(),
});

async function read<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
	const text = await readText(response);
	return schema.parse(
		JSON.parse(
			text,
			(
				key: string,
				value: z.core.util.JSONType,
				context?: { source?: string },
			) => {
				if (
					key === "message_id" &&
					context?.source &&
					/^\d+$/.test(context.source)
				)
					return context.source;
				return value;
			},
		),
	);
}

export async function submission(response: Response): Promise<SmsSendResult> {
	if (response.status === 429) return rateLimit(response, noReceipt);
	const { message_id, message_id_str, code, message } = await read(
		response,
		submitted,
	);
	const providerMessageId = message_id_str ?? message_id;
	if (!providerMessageId || !(code || message)) return { type: "unknown" };
	return { type: "accepted", providerMessageId };
}

const statuses = new Map<string, SmsDelivery["status"]>([
	["delivered", "delivered"],
	["message sent", "sent"],
	["sent", "sent"],
	["failed", "failed"],
	["message failed", "failed"],
	["dnd active on phone number", "undelivered"],
]);
const report = identifiers.safeExtend({
	status: z.string().trim().toLowerCase(),
});
const history = z.union([z.tuple([]), z.tuple([report])]);

export function lookup(
	origin: string,
	apiKey: string,
): NonNullable<SmsTransport["getDelivery"]> {
	return async (providerMessageId, signal) => {
		if (!id.safeParse(providerMessageId).success)
			throw new TypeError("Use the message ID returned by Termii.");
		const url = new URL("/api/sms/inbox", origin);
		url.searchParams.set("api_key", apiKey);
		url.searchParams.set("message_id", providerMessageId);
		try {
			signal.throwIfAborted();
			const response = await fetch(url, {
				headers: { Accept: "application/json" },
				signal,
				redirect: "error",
			});
			if (!response.ok) {
				void response.body?.cancel().catch(() => {});
				if (response.status === 404) return null;
			} else {
				const [report] = await read(response, history);
				if (!report) return null;
				const status = statuses.get(report.status);
				if (
					status &&
					(report.message_id_str ?? report.message_id) === providerMessageId
				)
					return { providerMessageId, status };
			}
		} catch {
			if (signal.aborted)
				throw new DOMException("SMS lookup canceled.", "AbortError");
		}
		throw new Error(
			"Termii did not confirm delivery. Retry the lookup with the same message ID.",
		);
	};
}
