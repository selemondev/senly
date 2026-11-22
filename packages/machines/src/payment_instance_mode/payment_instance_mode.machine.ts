import { setup } from "xstate";

interface PaymentInstanceModeTypes {
	events: PaymentInstanceModeEvent;
}

export const paymentInstanceModeMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as PaymentInstanceModeTypes,
}).createMachine({
	id: "payment_instance_mode",
	initial: "unset",
	states: {
		unset: {
			on: {
				STAMP_TEST: {
					target: "test",
					description:
						"the first payment attempt or receipt off a test clock is saved with test credentials, a payment attempt on a test clock first settles, or a database that already holds payments first starts with test credentials",
				},
				STAMP_LIVE: {
					target: "live",
					description:
						"the first payment attempt or receipt off a test clock is saved, or a database that already holds payments first starts, with live credentials",
				},
			},
		},
		test: {
			type: "final",
		},
		live: {
			type: "final",
		},
	},
});

/** The mode a database takes payments in, read from its `payment_instance_state` row; `unset` until the row exists. */
export type PaymentInstanceModeState = "unset" | "test" | "live";

export type PaymentInstanceModeEvent =
	| { type: "STAMP_TEST" }
	| { type: "STAMP_LIVE" };
