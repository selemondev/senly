import { createHmac, timingSafeEqual } from "node:crypto";

import * as z from "zod";

import {
	type CallbackHandlers,
	type CallbackRequest,
	defineCallback,
	defineProviderLog,
} from "../index";
import type { Connection } from "./client";
import { apiErrors } from "./errors";
import { chargeIdentity, parsePayload, refundHint } from "./records";

export const routes = {
	webhook: defineCallback({
		type: "event",
		method: "POST",
		path: "/webhook",
		relay: { delivery: "forward" },
	}),
};

const notice = z.object({
	event: z.enum([
		"charge.success",
		"refund.pending",
		"refund.processing",
		"refund.needs-attention",
		"refund.processed",
		"refund.failed",
	]),
	data: z.unknown(),
});

function matches(signature: string | null, expected: Uint8Array) {
	return (
		!!signature &&
		/^[0-9a-f]{128}$/.test(signature) &&
		timingSafeEqual(Buffer.from(signature, "hex"), expected)
	);
}

function authentic(
	{ headers, body, receivedAt }: CallbackRequest,
	{ secretKey, webhookSecret }: Connection["config"],
) {
	if (!webhookSecret) {
		return matches(
			headers.get("x-paystack-signature"),
			createHmac("sha512", secretKey).update(body).digest(),
		);
	}
	const header = headers.get("paystack-signature");
	if (!header) return false;
	const fields = header.split(",").map((field) => field.trim());
	const times = fields.filter((field) => field.startsWith("t="));
	const time = times[0]?.slice(2);
	if (times.length !== 1 || !time || !/^\d+$/.test(time)) return false;
	const skew = Math.abs(Math.floor(receivedAt.getTime() / 1000) - Number(time));
	if (!Number.isFinite(skew) || skew > 300) return false;
	const expected = createHmac("sha512", webhookSecret)
		.update(`${time}.`)
		.update(body)
		.digest();
	return fields.some((field) => {
		const [, signature] = /^v1=whk_[^:,\s]+:([0-9a-f]{128})$/.exec(field) ?? [];
		return matches(signature ?? null, expected);
	});
}

export function callbacks(
	connection: Connection,
): CallbackHandlers<typeof routes> {
	const { key, account, mode, config } = connection;
	const provider = { provider: key, callbackType: "webhook" };
	return {
		webhook: {
			verify(request) {
				if (authentic(request, config)) return true;
				const error = apiErrors.PAYSTACK_INVALID_SIGNATURE;
				defineProviderLog({
					provider,
					action: "paystack.webhook.verify",
					outcome: "ignored",
					error,
				}).warn(error.message);
				return false;
			},
			handle({ body }) {
				const response = new Response(null, { status: 200 });
				const ignored = { response, eventId: null, facts: [] };
				const message = parsePayload(body, notice);
				if (!message) return ignored;
				const { event, data } = message;
				const charge = event === "charge.success";
				const record = charge
					? chargeIdentity.safeParse(data).data
					: refundHint.safeParse(data).data;
				const reference =
					record &&
					("metadata" in record
						? record.reference
						: (record.refund_reference ?? record.reference));
				const log = defineProviderLog({
					provider: { provider: key, callbackType: event },
					action: "paystack.webhook.handle",
				});
				if (!record || !reference) {
					const error = apiErrors.PAYSTACK_INVALID_WEBHOOK;
					log.warn(error.message, { error, outcome: "ignored" });
					return ignored;
				}
				const tag = "metadata" in record ? record.metadata.senly : undefined;
				if (
					(record.domain !== undefined && record.domain !== mode) ||
					(record.integration !== undefined &&
						record.integration !== account) ||
					(record.reference && record.reference !== reference) ||
					(tag !== undefined && tag !== connection.tag(reference))
				) {
					const error = apiErrors.PAYSTACK_WEBHOOK_MISMATCH;
					log.warn(error.message, { error, outcome: "ignored" });
					return ignored;
				}

				const evidence =
					"metadata" in record
						? tag
							? (record.id ?? "charge.success")
							: undefined
						: record.refund_id;
				return {
					response,
					eventId: evidence
						? `${event}:${reference}:${evidence}`
						: `${event}:${reference}`,
					evidence,
					reference,
					facts: [
						{
							type: charge ? "attempt_hint" : "refund_hint",
							providerReference: reference,
						},
					],
				};
			},
		},
	};
}
