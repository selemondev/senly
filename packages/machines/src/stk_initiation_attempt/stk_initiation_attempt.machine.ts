import { setup } from "xstate";

export const stkInitiationAttemptMachine = setup({
	types: {} as { events: StkInitiationAttemptEvent },
}).createMachine({
	id: "stk_initiation_attempt",
	initial: "not_sent",
	states: {
		not_sent: {
			on: {
				CLAIM: "sent_without_prompt",
				SUPERSEDE: "superseded",
			},
		},
		sent_without_prompt: {
			on: {
				RELEASE: "not_sent",
				OUTCOME_UNKNOWN: "outcome_unknown",
				PROMPT_STORED: "prompt_stored",
				SUPERSEDE: "superseded",
			},
		},
		outcome_unknown: {
			on: {
				RELEASE: "not_sent",
				OUTCOME_UNKNOWN: "outcome_unknown",
				PROMPT_STORED: "prompt_stored",
				SUPERSEDE: "superseded",
			},
		},
		prompt_stored: {
			on: {
				PROMPT_STORED: "prompt_stored",
				SUPERSEDE: "superseded",
			},
		},
		superseded: {
			on: {
				PROMPT_STORED: "superseded",
			},
		},
	},
});

/** The state of one STK push attempt of a PROCESSING payment intent, read from its provider metadata. */
export type StkInitiationAttemptState =
	| "not_sent"
	| "sent_without_prompt"
	| "outcome_unknown"
	| "prompt_stored"
	| "superseded";

export type StkInitiationAttemptEvent =
	| { type: "CLAIM" }
	| { type: "RELEASE" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "PROMPT_STORED" }
	| { type: "SUPERSEDE" };
