import { CollectionMethod, EventsEnum } from "@senly/shared";
import type { Job } from "bullmq";

import { emitEvent } from "@/core/api/utils/emit-events";
import { buildEventData } from "@/core/api/utils/event-schema";
import { generateEventIdempotencyKey } from "@/core/api/utils/generate-event-idempotency-key";
import { runPostCommitEffects } from "@/core/api/utils/post-commit-effects";
import { atomicStateChange } from "@/core/atom/atomic-state-change";
import { now, runWithClock } from "@/core/context/clock";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import {
	enqueueEmail,
	enqueueSubscriptionReminder,
} from "@/core/queue/queues/jobs";
import { PUBLISHED_CURRENCY } from "@/core/schemas";
import {
	claimReminder,
	findDueReminders,
	reminderIsCurrent,
	resolveReminderLeadDays,
	trialCancelsAtEnd,
} from "@/core/subscriptions/reminders";
import { resolveRowClock } from "@/core/test-clocks/resolve-clock";
import type { InternalAdapter, PaymentContext } from "@/core/types/context";
import type { DBAdapter } from "@/core/types/db/adapter";
import type {
	InternalQueues,
	SubscriptionJobData,
} from "@/core/types/queues.interface";
import type { ApiVersion } from "@/core/utils/version";

export const enqueueDueSubscriptionReminders = async (
	context: PaymentContext,
	adapter: DBAdapter,
	queues: InternalQueues,
	limit: number,
) => {
	const due = await findDueReminders(
		getAdapterOperations(adapter),
		resolveReminderLeadDays(context.options),
		now(),
		limit,
	);
	for (const reminder of due) {
		await enqueueSubscriptionReminder(queues, {
			subscription_id: reminder.subscription_id,
			kind: reminder.kind,
			period_end: reminder.period_end.toISOString(),
		});
	}
	return { due: due.length, enqueued: due.length };
};

export const handleSubscriptionReminder = async (
	context: PaymentContext,
	job: Job<SubscriptionJobData>,
	internalAdapter: InternalAdapter,
	queues: InternalQueues,
	adapter: DBAdapter,
	apiVersion: ApiVersion,
) => {
	const { data } = job.data as Extract<
		SubscriptionJobData,
		{ type: "reminder" }
	>;
	const subscription = await internalAdapter.findSubscriptionById(
		data.subscription_id,
	);
	if (!subscription) return;
	const periodEnd = new Date(data.period_end);
	const periodEndUnix = Math.floor(periodEnd.getTime() / 1000);
	const kind = data.kind;
	const eventType =
		kind === "trial"
			? EventsEnum.SUBSCRIPTION_TRIAL_WILL_END
			: EventsEnum.INVOICE_UPCOMING;

	await runWithClock(
		await resolveRowClock(internalAdapter, subscription.test_clock_id),
		async () => {
			if (
				!reminderIsCurrent(kind, subscription, periodEndUnix) ||
				periodEnd.getTime() <= now().getTime() ||
				(kind === "renewal" &&
					resolveReminderLeadDays(context.options).upcomingRenewalDays ===
						false)
			) {
				return;
			}

			const amountDue = await internalAdapter.estimateSubscriptionRenewalAmount(
				subscription.id,
			);
			const customer = await internalAdapter.findCustomerById(
				subscription.customer_id,
			);
			const cancelsAtEnd =
				kind === "trial" &&
				trialCancelsAtEnd(
					subscription,
					Boolean(customer?.default_payment_method),
				);
			const subscriptionId = stripPrefix(subscription.id);
			const requestId = `job:${job.id}`;
			const claimed = await atomicStateChange(adapter, internalAdapter, {
				requireTransaction: true,
				execute: async () =>
					(await claimReminder(
						getAdapterOperations(adapter),
						kind,
						subscriptionId,
						periodEnd,
					))
						? internalAdapter.findSubscriptionById(subscription.id)
						: null,
				event: (reminded) => {
					if (!reminded) return null;
					const fields = {
						object_type: "subscription",
						object_id: subscriptionId,
						api_version: apiVersion,
						request_id: requestId,
						idempotency_key: generateEventIdempotencyKey(
							eventType,
							`${subscriptionId}:${periodEndUnix}`,
						),
					};
					const currency =
						reminded.items[0]?.price.currency ?? PUBLISHED_CURRENCY;
					return kind === "trial"
						? {
								type: EventsEnum.SUBSCRIPTION_TRIAL_WILL_END,
								data: {
									subscription: reminded,
									cancels_at_trial_end: cancelsAtEnd,
									amount_due: amountDue,
									currency,
									renews_at: periodEndUnix,
								},
								...fields,
							}
						: {
								type: EventsEnum.INVOICE_UPCOMING,
								data: {
									subscription: reminded,
									amount_due: amountDue,
									currency,
									renews_at: periodEndUnix,
								},
								...fields,
							};
				},
			});
			const reminded = claimed.result;
			if (!reminded) return;

			await runPostCommitEffects(
				{ context: { ...context, requestId } },
				{
					event: claimed.event,
					scope: eventType,
					task: async () => {
						emitEvent(context, {
							type: eventType,
							data: buildEventData({
								domain: kind === "trial" ? "subscription" : "invoice",
								action: kind === "trial" ? "trial_will_end" : "upcoming",
								outcome: "info",
								resource: reminded,
								apiEvent: claimed.event
									? {
											id: claimed.event.id,
											type: claimed.event.type,
											objectType: claimed.event.object_type ?? null,
											objectId: claimed.event.object_id ?? null,
											apiVersion: claimed.event.api_version ?? null,
										}
									: null,
								details:
									kind === "trial"
										? {
												trial_end: periodEndUnix,
												cancels_at_trial_end: cancelsAtEnd,
												amount_due: amountDue,
												renews_at: periodEndUnix,
											}
										: { renews_at: periodEndUnix, amount_due: amountDue },
							}),
						});
					},
				},
			);

			if (!customer?.email) return;
			await enqueueEmail(
				queues,
				kind === "trial"
					? {
							type: "subscription.trial_ending",
							to: customer.email,
							customer_id: reminded.customer_id,
							data: {
								subscription_id: reminded.id,
								trial_end: periodEndUnix,
								cancels_at_end: cancelsAtEnd,
								amount_due: amountDue,
								charges_automatically:
									reminded.collection_method ===
									CollectionMethod.CHARGE_AUTOMATICALLY,
								time_zone: reminded.billing_time_zone,
							},
						}
					: {
							type: "invoice.upcoming",
							to: customer.email,
							customer_id: reminded.customer_id,
							data: {
								subscription_id: reminded.id,
								amount_due: amountDue,
								renews_at: periodEndUnix,
								time_zone: reminded.billing_time_zone,
							},
						},
				{
					jobId: `email-${kind}-reminder-${subscriptionId}-${periodEndUnix}`,
				},
			);
		},
	);
};
