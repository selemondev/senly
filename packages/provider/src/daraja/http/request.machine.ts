import { setup } from "xstate";

export const REVERSAL_PATH = "/mpesa/reversal/v1/request";
export const PAYOUT_PATH = "/mpesa/b2c/v3/paymentrequest";

type RequestEvent = { type: "SEND" } | { type: "TOKEN_REJECTED"; path: string };

interface RequestTypes {
	events: RequestEvent;
}

export const requestMachine = setup({
	// SAFETY: XState uses this field only to infer event types.
	types: {} as RequestTypes,
}).createMachine({
	id: "daraja_request",
	initial: "unsent",
	states: {
		unsent: { on: { SEND: "sent" } },
		sent: {
			on: {
				TOKEN_REJECTED: {
					guard: ({ event }) =>
						event.path !== REVERSAL_PATH && event.path !== PAYOUT_PATH,
					target: "refreshing",
				},
			},
		},
		refreshing: { on: { SEND: "resent" } },
		resent: { type: "final" },
	},
});
