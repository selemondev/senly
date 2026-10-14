import type { SubscriptionStatus } from "../../../../src/lanes/domain/contract";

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

export const cancelsAtPeriodEnd = (subscription: {
	status: SubscriptionStatus;
	cancelAtPeriodEnd: boolean;
}): boolean =>
	subscription.cancelAtPeriodEnd &&
	subscription.status !== "CANCELED" &&
	subscription.status !== "INCOMPLETE_EXPIRED";
