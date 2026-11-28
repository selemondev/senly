import { setup } from "xstate";

export const REFUND_TRANSFER_STATES = [
	"awaiting_approval",
	"awaiting_transfer",
	"checking",
	"verified",
	"rejected",
	"missing",
] as const;

export type RefundTransferState = (typeof REFUND_TRANSFER_STATES)[number];

export type RefundTransferEvent =
	| { type: "APPROVE" }
	| { type: "ATTACH" }
	| { type: "VERIFY" }
	| { type: "REJECT" }
	| { type: "MISS" };

type RefundTransferTypes = { events: RefundTransferEvent };

export const refundTransferMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as RefundTransferTypes,
}).createMachine({
	id: "refund_transfer",
	initial: "awaiting_transfer",
	states: {
		awaiting_approval: {
			on: {
				APPROVE: {
					target: "awaiting_transfer",
					description:
						"another operator approves the refund, or its requester does after the wait",
				},
			},
		},
		awaiting_transfer: {
			on: {
				ATTACH: {
					target: "checking",
					description:
						"the merchant attaches the chain transfer that sent the refund",
				},
			},
		},
		checking: {
			on: {
				VERIFY: {
					target: "verified",
					description:
						"the attached transfer is final and matches the refund, so the refund succeeds",
				},
				REJECT: {
					target: "rejected",
					description:
						"the attached transfer does not match the refund or was reverted, so the refund fails",
				},
				MISS: {
					target: "missing",
					description:
						"the attached transfer is not found on chain in time, so the refund fails",
				},
			},
		},
		verified: {
			type: "final",
		},
		rejected: {
			on: {
				ATTACH: {
					target: "checking",
					description:
						"the merchant attaches another transfer to the failed refund",
				},
			},
		},
		missing: {
			on: {
				ATTACH: {
					target: "checking",
					description:
						"the merchant attaches another transfer to the failed refund",
				},
			},
		},
	},
});
