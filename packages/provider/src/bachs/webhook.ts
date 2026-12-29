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
import { checkoutId, reference, refundId } from "./records";

export const routes = {
	webhook: defineCallback({ type: "event", method: "POST", path: "/webhook" }),
};

function authentic(
	{ headers, body, receivedAt }: CallbackRequest,
	secret: string,
) {
	const v2 = headers.get("x-bachs-signature-v2");
	let timestamp: string | undefined;
	const signatures: string[] = [];
	if (v2 === null) {
		timestamp = headers.get("x-bachs-timestamp") ?? undefined;
		signatures.push(headers.get("x-bachs-signature") ?? "");
	} else {
		for (const field of v2.split(",")) {
			const part = field.trim();
			if (part.startsWith("t=") && timestamp === undefined)
				timestamp = part.slice(2);
			else if (part.startsWith("v1=")) signatures.push(part.slice(3));
			else return false;
		}
	}
	if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length)
		return false;
	const skew = Math.abs(receivedAt.getTime() / 1000 - Number(timestamp));
	if (!Number.isFinite(skew) || skew > 300) return false;
	if (!signatures.every((value) => /^[0-9a-f]{64}$/i.test(value))) return false;
	const expected = createHmac("sha256", secret)
		.update(`${timestamp}.`)
		.update(body)
		.digest();
	return signatures.some((value) =>
		timingSafeEqual(expected, Buffer.from(value, "hex")),
	);
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const envelope = z.object({
	id: z
		.string()
		.max(255)
		.regex(/^evt_[a-zA-Z0-9_-]+$/),
	type: z.string(),
	organization_id: z.string(),
	account: z.string().optional(),
	livemode: z.boolean().optional(),
	created_at: z.iso.datetime({ offset: true }).optional(),
	data: z.unknown(),
});
const identity = z.object({
	reference: reference.nullish(),
	organization_id: z.string().optional(),
	withdrawal_id: z.null().optional(),
});
const notice = z.discriminatedUnion("type", [
	z.object({
		type: z.enum([
			"checkout.completed",
			"checkout.expired",
			"collection.succeeded",
			"collection.failed",
			"collection.underpaid",
		]),
		data: identity.extend({
			checkout_id: checkoutId,
			refund_id: z.null().optional(),
			mode: z.literal("payment").optional(),
			subscription: z.null().optional(),
			subscription_id: z.null().optional(),
			payment_status: z
				.string()
				.refine((value) => value !== "no_payment_required")
				.nullish(),
			charge: z.object({ organization_id: z.string().optional() }).nullish(),
		}),
	}),
	z.object({
		type: z.enum(["refund.created", "refund.paid", "refund.failed"]),
		data: identity.extend({
			refund_id: refundId,
			checkout_id: z.null().optional(),
		}),
	}),
]);

function readEvent(body: Uint8Array) {
	try {
		return envelope.safeParse(JSON.parse(decoder.decode(body))).data;
	} catch {
		return undefined;
	}
}

export function callbacks({
	key,
	mode,
	account,
	config,
}: Connection): CallbackHandlers<typeof routes> {
	const provider = { provider: key, callbackType: "webhook" };
	return {
		webhook: {
			verify(request) {
				if (authentic(request, config.webhookSecret)) return true;
				const error = apiErrors.BACHS_INVALID_SIGNATURE;
				defineProviderLog({
					action: "bachs.webhook.verify",
					provider,
					outcome: "ignored",
					error,
				}).warn(error.message);
				return false;
			},
			handle({ body }) {
				const response = new Response(null, { status: 200 });
				const ignored = { response, eventId: null, facts: [] };
				const log = defineProviderLog({
					action: "bachs.webhook.handle",
					provider,
				});
				const event = readEvent(body);
				if (!event) {
					const error = apiErrors.BACHS_INVALID_WEBHOOK;
					log.warn(error.message, { error, outcome: "ignored" });
					return ignored;
				}
				const record = notice.safeParse(event).data;
				if (!record) return ignored;
				const { data } = record;
				const chargeAccount =
					"charge" in data ? data.charge?.organization_id : undefined;
				if (
					event.organization_id !== account ||
					event.account !== undefined ||
					(event.livemode !== undefined &&
						event.livemode !== (mode === "live")) ||
					(data.organization_id !== undefined &&
						data.organization_id !== account) ||
					(chargeAccount !== undefined && chargeAccount !== account)
				) {
					const error = apiErrors.BACHS_WEBHOOK_MISMATCH;
					log.warn(error.message, { error, outcome: "ignored" });
					return ignored;
				}
				const fact =
					data.checkout_id != null
						? {
								type: "attempt_hint" as const,
								providerReference: data.checkout_id,
							}
						: {
								type: "refund_hint" as const,
								providerReference: data.refund_id,
							};
				return {
					response,
					eventId: event.id,
					reference: data.reference,
					evidence: fact.providerReference,
					facts: [fact],
				};
			},
		},
	};
}
