import { SubscriptionStatus } from "@senly/shared";
import { setup } from "xstate";

export const subscriptionMachine = setup({
	types: {} as { events: SubscriptionEvent },
	guards: {
		trialRemaining: ({ event }) =>
			event.type === "RESUME" && event.trialRemaining === true,
	},
}).createMachine({
	id: "subscription",
	initial: SubscriptionStatus.INCOMPLETE,
	states: {
		[SubscriptionStatus.INCOMPLETE]: {
			on: {
				PAYMENT_SUCCEEDED: SubscriptionStatus.ACTIVE,
				EXPIRE: SubscriptionStatus.INCOMPLETE_EXPIRED,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.INCOMPLETE_EXPIRED]: {
			type: "final",
		},
		[SubscriptionStatus.TRIALING]: {
			on: {
				TRIAL_END: SubscriptionStatus.ACTIVE,
				TRIAL_END_PAYMENT_FAILED: SubscriptionStatus.PAST_DUE,
				CANCEL: SubscriptionStatus.CANCELED,
			},
		},
		[SubscriptionStatus.ACTIVE]: {
			on: {
				PAYMENT_FAILED: SubscriptionStatus.PAST_DUE,
				MARK_UNPAID: SubscriptionStatus.UNPAID,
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
				RESUME: [
					{ target: SubscriptionStatus.TRIALING, guard: "trialRemaining" },
					{ target: SubscriptionStatus.ACTIVE },
				],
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
	| { type: "TRIAL_END" }
	| { type: "TRIAL_END_PAYMENT_FAILED" }
	| { type: "CANCEL" }
	| { type: "PAUSE" }
	| { type: "RESUME"; trialRemaining?: boolean }
	| { type: "EXPIRE" }
	| { type: "MARK_UNPAID" };
