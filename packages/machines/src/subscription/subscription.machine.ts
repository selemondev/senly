import { SubscriptionStatus } from "@senly/shared";
import { setup } from "xstate";

const CANCELED = "the subscription is canceled, at once or at the period end";
const OPEN_INVOICES_PAID =
	"a payment leaves no open automatically charged invoice with an amount due";
const CHARGE_FAILED = "an automatic charge for one of its invoices fails";
const DUNNING_ENDED = "dunning ends with an invoice still unpaid";

interface SubscriptionMachineTypes {
	events?: SubscriptionEvent;
}

const subscriptionMachineTypes: SubscriptionMachineTypes = {};

export const subscriptionMachine = setup({
	types: subscriptionMachineTypes,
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
				PAYMENT_SUCCEEDED: {
					target: SubscriptionStatus.ACTIVE,
					description:
						"its first invoice is paid, or it is created with nothing to charge",
				},
				EXPIRE: {
					target: SubscriptionStatus.INCOMPLETE_EXPIRED,
					description:
						"its first invoice is still unpaid when the payment window closes, or its checkout session expires",
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
			},
		},
		[SubscriptionStatus.INCOMPLETE_EXPIRED]: {
			type: "final",
		},
		[SubscriptionStatus.TRIALING]: {
			on: {
				TRIAL_END: {
					target: SubscriptionStatus.ACTIVE,
					description: "the trial ends",
				},
				TRIAL_END_PAYMENT_FAILED: {
					target: SubscriptionStatus.PAST_DUE,
					description: CHARGE_FAILED,
				},
				CANCEL: { target: SubscriptionStatus.CANCELED, description: CANCELED },
			},
		},
		[SubscriptionStatus.ACTIVE]: {
			on: {
				PAYMENT_FAILED: {
					target: SubscriptionStatus.PAST_DUE,
					description: CHARGE_FAILED,
				},
				MARK_UNPAID: {
					target: SubscriptionStatus.UNPAID,
					description: DUNNING_ENDED,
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
					description: DUNNING_ENDED,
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
				RESUME: [
					{
						target: SubscriptionStatus.TRIALING,
						guard: "trialRemaining",
						description: "the subscription is resumed before its trial ends",
					},
					{
						target: SubscriptionStatus.ACTIVE,
						description: "the subscription is resumed",
					},
				],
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
	| { type: "TRIAL_END" }
	| { type: "TRIAL_END_PAYMENT_FAILED" }
	| { type: "CANCEL" }
	| { type: "PAUSE" }
	| { type: "RESUME"; trialRemaining?: boolean }
	| { type: "EXPIRE" }
	| { type: "MARK_UNPAID" };
