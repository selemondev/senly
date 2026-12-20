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
	| { type: "HOLD" }
	| { type: "IGNORE" }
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
				HOLD: {
					target: PaymentReceiptStatus.HELD,
					description:
						"a short payment bound to a live attempt is held while waiting for the remainder",
				},
				IGNORE: {
					target: PaymentReceiptStatus.IGNORED,
					description:
						"a low-value transfer is recorded quietly without emitting a webhook event",
				},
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
		[PaymentReceiptStatus.FINAL]: { type: "final" },
		[PaymentReceiptStatus.HELD]: {
			on: {
				SETTLE: {
					target: PaymentReceiptStatus.SETTLED,
					description:
						"the held part payment completes its attempt or settles into customer balance on expiry",
				},
				NO_MATCH: {
					target: PaymentReceiptStatus.UNMATCHED,
					description: "the held payment is released without an intent match",
				},
			},
		},
		[PaymentReceiptStatus.SETTLED]: { type: "final" },
		[PaymentReceiptStatus.NEEDS_REVIEW]: {
			on: {
				HOLD: {
					target: PaymentReceiptStatus.HELD,
					description:
						"a reviewed short payment bound to a live attempt is held while waiting for the remainder",
				},
				IGNORE: {
					target: PaymentReceiptStatus.IGNORED,
					description:
						"a reviewed receipt is explicitly ignored by an operator",
				},
				SETTLE: {
					target: PaymentReceiptStatus.SETTLED,
					description:
						"a reviewed receipt is applied to an attempt or credited to a customer balance",
				},
			},
		},
		[PaymentReceiptStatus.UNMATCHED]: {
			on: {
				HOLD: {
					target: PaymentReceiptStatus.HELD,
					description:
						"a short final payment bound to a live attempt is held while waiting for the remainder",
				},
				IGNORE: {
					target: PaymentReceiptStatus.IGNORED,
					description:
						"a low-value transfer is recorded quietly without emitting a webhook event",
				},
				SETTLE: {
					target: PaymentReceiptStatus.SETTLED,
					description:
						"the payment is claimed by an intent or credited to the customer balance",
				},
			},
		},
		[PaymentReceiptStatus.IGNORED]: { type: "final" },
		[PaymentReceiptStatus.DROPPED]: { type: "final" },
	},
});
