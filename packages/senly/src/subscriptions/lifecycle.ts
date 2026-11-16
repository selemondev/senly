import type { SubscriptionEvent } from "@senly/machines/subscription/subscription.machine";
import { subscriptionLifecycle } from "@senly/machines/subscription/subscription.transition.machine";
import { SubscriptionStatus } from "@senly/shared";

export const SUBSCRIPTION_PAYMENT_SUCCEEDED_SOURCES =
	subscriptionLifecycle.sources({ type: "PAYMENT_SUCCEEDED" });

export const SUBSCRIPTION_CANCEL_SOURCES = subscriptionLifecycle.sources({
	type: "CANCEL",
});

export const SUBSCRIPTION_PAUSE_SOURCES = subscriptionLifecycle.sources({
	type: "PAUSE",
});

export const SUBSCRIPTION_RESUME_SOURCES = subscriptionLifecycle.sources({
	type: "RESUME",
});

export const SUBSCRIPTION_TRIAL_END_SOURCES = subscriptionLifecycle.sources({
	type: "TRIAL_END",
});

export const SUBSCRIPTION_EXPIRE_SOURCES = subscriptionLifecycle.sources({
	type: "EXPIRE",
});

export const SUBSCRIPTION_MARK_UNPAID_SOURCES = subscriptionLifecycle.sources({
	type: "MARK_UNPAID",
});

export const SCHEDULED_CANCEL_SOURCES = [
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.PAST_DUE,
];

export const DUNNING_EXHAUSTED_UNPAID_SOURCES = [SubscriptionStatus.PAST_DUE];

export const ENDED_SUBSCRIPTION_STATUSES = subscriptionLifecycle
	.graph()
	.states.filter((state) => state.final)
	.map((state) => state.status);

export const ENTITLED_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
	SubscriptionStatus.ACTIVE,
	SubscriptionStatus.TRIALING,
	SubscriptionStatus.PAST_DUE,
]);

const SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set(
	subscriptionLifecycle.statuses,
);

const isSubscriptionStatus = (status: string): status is SubscriptionStatus =>
	SUBSCRIPTION_STATUSES.has(status);

export const canApplySubscriptionEvent = (
	status: string,
	event: SubscriptionEvent,
): status is SubscriptionStatus =>
	isSubscriptionStatus(status) && subscriptionLifecycle.can(status, event);
