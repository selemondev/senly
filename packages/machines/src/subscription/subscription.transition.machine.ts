import { SubscriptionStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { SubscriptionEvent } from "./subscription.machine";
import { subscriptionMachine } from "./subscription.machine";

export const subscriptionLifecycle = defineLifecycle<
	SubscriptionStatus,
	SubscriptionEvent
>({
	machine: subscriptionMachine,
	name: "subscription",
	subject: "a subscription",
	alsoCreatedIn: [SubscriptionStatus.TRIALING, SubscriptionStatus.ACTIVE],
	errors: {
		[`CANCEL:${SubscriptionStatus.CANCELED}`]: {
			message: "Subscription is already canceled",
			code: "SUBSCRIPTION_ALREADY_CANCELED",
			status: 409,
		},
		[`PAUSE:${SubscriptionStatus.PAUSED}`]: {
			message: "Subscription is already paused",
			code: "SUBSCRIPTION_ALREADY_PAUSED",
			status: 409,
		},
		[`RESUME:${SubscriptionStatus.CANCELED}`]: {
			message: "Cannot resume a canceled subscription",
			code: "SUBSCRIPTION_ALREADY_CANCELED",
			status: 409,
		},
		[`RESUME:${SubscriptionStatus.ACTIVE}`]: {
			message: "Subscription is not paused",
			code: "SUBSCRIPTION_NOT_PAUSED",
			status: 409,
		},
		[`PAUSE:${SubscriptionStatus.CANCELED}`]: {
			message: "Cannot pause a canceled subscription",
			code: "SUBSCRIPTION_ALREADY_CANCELED",
			status: 409,
		},
	},
});

export const transitionSubscription = subscriptionLifecycle.transition;

export const canTransitionSubscription = subscriptionLifecycle.can;
