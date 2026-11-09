import { PaymentIntentStatus } from "@senly/shared";
import { setup } from "xstate";

const CONFIRMED =
	"the payment intent is confirmed and an M-PESA prompt is requested";
const CANCELED =
	"the payment intent is canceled, or its invoice is voided or paid another way";
const UPDATED = "its amount, phone number, description or metadata changes";

export const paymentIntentMachine = setup({
	types: {} as { events: PaymentIntentEvent },
}).createMachine({
	id: "payment_intent",
	initial: PaymentIntentStatus.REQUIRES_CONFIRMATION,
	states: {
		[PaymentIntentStatus.REQUIRES_CONFIRMATION]: {
			on: {
				CONFIRM: {
					target: PaymentIntentStatus.PROCESSING,
					description: CONFIRMED,
				},
				CANCEL: { target: PaymentIntentStatus.CANCELED, description: CANCELED },
				UPDATE: {
					target: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					description: UPDATED,
				},
			},
		},
		[PaymentIntentStatus.PROCESSING]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: "M-PESA confirms the payment",
				},
				PAYMENT_FAILED: {
					target: PaymentIntentStatus.FAILED,
					description:
						"M-PESA reports the payment failed, or the prompt cannot be sent",
				},
				REQUIRES_ACTION: {
					target: PaymentIntentStatus.REQUIRES_ACTION,
					description: "M-PESA asks the customer for another step",
				},
				CANCEL: {
					target: PaymentIntentStatus.CANCELED,
					description:
						"the payment intent is canceled, or its invoice is paid by paybill",
				},
			},
		},
		[PaymentIntentStatus.REQUIRES_ACTION]: {
			on: {
				CONFIRM: {
					target: PaymentIntentStatus.PROCESSING,
					description: CONFIRMED,
				},
				CANCEL: { target: PaymentIntentStatus.CANCELED, description: CANCELED },
				UPDATE: {
					target: PaymentIntentStatus.REQUIRES_ACTION,
					description: UPDATED,
				},
			},
		},
		[PaymentIntentStatus.SUCCEEDED]: {
			type: "final",
		},
		[PaymentIntentStatus.FAILED]: {
			on: {
				CONFIRM: {
					target: PaymentIntentStatus.PROCESSING,
					description:
						"the payment intent is confirmed again and a new M-PESA prompt is requested",
				},
				CANCEL: { target: PaymentIntentStatus.CANCELED, description: CANCELED },
				UPDATE: { target: PaymentIntentStatus.FAILED, description: UPDATED },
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
