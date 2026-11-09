import { SubscriptionStatus } from "@senly/shared";
import { setup } from "xstate";

const CANCELED = "the subscription is canceled, at once or at the period end";
const OPEN_INVOICES_PAID = "its last open invoice is paid";

export const subscriptionMachine = setup({
	types: {} as { events: SubscriptionEvent },
}).createMachine({
	id: "subscription",
	initial: SubscriptionStatus.INCOMPLETE,
	states: {
		[SubscriptionStatus.INCOMPLETE]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: SubscriptionStatus.ACTIVE,
					description: "its first invoice is paid",
				},
				TRIAL_START: {
					target: SubscriptionStatus.TRIALING,
					description: "a trial starts",
				},
				PAYMENT_FAILED: {
					target: SubscriptionStatus.INCOMPLETE,
					description: "a payment for its first invoice fails",
				},
				EXPIRE: {
					target: SubscriptionStatus.INCOMPLETE_EXPIRED,
					description:
						"its first invoice is still unpaid after 23 hours, or its checkout session expires",
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
			},
		},
		[SubscriptionStatus.INCOMPLETE_EXPIRED]: {
			type: "final",
		},
		[SubscriptionStatus.TRIALING]: {
			on: {
				TRIAL_END_PAYMENT_SUCCEEDED: {
					target: SubscriptionStatus.ACTIVE,
					description: "the trial ends",
				},
				TRIAL_END_PAYMENT_FAILED: {
					target: SubscriptionStatus.PAST_DUE,
					description: "an automatic charge for one of its invoices fails",
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
			},
		},
		[SubscriptionStatus.ACTIVE]: {
			on: {
				PAYMENT_FAILED: {
					target: SubscriptionStatus.PAST_DUE,
					description: "an automatic charge for one of its invoices fails",
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
				PAUSE: {
					target: SubscriptionStatus.PAUSED,
					description: "the subscription is paused",
				},
			},
		},
		[SubscriptionStatus.PAST_DUE]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: SubscriptionStatus.ACTIVE,
					description: OPEN_INVOICES_PAID,
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
				MARK_UNPAID: {
					target: SubscriptionStatus.UNPAID,
					description: "dunning ends with an invoice still unpaid",
				},
			},
		},
		[SubscriptionStatus.UNPAID]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: SubscriptionStatus.ACTIVE,
					description: OPEN_INVOICES_PAID,
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
			},
		},
		[SubscriptionStatus.PAUSED]: {
			on: {
				RESUME: {
					target: SubscriptionStatus.ACTIVE,
					description: "the subscription is resumed",
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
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
