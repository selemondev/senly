import type { TransactionStatus } from "@senly/shared";

import { defineLifecycle } from "../lifecycle";
import type { TransactionEvent } from "./transaction.machine";
import { transactionMachine } from "./transaction.machine";

export const transactionLifecycle = defineLifecycle<
	TransactionStatus,
	TransactionEvent
>({
	machine: transactionMachine,
	name: "transaction",
	subject: "a transaction",
});

export const transitionTransaction = transactionLifecycle.transition;

export const canTransitionTransaction = transactionLifecycle.can;
