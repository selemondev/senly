import { CheckoutSessionStatus } from "@senly/shared";
import { createMachine } from "xstate";

export const checkoutSessionMachine = createMachine({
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
