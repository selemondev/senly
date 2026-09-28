import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";

/**
 * `cancel` asks at period end or now; `cancel_now` is the immediate cancel
 * alone, for statuses a period-end cancel would never end.
 */
export type SubscriptionAction =
	| "cancel"
	| "cancel_now"
	| "keep"
	| "pause"
	| "resume";

/** An action the page offers, with why it can't be pressed yet if it can't. */
export type SubscriptionActionOffer = {
	action: SubscriptionAction;
	disabledReason: string | null;
};

const offer = (action: SubscriptionAction): SubscriptionActionOffer => ({
	action,
	disabledReason: null,
});

/**
 * The actions `packages/machines/src/subscription/subscription.machine.ts`
 * allows from `status`, in the order the page shows them. A period-end
 * cancel is offered only on active and trialing subscriptions: the renewal
 * and trial-end jobs, the only code that ends one, read no other status.
 * Pause is offered only from active, the one status the machine pauses.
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
