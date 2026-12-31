import { createHash } from "node:crypto";

import { E164_PHONE_PATTERN, EventsEnum } from "@senly/shared";
import * as z from "zod";

import { stripPrefix } from "../db/utils";
import { billingWriterNames } from "../notifications/writers";
import { enqueueSms } from "../queue/queues/jobs";
import type { EventResponse } from "../schemas";
import { openSecret, sealSecret } from "../security/secret-box";
import type { InternalAdapter, PaymentContext } from "../types/context";
import type { SmsJobData } from "./sender";

type BillingJob = Exclude<
	SmsJobData,
	{ type: "usage_alert.threshold_reached" }
>;
type BillingNotice = {
	[K in BillingJob["type"]]: Omit<
		Extract<BillingJob, { type: K }>,
		"to" | "delivery_id"
	>;
}[BillingJob["type"]];
type Routing = Pick<PaymentContext, "internalQueues"> & {
	options?: Pick<PaymentContext["options"], "smsWriters">;
};
type Context = Routing & {
	secret?: string;
	logger?: PaymentContext["logger"];
	internalAdapter: Pick<InternalAdapter, "findCustomerById">;
};
export function billingSmsEnabled(
	context: Routing,
	name: (typeof billingWriterNames)[BillingJob["type"]],
) {
	return Boolean(
		context.internalQueues?.sms && context.options?.smsWriters?.[name],
	);
}

export type SealedBillingSms = {
	source: "billing";
	type: BillingJob["type"];
	sealed: string;
};
export type BillingSms = BillingJob & { source: "billing"; expiresAt?: number };
export async function enqueueBillingSms(
	context: Context,
	notice: BillingNotice,
	key: string,
	customer?: { phone_number?: string | null } | null,
	expiresAt?: number,
): Promise<boolean> {
	const queues = context.internalQueues;
	if (
		!queues ||
		!context.secret ||
		!billingSmsEnabled(context, billingWriterNames[notice.type])
	)
		return false;
	try {
		const recipient =
			customer === undefined
				? await context.internalAdapter.findCustomerById(
						stripPrefix(notice.customer_id),
					)
				: customer;
		const to = recipient?.phone_number;
		if (!to || !E164_PHONE_PATTERN.test(to)) return false;
		const id =
			"sms-billing-" +
			createHash("sha256")
				.update(JSON.stringify([notice.type, notice.customer_id, key]))
				.digest("hex");
		const payload: BillingSms = { ...notice, to, source: "billing", expiresAt };
		const sealed = sealSecret(JSON.stringify({ id, payload }), context.secret);
		return !!(await enqueueSms(
			queues,
			{ source: "billing", type: notice.type, sealed },
			id,
		));
	} catch {
		context.logger?.warn("Could not queue a customer billing SMS.", {
			details: { eventType: notice.type },
		});
		return false;
	}
}

export function readBillingSms(
	context: Routing & { secret: string },
	job: SealedBillingSms,
	id: string | undefined,
) {
	if (!billingSmsEnabled(context, billingWriterNames[job.type])) return null;
	const saved: { id: string; payload: BillingSms } = JSON.parse(
		openSecret(job.sealed, context.secret),
	);
	if (
		!id ||
		saved.id !== id ||
		saved.payload.source !== "billing" ||
		saved.payload.type !== job.type
	)
		throw new Error("Invalid billing SMS.");
	return saved.payload;
}

const cancellation = z.object({
	subscription: z.object({
		id: z.string(),
		customer_id: z.string(),
		status: z.string(),
		cancel_at_period_end: z.boolean(),
		cancel_at: z.number().nullable(),
		current_period_end: z.number(),
		billing_time_zone: z.string(),
	}),
	previous_attributes: z
		.object({
			cancel_at_period_end: z.boolean().optional(),
			cancel_at: z.number().nullable().optional(),
		})
		.optional(),
});

export function cancellationSms(
	context: Context,
	event: Pick<EventResponse, "id" | "data" | "type">,
) {
	const ended = event.type === EventsEnum.SUBSCRIPTION_CANCELED;
	if (
		!billingSmsEnabled(
			context,
			ended ? "subscriptionCanceled" : "subscriptionCancelScheduled",
		)
	)
		return;
	const parsed = cancellation.safeParse(event.data);
	if (!parsed.success) return;
	const { subscription, previous_attributes: before } = parsed.data;
	const customer_id = subscription.customer_id;
	const subscription_id = subscription.id;
	if (ended && subscription.status === "CANCELED")
		return enqueueBillingSms(
			context,
			{ type: "subscription.canceled", customer_id, data: { subscription_id } },
			event.id,
		);
	if (
		!ended &&
		before &&
		subscription.cancel_at_period_end &&
		before.cancel_at_period_end === false
	)
		return enqueueBillingSms(
			context,
			{
				type: "subscription.cancel_scheduled",
				customer_id,
				data: {
					subscription_id,
					cancel_at: subscription.cancel_at ?? subscription.current_period_end,
					time_zone: subscription.billing_time_zone,
				},
			},
			event.id,
		);
}
