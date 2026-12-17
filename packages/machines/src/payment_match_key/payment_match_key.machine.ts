import { setup } from "xstate";

interface PaymentMatchKeyMachineTypes {
	events?: PaymentMatchKeyEvent;
}

const paymentMatchKeyMachineTypes: PaymentMatchKeyMachineTypes = {};

export const paymentMatchKeyMachine = setup({
	types: paymentMatchKeyMachineTypes,
	guards: {
		quarantineEnded: ({ event }) =>
			event.type === "FREE" &&
			event.quarantineUntil !== null &&
			event.quarantineUntil.getTime() <= event.now.getTime(),
	},
}).createMachine({
	id: "payment_match_key",
	initial: "held",
	states: {
		held: {
			on: {
				RELEASE: {
					target: "quarantined",
					description:
						"its attempt expires, so the key matches no new payment until its quarantine ends",
				},
			},
		},
		quarantined: {
			on: {
				FREE: {
					target: "free",
					guard: "quarantineEnded",
					description: "its quarantine has ended",
				},
			},
		},
		free: {
			type: "final",
		},
	},
});

/** The state of one payment match key, read from its `active` and `reserved` flags. */
export type PaymentMatchKeyState = "held" | "quarantined" | "free";

export type PaymentMatchKeyEvent =
	| { type: "RELEASE" }
	| { type: "FREE"; quarantineUntil: Date | null; now: Date };

/** An event that inserts a payment match key row instead of moving an existing one. */
export type PaymentMatchKeyInsertEvent = { type: "RESERVE" };
