import * as z from "zod";

import {
	type CallbackHandlers,
	defineCallback,
	defineProviderLog,
} from "../index";
import type { Connection } from "./client";
import { apiErrors } from "./errors";

export const routes = {
	webhook: defineCallback({ type: "event", method: "POST", path: "/webhook" }),
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const tolerance = 300;
const envelope = z.object({
	object: z.literal("event"),
	id: z
		.string()
		.max(255)
		.regex(/^evt_[a-zA-Z0-9]+$/),
	type: z.string(),
	account: z.string().optional(),
	livemode: z.boolean(),
	data: z.object({ object: z.unknown() }),
});

export function callbacks(
	connection: Connection,
): CallbackHandlers<typeof routes> {
	const { config, key, mode, sdk, records } = connection;
	return {
		webhook: {
			async verify({ headers, body, receivedAt }) {
				const error = apiErrors.STRIPE_INVALID_SIGNATURE;
				try {
					const signature = headers.get("stripe-signature");
					if (!signature) throw new Error(error.message);
					const now = receivedAt.getTime();
					const times = signature.split(",").filter((s) => s.startsWith("t="));
					const seconds = times[0]?.slice(2);
					if (
						times.length !== 1 ||
						!seconds ||
						!/^\d+$/.test(seconds) ||
						!Number.isFinite(now) ||
						Math.abs(Math.floor(now / 1000) - Number(seconds)) > tolerance
					)
						throw new Error(error.message);
					await sdk.webhooks.constructEventAsync(
						decoder.decode(body),
						signature,
						config.webhookSecret,
						tolerance,
						undefined,
						now,
					);
					return true;
				} catch {
					defineProviderLog({
						provider: { provider: key, callbackType: "webhook" },
						action: "stripe.webhook.verify",
						outcome: "ignored",
						error,
					}).warn(error.message);
					return false;
				}
			},
			handle({ body }) {
				const response = new Response(null, { status: 200 });
				const ignored = { response, eventId: null, facts: [] };
				const { data: event } = envelope.safeParse(
					JSON.parse(decoder.decode(body)),
				);
				if (
					!event ||
					event.livemode !== (mode === "live") ||
					(event.account !== undefined && event.account !== config.accountId)
				)
					return ignored;
				const object = event.data.object;
				switch (event.type) {
					case "checkout.session.completed":
					case "checkout.session.expired":
					case "checkout.session.async_payment_succeeded":
					case "checkout.session.async_payment_failed": {
						const { data } = records.checkoutHint.safeParse(object);
						if (!data) return ignored;
						if (data.client_reference_id !== data.metadata.senly_reference) {
							const error = apiErrors.STRIPE_REFERENCE_MISMATCH;
							defineProviderLog({
								provider: {
									provider: key,
									callbackType: event.type,
									providerEventId: event.id,
								},
								action: "stripe.webhook.handle",
								outcome: "ignored",
								error,
							}).warn(error.message);
							return ignored;
						}
						return {
							response,
							eventId: event.id,
							reference: data.client_reference_id,
							evidence: data.id,
							facts: [{ type: "attempt_hint", providerReference: data.id }],
						};
					}
					case "refund.created":
					case "refund.updated":
					case "refund.failed": {
						const { data } = records.refundHint.safeParse(object);
						if (!data) return ignored;
						return {
							response,
							eventId: event.id,
							reference: data.metadata.senly_reference,
							evidence: data.id,
							facts: [{ type: "refund_hint", providerReference: data.id }],
						};
					}
					default:
						return ignored;
				}
			},
		},
	};
}
