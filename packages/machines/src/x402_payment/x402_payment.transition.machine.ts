import { defineLifecycle } from "../lifecycle";
import type {
	X402PaymentEvent,
	X402PaymentInsertEvent,
	X402PaymentState,
} from "./x402_payment.machine";
import { x402PaymentMachine } from "./x402_payment.machine";

export const x402PaymentLifecycle = defineLifecycle<
	X402PaymentState,
	X402PaymentEvent
>({
	machine: x402PaymentMachine,
	name: "x402 payment",
	subject: "an x402 payment",
});

/** The state a new x402 payment row is inserted in, by insert event. */
export const x402PaymentInsertState = {
	SAVE: "VERIFIED",
} as const satisfies Record<X402PaymentInsertEvent["type"], X402PaymentState>;

export const transitionX402Payment = x402PaymentLifecycle.transition;

export const canTransitionX402Payment = x402PaymentLifecycle.can;
