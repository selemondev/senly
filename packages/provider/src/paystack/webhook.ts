import { createHmac, timingSafeEqual } from "node:crypto";

import * as z from "zod";

import {
	type CallbackHandlers,
	type CallbackRequest,
	defineCallback,
	type ProviderMode,
} from "../index";
import { parsePayload, refundReference } from "./client";

export const routes = {
	webhook: defineCallback({
		type: "event",
		method: "POST",
		path: "/webhook",
		relay: { delivery: "forward" },
	}),
};

const charge = z.object({
	event: z.literal("charge.success"),
	data: z.object({
		domain: z.enum(["test", "live"]),
		integration: z.string().optional(),
		reference: z.string().min(1),
	}),
});

const refund = z.object({
	event: z.enum([
		"refund.pending",
		"refund.processing",
		"refund.needs-attention",
		"refund.processed",
		"refund.failed",
	]),
	data: z.object({
		domain: z.enum(["test", "live"]).optional(),
		integration: z.string().optional(),
		refund_reference: refundReference.nullish(),
		reference: refundReference.nullish(),
	}),
});

function matches(signature: string, expected: Uint8Array) {
	return (
		/^[0-9a-f]{128}$/.test(signature) &&
		timingSafeEqual(Buffer.from(signature, "hex"), expected)
	);
}

function authentic(
	request: CallbackRequest,
	secret: string,
	signingSecret?: string,
) {
	const { headers, body, receivedAt } = request;
	const signed = headers.get("paystack-signature");
	if (!signingSecret) {
		const legacy = headers.get("x-paystack-signature");
		return (
			!!legacy &&
			matches(legacy, createHmac("sha512", secret).update(body).digest())
		);
	}
	if (!signed) return false;
	const fields = signed.split(",").map((field) => field.trim());
	const timestamps = fields.filter((field) => field.startsWith("t="));
	const time = timestamps[0]?.slice(2);
	if (timestamps.length !== 1 || !time || !/^\d+$/.test(time)) return false;
	const skew = Math.abs(Number(time) - Math.floor(receivedAt.getTime() / 1000));
	if (!(skew <= 300)) return false;
	const expected = createHmac("sha512", signingSecret)
		.update(time + ".")
		.update(body)
		.digest();
	return fields.some((field) => {
		const hex = /^v1=whk_[^:,]+:([0-9a-f]{128})$/.exec(field)?.[1];
		return !!hex && matches(hex, expected);
	});
}

export function paystackCallbacks(
	mode: ProviderMode,
	account: string,
	secret: string,
	signingSecret?: string,
): CallbackHandlers<typeof routes> {
	return {
		webhook: {
			verify: (request) => authentic(request, secret, signingSecret),
			handle({ body }) {
				const response = new Response(null, { status: 200 });
				const payload = parsePayload(new TextDecoder().decode(body));
				const notice = refund.safeParse(payload);
				if (notice.success) {
					const { event, data } = notice.data;
					const reference = data.refund_reference ?? data.reference;
					if (
						!reference ||
						(data.reference && data.reference !== reference) ||
						(data.domain !== undefined && data.domain !== mode) ||
						(data.integration !== undefined && data.integration !== account)
					)
						return { response, eventId: null, facts: [] };
					return {
						response,
						eventId: event + ":" + reference,
						reference,
						facts: [{ type: "refund_hint", providerReference: reference }],
					};
				}
				const parsed = charge.safeParse(payload);
				if (
					!parsed.success ||
					parsed.data.data.domain !== mode ||
					(parsed.data.data.integration !== undefined &&
						parsed.data.data.integration !== account)
				)
					return { response, eventId: null, facts: [] };
				const { reference } = parsed.data.data;
				return {
					response,
					eventId: "charge.success:" + reference,
					reference,
					facts: [{ type: "attempt_hint", providerReference: reference }],
				};
			},
		},
	};
}
