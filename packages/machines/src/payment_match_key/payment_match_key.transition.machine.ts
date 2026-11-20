import { ApiError } from "@senly/errors";

import { defineLifecycle } from "../lifecycle";
import type {
	PaymentMatchKeyEvent,
	PaymentMatchKeyInsertEvent,
	PaymentMatchKeyState,
} from "./payment_match_key.machine";
import { paymentMatchKeyMachine } from "./payment_match_key.machine";

export const paymentMatchKeyLifecycle = defineLifecycle<
	PaymentMatchKeyState,
	PaymentMatchKeyEvent
>({
	machine: paymentMatchKeyMachine,
	name: "payment match key",
	subject: "a payment match key",
});

/** The state a new payment match key row is inserted in, by insert event. */
export const paymentMatchKeyInsertState = {
	RESERVE: "held",
} as const satisfies Record<
	PaymentMatchKeyInsertEvent["type"],
	PaymentMatchKeyState
>;

/** Reads a payment match key's state from its `active` and `reserved` flags. */
export const stateOfPaymentMatchKey = (row: {
	active: boolean;
	reserved: boolean;
}): PaymentMatchKeyState => {
	if (row.active && row.reserved) return "held";
	if (row.reserved) return "quarantined";
	if (!row.active) return "free";
	throw new ApiError(
		"Payment match key is active but not reserved; reserve it or clear `active`.",
		"INVALID_STATUS",
		400,
	);
};

export const transitionPaymentMatchKey = paymentMatchKeyLifecycle.transition;

export const canTransitionPaymentMatchKey = paymentMatchKeyLifecycle.can;
