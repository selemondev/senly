import { CheckoutSessionStatus } from "@senly/shared";
import { setup } from "xstate";

interface CheckoutSessionMachineTypes {
	events?: CheckoutSessionEvent;
}

const checkoutSessionMachineTypes: CheckoutSessionMachineTypes = {};

export const checkoutSessionMachine = setup({
	types: checkoutSessionMachineTypes,
}).createMachine({
	id: "checkout_session",
	initial: CheckoutSessionStatus.OPEN,
	states: {
		[CheckoutSessionStatus.OPEN]: {
			on: {
				COMPLETE: {
					target: CheckoutSessionStatus.COMPLETE,
					description:
						"M-PESA confirms its payment, a discount covers the total, or its subscription starts with nothing due",
				},
				EXPIRE: {
					target: CheckoutSessionStatus.EXPIRED,
					description:
						"the API expires it, its expiry time passes, its discount runs out or its test clock is deleted",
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
