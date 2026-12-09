import { PaymentIntentStatus } from "@senly/shared";
import { setup } from "xstate";

const CONFIRMED =
	"the payment intent is confirmed and an M-PESA prompt is requested";
const CANCELED =
	"the payment intent is canceled, or its invoice is voided or paid another way";
const UPDATED = "its amount, phone number, description or metadata changes";
const SUCCEEDED = "M-PESA confirms the payment from the prompt or by paybill";
const SUCCEEDED_LATE = "M-PESA later confirms the payment from the prompt";
const FAILED = "dunning gives up on the payment intent or it fails permanently";
const ATTEMPT_FAILED =
	"a payment attempt fails, so the payment intent returns to confirmation for another attempt";

interface PaymentIntentMachineTypes {
	events?: PaymentIntentEvent;
}

const paymentIntentMachineTypes: PaymentIntentMachineTypes = {};

export const paymentIntentMachine = setup({
	types: paymentIntentMachineTypes,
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
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: SUCCEEDED,
				},
				PAYMENT_FAILED: {
					target: PaymentIntentStatus.FAILED,
					description: FAILED,
				},
				TRANSFER_INSTRUCTIONS_ISSUED: {
					target: PaymentIntentStatus.REQUIRES_ACTION,
					description:
						"the payment intent is confirmed and the payer is given transfer instructions",
				},
			},
		},
		[PaymentIntentStatus.PROCESSING]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: SUCCEEDED,
				},
				PAYMENT_FAILED: {
					target: PaymentIntentStatus.FAILED,
					description: FAILED,
				},
				ATTEMPT_FAILED: {
					target: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					description: ATTEMPT_FAILED,
				},
				INITIATION_UNSENT: {
					target: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					description:
						"a prompt from the confirm API or an automatic subscription charge fails before it is sent",
				},
				CANCEL: {
					target: PaymentIntentStatus.CANCELED,
					description:
						"the payment intent is canceled, or its invoice is paid by paybill",
				},
				TRANSFER_DROPPED: {
					target: PaymentIntentStatus.REQUIRES_ACTION,
					description:
						"a transfer seen for the payment intent is dropped before it is final",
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
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: SUCCEEDED,
				},
				PAYMENT_FAILED: {
					target: PaymentIntentStatus.FAILED,
					description: FAILED,
				},
				ATTEMPT_FAILED: {
					target: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					description: ATTEMPT_FAILED,
				},
				TRANSFER_FAILED: {
					target: PaymentIntentStatus.REQUIRES_CONFIRMATION,
					description:
						"the payer's transfer attempt fails, so the payment intent can be confirmed again",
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
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: SUCCEEDED_LATE,
				},
			},
		},
		[PaymentIntentStatus.CANCELED]: {
			on: {
				PAYMENT_SUCCEEDED: {
					target: PaymentIntentStatus.SUCCEEDED,
					description: SUCCEEDED_LATE,
				},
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
	| { type: "ATTEMPT_FAILED" }
	| { type: "INITIATION_UNSENT" }
	| { type: "TRANSFER_INSTRUCTIONS_ISSUED" }
	| { type: "TRANSFER_DROPPED" }
	| { type: "TRANSFER_FAILED" };
