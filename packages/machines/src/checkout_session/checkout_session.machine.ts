import { CheckoutSessionStatus } from "@senly/shared";
import { setup } from "xstate";

export const checkoutSessionMachine = setup({
	types: {} as { events: CheckoutSessionEvent },
}).createMachine({
	id: "checkout_session",
	initial: CheckoutSessionStatus.OPEN,
	states: {
		[CheckoutSessionStatus.OPEN]: {
			on: {
				COMPLETE: {
					target: CheckoutSessionStatus.COMPLETE,
					description:
						"its payment succeeds, or a session with nothing to pay is submitted",
				},
				EXPIRE: {
					target: CheckoutSessionStatus.EXPIRED,
					description:
						"the session is expired, reaches its expiry time or loses its discount",
				},
			},
		},
		[CheckoutSessionStatus.COMPLETE]: {
			type: "final",
		},
		[CheckoutSessionStatus.EXPIRED]: {
			type: "final",
		},
	},
});

export type CheckoutSessionEvent = { type: "COMPLETE" } | { type: "EXPIRE" };
