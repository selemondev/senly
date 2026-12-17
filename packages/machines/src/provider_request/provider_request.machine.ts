import { setup } from "xstate";

export const ProviderRequestStatus = {
	NOT_SENT: "not_sent",
	SENT: "sent",
	OUTCOME_UNKNOWN: "outcome_unknown",
	ANSWERED: "answered",
	EXHAUSTED: "exhausted",
} as const;

export type ProviderRequestStatus =
	(typeof ProviderRequestStatus)[keyof typeof ProviderRequestStatus];

export type ProviderRequestEvent =
	| { type: "SEND" }
	| { type: "ANSWER" }
	| { type: "OUTCOME_UNKNOWN" }
	| { type: "RELEASE" }
	| { type: "EXHAUST" }
	| { type: "RESET" };

interface ProviderRequestTypes {
	events: ProviderRequestEvent;
}

export const providerRequestMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as ProviderRequestTypes,
}).createMachine({
	id: "provider_request",
	initial: ProviderRequestStatus.NOT_SENT,
	states: {
		[ProviderRequestStatus.NOT_SENT]: {
			on: {
				SEND: {
					target: ProviderRequestStatus.SENT,
					description:
						"core claims the request right before calling the provider",
				},
				EXHAUST: {
					target: ProviderRequestStatus.EXHAUSTED,
					description:
						"the send job exhausted retries before the request reached the provider",
				},
			},
		},
		[ProviderRequestStatus.SENT]: {
			on: {
				ANSWER: {
					target: ProviderRequestStatus.ANSWERED,
					description:
						"the provider accepted or definitively refused the request",
				},
				OUTCOME_UNKNOWN: {
					target: ProviderRequestStatus.OUTCOME_UNKNOWN,
					description:
						"the provider call threw, timed out, was aborted or returned an ambiguous answer; it is never sent again",
				},
				RELEASE: {
					target: ProviderRequestStatus.NOT_SENT,
					description:
						"the request was not sent to the provider and may be attempted again",
				},
			},
		},
		[ProviderRequestStatus.OUTCOME_UNKNOWN]: {
			on: {
				ANSWER: {
					target: ProviderRequestStatus.ANSWERED,
					description:
						"a later callback or status query resolved the ambiguous request",
				},
				OUTCOME_UNKNOWN: {
					target: ProviderRequestStatus.OUTCOME_UNKNOWN,
					description: "the request outcome remains unknown",
				},
				EXHAUST: {
					target: ProviderRequestStatus.EXHAUSTED,
					description:
						"the ambiguous request reached its check limit without a provider answer",
				},
			},
		},
		[ProviderRequestStatus.ANSWERED]: {
			on: {
				RESET: {
					target: ProviderRequestStatus.NOT_SENT,
					description:
						"a new processing attempt begins after a confirmed failure",
				},
			},
		},
		[ProviderRequestStatus.EXHAUSTED]: {
			on: {
				RESET: {
					target: ProviderRequestStatus.NOT_SENT,
					description:
						"a new processing attempt begins after an earlier attempt was exhausted",
				},
			},
		},
	},
});
