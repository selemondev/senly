import { setup } from "xstate";

/** The `payment_receipts.status` values. */
export const PaymentReceiptStatus = {
	DETECTED: "DETECTED",
	FINAL: "FINAL",
	HELD: "HELD",
	SETTLED: "SETTLED",
	NEEDS_REVIEW: "NEEDS_REVIEW",
	UNMATCHED: "UNMATCHED",
	IGNORED: "IGNORED",
	DROPPED: "DROPPED",
} as const;

export type PaymentReceiptStatus =
	(typeof PaymentReceiptStatus)[keyof typeof PaymentReceiptStatus];

export type PaymentReceiptEvent =
	| { type: "SETTLE" }
	| { type: "NO_MATCH" }
	| { type: "REVIEW" };

interface PaymentReceiptTypes {
	events: PaymentReceiptEvent;
}

export const paymentReceiptMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as PaymentReceiptTypes,
}).createMachine({
	id: "payment_receipt",
	initial: PaymentReceiptStatus.DETECTED,
	states: {
		[PaymentReceiptStatus.DETECTED]: {
			on: {
				SETTLE: {
					target: PaymentReceiptStatus.SETTLED,
					description:
						"the payment is checked and posted to an intent, an invoice or the customer balance",
				},
				NO_MATCH: {
					target: PaymentReceiptStatus.UNMATCHED,
					description:
						"the payment is checked but no intent, invoice or customer balance takes it",
				},
				REVIEW: {
					target: PaymentReceiptStatus.NEEDS_REVIEW,
					description:
						"the verification schedule ends with no check that confirms the payment",
				},
			},
		},
		[PaymentReceiptStatus.FINAL]: {},
		[PaymentReceiptStatus.HELD]: {},
		[PaymentReceiptStatus.SETTLED]: { type: "final" },
		[PaymentReceiptStatus.NEEDS_REVIEW]: {},
		[PaymentReceiptStatus.UNMATCHED]: {
			on: {
				SETTLE: {
					target: PaymentReceiptStatus.SETTLED,
					description:
						"the payment is claimed by an intent or credited to the customer balance",
				},
			},
		},
		[PaymentReceiptStatus.IGNORED]: {},
		[PaymentReceiptStatus.DROPPED]: {},
	},
});
