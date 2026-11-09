import { ProviderCallbackOutcome } from "@senly/shared";
import { setup } from "xstate";

export const providerCallbackOutcomeMachine = setup({
	types: {} as { events: ProviderCallbackOutcomeEvent },
}).createMachine({
	id: "provider_callback_outcome",
	initial: ProviderCallbackOutcome.RECEIVED,
	states: {
		[ProviderCallbackOutcome.RECEIVED]: {
			on: {
				PROCESS: {
					target: ProviderCallbackOutcome.PROCESSED,
					description:
						"the callback settles its payment intent, refund or receipt, or C2B validation accepts the payment",
				},
				MARK_DUPLICATE: {
					target: ProviderCallbackOutcome.DUPLICATE,
					description:
						"M-PESA delivers a result already recorded for the same payment or reversal",
				},
				MARK_UNMATCHED: {
					target: ProviderCallbackOutcome.UNMATCHED,
					description:
						"the callback matches no payment intent, refund, invoice or status query",
				},
				REFUSE: {
					target: ProviderCallbackOutcome.REFUSED,
					description:
						"the callback fails its IP or token check, or its payment details are rejected",
				},
				DROP: {
					target: ProviderCallbackOutcome.DROPPED,
					description:
						"the STK result cannot be applied later, or M-PESA never confirms the C2B payment",
				},
				FAIL: {
					target: ProviderCallbackOutcome.FAILED,
					description:
						"the callback route returns an error, or applying the result fails on every retry",
				},
				RECORD_INTERIM_RESULT: {
					target: ProviderCallbackOutcome.INTERIM_RESULT,
					description:
						"M-PESA sends a Result whose ResultType marks it as not final",
				},
			},
		},
		[ProviderCallbackOutcome.PROCESSED]: { type: "final" },
		[ProviderCallbackOutcome.DUPLICATE]: { type: "final" },
		[ProviderCallbackOutcome.UNMATCHED]: { type: "final" },
		[ProviderCallbackOutcome.REFUSED]: { type: "final" },
		[ProviderCallbackOutcome.DROPPED]: { type: "final" },
		[ProviderCallbackOutcome.FAILED]: { type: "final" },
		[ProviderCallbackOutcome.INTERIM_RESULT]: { type: "final" },
	},
});

export type ProviderCallbackOutcomeEvent =
	| { type: "PROCESS" }
	| { type: "MARK_DUPLICATE" }
	| { type: "MARK_UNMATCHED" }
	| { type: "REFUSE" }
	| { type: "DROP" }
	| { type: "FAIL" }
	| { type: "RECORD_INTERIM_RESULT" };

/** A provider callback outcome a callback log row can settle on. */
export type SettledProviderCallbackOutcome = Exclude<
	ProviderCallbackOutcome,
	ProviderCallbackOutcome.RECEIVED
>;

/** The event that settles a received callback log row on each outcome. */
export const PROVIDER_CALLBACK_OUTCOME_EVENTS: Readonly<
	Record<SettledProviderCallbackOutcome, ProviderCallbackOutcomeEvent>
> = {
	[ProviderCallbackOutcome.PROCESSED]: { type: "PROCESS" },
	[ProviderCallbackOutcome.DUPLICATE]: { type: "MARK_DUPLICATE" },
	[ProviderCallbackOutcome.UNMATCHED]: { type: "MARK_UNMATCHED" },
	[ProviderCallbackOutcome.REFUSED]: { type: "REFUSE" },
	[ProviderCallbackOutcome.DROPPED]: { type: "DROP" },
	[ProviderCallbackOutcome.FAILED]: { type: "FAIL" },
	[ProviderCallbackOutcome.INTERIM_RESULT]: { type: "RECORD_INTERIM_RESULT" },
};
