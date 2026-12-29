import { timingSafeEqual } from "node:crypto";

import * as z from "zod";

import {
	type CallbackHandlers,
	defineCallback,
	defineProviderLog,
} from "../index";
import type { Connection } from "./client";
import { apiErrors } from "./errors";
import { identifier, payload } from "./records";

export const routes = {
	webhook: defineCallback({
		type: "event",
		method: "POST",
		path: "/webhook",
		relay: { delivery: "forward" },
	}),
};

const charge = z.object({
	event: z.literal("charge.completed"),
	data: z.object({
		id: identifier,
		account_id: identifier.optional(),
		tx_ref: z.string().min(1),
		status: z.enum(["successful", "failed", "pending", "cancelled", "expired"]),
	}),
});
const refunded = z
	.object({
		id: identifier,
		status: z.string().regex(/^[a-z_-]{1,64}$/),
		AccountId: identifier.optional(),
		account_id: identifier.optional(),
		comment: z.string().nullish(),
		comments: z.string().nullish(),
	})
	.refine((data) => !!(data.AccountId || data.account_id));
const notification = z.union([
	charge.transform(({ data }) => data),
	refunded.and(
		z.object({ event: z.never().optional(), FlwRef: z.string().min(1) }),
	),
	z
		.object({
			event: z.enum(["refund.completed", "refund.failed"]),
			data: refunded,
		})
		.transform((value) => value.data),
]);

export function callbacks(
	connection: Connection,
): CallbackHandlers<typeof routes> {
	const { key, account, config } = connection;
	const provider = { provider: key, callbackType: "webhook" };
	const secret = Buffer.from(config.webhookSecret);

	return {
		webhook: {
			verify({ headers }) {
				const value = Buffer.from(headers.get("verif-hash") ?? "");
				if (value.length === secret.length && timingSafeEqual(value, secret))
					return true;
				const error = apiErrors.FLUTTERWAVE_INVALID_SIGNATURE;
				defineProviderLog({
					action: "flutterwave.webhook.verify",
					provider,
					outcome: "ignored",
					error,
				}).warn(error.message);
				return false;
			},
			handle({ body }) {
				const response = new Response(null, { status: 200 });
				const log = defineProviderLog({
					action: "flutterwave.webhook.handle",
					provider,
				});
				const ignore = (error: (typeof apiErrors)[keyof typeof apiErrors]) => {
					log.warn(error.message, { outcome: "ignored", error });
					return { response, eventId: null, facts: [] };
				};
				const data = payload(body, notification);
				if (!data) return ignore(apiErrors.FLUTTERWAVE_INVALID_WEBHOOK);
				if ("tx_ref" in data) {
					const { id, status, tx_ref, account_id } = data;
					const reference = connection.localReference("collect", tx_ref);
					if (!reference || (account_id && account_id !== account))
						return ignore(apiErrors.FLUTTERWAVE_WEBHOOK_MISMATCH);
					return {
						response,
						eventId: `charge:${id}:${status}`,
						reference,
						evidence: status === "successful" ? id : undefined,
						facts: [{ type: "attempt_hint", providerReference: tx_ref }],
					};
				}

				const { id, status, comment, comments, AccountId, account_id } = data;
				const tag = comment ?? comments;
				const reference =
					tag == null ? undefined : connection.localReference("refund", tag);
				if (
					(AccountId && AccountId !== account) ||
					(account_id && account_id !== account) ||
					(comment != null && comments != null && comment !== comments) ||
					(tag != null && !reference)
				)
					return ignore(apiErrors.FLUTTERWAVE_WEBHOOK_MISMATCH);
				return {
					response,
					eventId: `refund:${id}:${status}`,
					reference,
					evidence: id,
					facts: [{ type: "refund_hint", providerReference: id }],
				};
			},
		},
	};
}
