import { defineLifecycle } from "../lifecycle";
import type {
	IdempotencyRecordEvent,
	IdempotencyRecordStatus,
} from "./idempotency_record.machine";
import { idempotencyRecordMachine } from "./idempotency_record.machine";

export const idempotencyRecordLifecycle = defineLifecycle<
	IdempotencyRecordStatus,
	IdempotencyRecordEvent
>({
	machine: idempotencyRecordMachine,
	name: "idempotency record",
	subject: "an idempotency record",
});

export const transitionIdempotencyRecord =
	idempotencyRecordLifecycle.transition;

export const canTransitionIdempotencyRecord = idempotencyRecordLifecycle.can;
