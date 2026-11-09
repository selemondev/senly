import { defineLifecycle } from "../lifecycle";
import type {
	StkInitiationAttemptEvent,
	StkInitiationAttemptState,
} from "./stk_initiation_attempt.machine";
import { stkInitiationAttemptMachine } from "./stk_initiation_attempt.machine";

export const stkInitiationAttemptLifecycle = defineLifecycle<
	StkInitiationAttemptState,
	StkInitiationAttemptEvent
>({
	machine: stkInitiationAttemptMachine,
	name: "STK initiation attempt",
	subject: "an STK initiation attempt",
});

export const transitionStkInitiationAttempt =
	stkInitiationAttemptLifecycle.transition;

export const canTransitionStkInitiationAttempt =
	stkInitiationAttemptLifecycle.can;
