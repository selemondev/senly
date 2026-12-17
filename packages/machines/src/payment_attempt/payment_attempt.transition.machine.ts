import { defineLifecycle } from "../lifecycle";
import type {
	PaymentAttemptEvent,
	PaymentAttemptInsertEvent,
	PaymentAttemptStatus,
} from "./payment_attempt.machine";
import { paymentAttemptMachine } from "./payment_attempt.machine";

export const paymentAttemptLifecycle = defineLifecycle<
	PaymentAttemptStatus,
	PaymentAttemptEvent
>({
	machine: paymentAttemptMachine,
	name: "payment attempt",
	subject: "a payment attempt",
	alsoCreatedIn: ["SUCCEEDED"],
});

/** The status a new payment attempt row is inserted in, by insert event. */
export const paymentAttemptInsertStatus = {
	CREATE: "STARTED",
	CREATE_SETTLED: "SUCCEEDED",
} as const satisfies Record<
	PaymentAttemptInsertEvent["type"],
	PaymentAttemptStatus
>;

export const transitionPaymentAttempt = paymentAttemptLifecycle.transition;

export const canTransitionPaymentAttempt = paymentAttemptLifecycle.can;
