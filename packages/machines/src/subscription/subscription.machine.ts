import { SubscriptionStatus } from "@senly/shared";
import { setup } from "xstate";

export const subscriptionMachine = setup({
	types: {} as { events: SubscriptionEvent },
}).createMachine({
	id: "subscription",
	initial: SubscriptionStatus.INCOMPLETE,
	states: {
		[SubscriptionStatus.INCOMPLETE]: {
			on: {
				PAYMENT_SUCCEEDED: SubscriptionStatus.ACTIVE,
				TRIAL_START: SubscriptionStatus.TRIALING,
				PAYMENT_FAILED: SubscriptionStatus.INCOMPLETE,
				EXPIRE: SubscriptionStatus.INCOMPLETE_EXPIRED,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.INCOMPLETE_EXPIRED]: {
			type: "final",
		},
		[SubscriptionStatus.TRIALING]: {
			on: {
				TRIAL_END_PAYMENT_SUCCEEDED: SubscriptionStatus.ACTIVE,
				TRIAL_END_PAYMENT_FAILED: SubscriptionStatus.PAST_DUE,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.ACTIVE]: {
			on: {
				PAYMENT_FAILED: SubscriptionStatus.PAST_DUE,
				CANCEL: SubscriptionStatus.CANCELED,
				PAUSE: SubscriptionStatus.PAUSED,
			},
		},
		[SubscriptionStatus.PAST_DUE]: {
			on: {
				PAYMENT_SUCCEEDED: SubscriptionStatus.ACTIVE,
				CANCEL: SubscriptionStatus.CANCELED,
				MARK_UNPAID: SubscriptionStatus.UNPAID,
			},
		},
		[SubscriptionStatus.UNPAID]: {
			on: {
				PAYMENT_SUCCEEDED: SubscriptionStatus.ACTIVE,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.PAUSED]: {
			on: {
				RESUME: SubscriptionStatus.ACTIVE,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type SubscriptionEvent =
	| { type: "PAYMENT_SUCCEEDED" }
	| { type: "PAYMENT_FAILED" }
	| { type: "TRIAL_START" }
	| { type: "TRIAL_END_PAYMENT_SUCCEEDED" }
	| { type: "TRIAL_END_PAYMENT_FAILED" }
	| { type: "CANCEL" }
	| { type: "PAUSE" }
	| { type: "RESUME" }
	| { type: "EXPIRE" }
	| { type: "MARK_UNPAID" };
