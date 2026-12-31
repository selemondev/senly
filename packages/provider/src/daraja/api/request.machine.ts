import { setup } from "xstate";

export const REVERSAL_PATH = "/mpesa/reversal/v1/request";
export const PAYOUT_PATH = "/mpesa/b2c/v3/paymentrequest";

export const refreshablePaths = {
	stkPush: "/mpesa/stkpush/v1/processrequest",
	stkQuery: "/mpesa/stkpushquery/v1/query",
	registerC2BUrls: "/mpesa/c2b/v2/registerurl",
	simulateC2B: "/mpesa/c2b/v2/simulate",
	registerPull: "/pulltransactions/v1/register",
	pullTransactions: "/pulltransactions/v1/query",
	transactionStatusQuery: "/mpesa/transactionstatus/v1/query",
	accountBalance: "/mpesa/accountbalance/v1/query",
} as const;
const canRefresh = new Set<string>(Object.values(refreshablePaths));

type RequestEvent = { type: "SEND" } | { type: "TOKEN_REJECTED"; path: string };

interface RequestTypes {
	events: RequestEvent;
}

export const requestMachine = setup({
	// SAFETY: XState uses this field only to infer event types.
	types: {} as RequestTypes,
}).createMachine({
	id: "darajaRequest",
	initial: "unsent",
	states: {
		unsent: { on: { SEND: "sent" } },
		sent: {
			on: {
				TOKEN_REJECTED: {
					guard: ({ event }) => canRefresh.has(event.path),
					target: "refreshing",
				},
			},
		},
		refreshing: { on: { SEND: "resent" } },
		resent: { type: "final" },
	},
});
