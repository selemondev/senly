import type { SubscriptionEvent } from "@senly/machines/subscription/subscription.machine";
import {
	canTransitionSubscription,
	subscriptionLifecycle,
} from "@senly/machines/subscription/subscription.transition.machine";
import { SubscriptionStatus as LifecycleStatus } from "@senly/shared";
import type { Currency } from "@senly/shared";

import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";

export type SubscriptionAction =
	| "cancel"
	| "cancel_now"
	| "keep"
	| "pause"
	| "resume"
	| "threshold";

export type SubscriptionActionOffer = {
	action: SubscriptionAction;
	disabledReason: string | null;
};

export const MODIFIABLE_SUBSCRIPTION_STATUSES: Record<
	SubscriptionStatus,
	boolean
> = {
	INCOMPLETE: false,
	INCOMPLETE_EXPIRED: false,
	TRIALING: true,
	ACTIVE: true,
	PAST_DUE: false,
	CANCELED: false,
	UNPAID: false,
	PAUSED: false,
};

const offer = (action: SubscriptionAction): SubscriptionActionOffer => ({
	action,
	disabledReason: null,
});

const can = (
	status: SubscriptionStatus,
	type: SubscriptionEvent["type"],
): boolean => canTransitionSubscription(LifecycleStatus[status], { type });

export const subscriptionActionsFor = (
	status: SubscriptionStatus,
	cancelAtPeriodEnd: boolean,
	currency: Currency | null,
): SubscriptionActionOffer[] => {
	const modifiable = MODIFIABLE_SUBSCRIPTION_STATUSES[status];
	const offers: SubscriptionActionOffer[] = [];
	if (modifiable) offers.push(offer(cancelAtPeriodEnd ? "keep" : "cancel"));
	if (can(status, "PAUSE")) offers.push(offer("pause"));
	if (can(status, "RESUME")) offers.push(offer("resume"));
	if (modifiable) {
		offers.push({
			action: "threshold",
			disabledReason:
				currency === null
					? "A billing threshold needs a subscription currency."
					: null,
		});
	}
	if (!modifiable && can(status, "CANCEL")) offers.push(offer("cancel_now"));
	return offers;
};

const ENDED_STATUSES: ReadonlySet<string> = new Set(
	subscriptionLifecycle
		.graph()
		.states.filter((state) => state.final)
		.map((state) => state.status),
);

export const subscriptionEnded = (status: SubscriptionStatus): boolean =>
	ENDED_STATUSES.has(status);

export const cancelsAtPeriodEnd = (subscription: {
	status: SubscriptionStatus;
	cancelAtPeriodEnd: boolean;
}): boolean =>
	subscription.cancelAtPeriodEnd && !subscriptionEnded(subscription.status);
