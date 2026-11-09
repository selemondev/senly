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
			},
		},
		[PaymentIntentStatus.PROCESSING]: {
			on: {
				PAYMENT_SUCCEEDED: PaymentIntentStatus.SUCCEEDED,
				PAYMENT_FAILED: PaymentIntentStatus.FAILED,
				REQUIRES_ACTION: PaymentIntentStatus.REQUIRES_ACTION,
				CANCEL: PaymentIntentStatus.CANCELED,
			},
		},
		[PaymentIntentStatus.REQUIRES_ACTION]: {
			on: {
				CONFIRM: PaymentIntentStatus.PROCESSING,
				CANCEL: PaymentIntentStatus.CANCELED,
				UPDATE: PaymentIntentStatus.REQUIRES_ACTION,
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
			},
		},
		[PaymentIntentStatus.CANCELED]: {
			type: "final",
		},
	},
});

export type PaymentIntentEvent =
	| { type: "CONFIRM" }
	| { type: "CANCEL" }
	| { type: "UPDATE" }
	| { type: "PAYMENT_SUCCEEDED" }
	| { type: "PAYMENT_FAILED" }
	| { type: "REQUIRES_ACTION" };
