import { defineLifecycle } from "../lifecycle";
import type {
	PaymentInstanceModeEvent,
	PaymentInstanceModeState,
} from "./payment_instance_mode.machine";
import { paymentInstanceModeMachine } from "./payment_instance_mode.machine";

export const paymentInstanceModeLifecycle = defineLifecycle<
	PaymentInstanceModeState,
	PaymentInstanceModeEvent
>({
	machine: paymentInstanceModeMachine,
	name: "payment instance mode",
	subject: "a payment instance mode",
});

/** Reads the instance mode from the `payment_instance_state` row, or `unset` when the database has none. */
export const stateOfPaymentInstanceMode = (
	row: { mode: "live" | "test" } | null,
): PaymentInstanceModeState => row?.mode ?? "unset";

/** The event that stamps `mode` on a database whose instance mode is `unset`. */
export const stampPaymentInstanceMode = (
	mode: "live" | "test",
): PaymentInstanceModeEvent =>
	mode === "live" ? { type: "STAMP_LIVE" } : { type: "STAMP_TEST" };

export const transitionPaymentInstanceMode =
	paymentInstanceModeLifecycle.transition;

export const canTransitionPaymentInstanceMode =
	paymentInstanceModeLifecycle.can;
