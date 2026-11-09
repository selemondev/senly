import { PaymentIntentStatus } from "@senly/shared";
import { setup } from "xstate";

export const paymentIntentMachine = setup({
	types: {} as { events: PaymentIntentEvent },
}).createMachine({
	id: "payment_intent",
	initial: PaymentIntentStatus.REQUIRES_CONFIRMATION,
	states: {
		[PaymentIntentStatus.REQUIRES_CONFIRMATION]: {
			on: {
				CONFIRM: PaymentIntentStatus.PROCESSING,
				CANCEL: PaymentIntentStatus.CANCELED,
				UPDATE: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
				PAYMENT_FAILED: PaymentIntentStatus.FAILED,
			},
		},
		[PaymentIntentStatus.PROCESSING]: {
			on: {
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
				PAYMENT_FAILED: PaymentIntentStatus.FAILED,
				INITIATION_UNSENT: PaymentIntentStatus.REQUIRES_CONFIRMATION,
				CANCEL: PaymentIntentStatus.CANCELED,
			},
		},
		[PaymentIntentStatus.REQUIRES_ACTION]: {
			on: {
				CONFIRM: PaymentIntentStatus.PROCESSING,
				CANCEL: PaymentIntentStatus.CANCELED,
				UPDATE: PaymentIntentStatus.REQUIRES_ACTION,
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
				PAYMENT_FAILED: PaymentIntentStatus.FAILED,
			},
		},
		[PaymentIntentStatus.SUCCEEDED]: {
			type: "final",
		},
		[PaymentIntentStatus.FAILED]: {
			on: {
				CONFIRM: PaymentIntentStatus.PROCESSING,
				CANCEL: PaymentIntentStatus.CANCELED,
				UPDATE: PaymentIntentStatus.FAILED,
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
			},
		},
		[PaymentIntentStatus.CANCELED]: {
			on: {
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
			},
		},
	},
});

export type PaymentIntentEvent =
	| { type: "CONFIRM" }
	| { type: "CANCEL" }
	| { type: "UPDATE" }
	| { type: "PAYMENT_SUCCEEDED" }
	| { type: "PAYMENT_FAILED" }
	| { type: "INITIATION_UNSENT" };
