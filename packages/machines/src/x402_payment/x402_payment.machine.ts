import { setup } from "xstate";

export const X402_PAYMENT_STATES = [
	"VERIFIED",
	"CLAIMED",
	"SETTLING",
	"DELIVERED",
	"UNCONFIRMED",
	"UNDELIVERED",
	"VOIDED",
	"DELIVERY_LOST",
] as const;

export type X402PaymentState = (typeof X402_PAYMENT_STATES)[number];

export type X402PaymentEvent =
	| { type: "CLAIM" }
	| { type: "RELEASE" }
	| { type: "REQUEST_SETTLE" }
	| { type: "DELIVER" }
	| { type: "UNCONFIRM" }
	| { type: "SETTLED_UNDELIVERED" }
	| { type: "VOID" }
	| { type: "LOSE" };

/** An event that inserts an x402 payment row instead of moving an existing one. */
export type X402PaymentInsertEvent = { type: "SAVE" };

type X402PaymentTypes = { events: X402PaymentEvent };

const settledUndelivered = {
	target: "UNDELIVERED",
	description:
		"the transfer settles before any response was delivered, so the capture is held as a liability",
} as const;

const voided = {
	target: "VOIDED",
	description: "the attempt failed and the intent was canceled",
} as const;

export const x402PaymentMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as X402PaymentTypes,
}).createMachine({
	id: "x402_payment",
	initial: "VERIFIED",
	states: {
		VERIFIED: {
			on: {
				CLAIM: {
					target: "CLAIMED",
					description: "a presentation claims the payment to run the handler",
				},
				SETTLED_UNDELIVERED: settledUndelivered,
				VOID: voided,
			},
		},
		CLAIMED: {
			on: {
				RELEASE: {
					target: "VERIFIED",
					description:
						"the handler answered an error or the claim lapsed before settle was requested",
				},
				REQUEST_SETTLE: {
					target: "SETTLING",
					description: "the handler succeeded and settle is requested",
				},
				SETTLED_UNDELIVERED: settledUndelivered,
				VOID: voided,
			},
		},
		SETTLING: {
			on: {
				DELIVER: {
					target: "DELIVERED",
					description:
						"a detected transfer bound by its key confirms the payment and the response is delivered",
				},
				UNCONFIRM: {
					target: "UNCONFIRMED",
					description:
						"no detected transfer confirms the payment in time, so the response is withheld",
				},
				SETTLED_UNDELIVERED: settledUndelivered,
				VOID: voided,
			},
		},
		UNCONFIRMED: {
			on: {
				CLAIM: {
					target: "CLAIMED",
					description: "a retry of the same payload claims the payment again",
				},
				SETTLED_UNDELIVERED: settledUndelivered,
				VOID: voided,
			},
		},
		DELIVERED: {
			on: {
				LOSE: {
					target: "DELIVERY_LOST",
					description: "the delivered transfer dropped from the chain",
				},
			},
		},
		VOIDED: {
			on: {
				SETTLED_UNDELIVERED: settledUndelivered,
			},
		},
		UNDELIVERED: {
			type: "final",
		},
		DELIVERY_LOST: {
			on: {
				SETTLED_UNDELIVERED: {
					target: "UNDELIVERED",
					description:
						"the dropped transfer lands again after a reorg, so the new capture is held as a liability",
				},
			},
		},
	},
});
