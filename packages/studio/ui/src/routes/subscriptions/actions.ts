import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";

/** `cancel_now` is the immediate cancel alone, for statuses a period-end cancel would never end. */
export type SubscriptionAction =
	| "cancel"
	| "cancel_now"
	| "keep"
	| "pause"
	| "resume";

export type SubscriptionActionOffer = {
	action: SubscriptionAction;
	disabledReason: string | null;
};

const offer = (action: SubscriptionAction): SubscriptionActionOffer => ({
	action,
	disabledReason: null,
});

/**
 * Mirrors `subscription.machine.ts`. Period-end cancel is offered only on active and trialing
 * subscriptions, the only statuses the renewal and trial-end jobs read; pause only from active.
 */
export const subscriptionActionsFor = (
	status: SubscriptionStatus,
	cancelAtPeriodEnd: boolean,
): SubscriptionActionOffer[] => {
	switch (status) {
		case "ACTIVE":
			return cancelAtPeriodEnd
				? [offer("keep"), offer("pause")]
				: [offer("cancel"), offer("pause")];
		case "TRIALING":
			return cancelAtPeriodEnd ? [offer("keep")] : [offer("cancel")];
		case "PAUSED":
			return [offer("resume"), offer("cancel_now")];
		case "PAST_DUE":
		case "UNPAID":
		case "INCOMPLETE":
			return [offer("cancel_now")];
		case "CANCELED":
		case "INCOMPLETE_EXPIRED":
			return [];
	}
};

/** The SDK leaves `cancel_at_period_end` set after a subscription ends, so ended ones are excluded. */
export const cancelsAtPeriodEnd = (subscription: {
	status: SubscriptionStatus;
	cancelAtPeriodEnd: boolean;
}): boolean =>
	subscription.cancelAtPeriodEnd &&
	subscription.status !== "CANCELED" &&
	subscription.status !== "INCOMPLETE_EXPIRED";
