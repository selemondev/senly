import { ProviderCallbackOutcome } from "@senly/shared";
import { setup } from "xstate";

export const providerCallbackOutcomeMachine = setup({
	types: {} as { events: ProviderCallbackOutcomeEvent },
}).createMachine({
	id: "providerCallbackOutcome",
	initial: ProviderCallbackOutcome.RECEIVED,
	states: {
		[ProviderCallbackOutcome.RECEIVED]: {
			on: {
				PROCESS: ProviderCallbackOutcome.PROCESSED,
				MARK_DUPLICATE: ProviderCallbackOutcome.DUPLICATE,
				MARK_UNMATCHED: ProviderCallbackOutcome.UNMATCHED,
				REFUSE: ProviderCallbackOutcome.REFUSED,
				DROP: ProviderCallbackOutcome.DROPPED,
				FAIL: ProviderCallbackOutcome.FAILED,
				RECORD_INTERIM_RESULT: ProviderCallbackOutcome.INTERIM_RESULT,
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
