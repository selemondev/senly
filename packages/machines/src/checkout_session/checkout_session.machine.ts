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
				COMPLETE: CheckoutSessionStatus.COMPLETE,
				EXPIRE: CheckoutSessionStatus.EXPIRED,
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
