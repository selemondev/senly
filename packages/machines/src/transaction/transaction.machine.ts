import { TransactionStatus } from "@senly/shared";
import { setup } from "xstate";

const providerReport = [
	{ target: TransactionStatus.COMPLETED, guard: "reportsCompleted" },
	{ target: TransactionStatus.FAILED, guard: "reportsFailed" },
	{ target: TransactionStatus.REVERSED, guard: "reportsReversed" },
] as const;

export const transactionMachine = setup({
	types: {} as { events: TransactionEvent },
	guards: {
		reportsCompleted: ({ event }) =>
			event.type === "PROVIDER_STATUS_REPORTED" &&
			event.status === TransactionStatus.COMPLETED,
		reportsFailed: ({ event }) =>
			event.type === "PROVIDER_STATUS_REPORTED" &&
			event.status === TransactionStatus.FAILED,
		reportsReversed: ({ event }) =>
			event.type === "PROVIDER_STATUS_REPORTED" &&
			event.status === TransactionStatus.REVERSED,
	},
}).createMachine({
	id: "transaction",
	initial: TransactionStatus.COMPLETED,
	states: {
		[TransactionStatus.PENDING]: {
			on: {
				PROVIDER_STATUS_REPORTED: providerReport,
			},
		},
		[TransactionStatus.COMPLETED]: {
			on: {
				REVERSE: TransactionStatus.REVERSED,
				PROVIDER_STATUS_REPORTED: providerReport,
			},
		},
		[TransactionStatus.FAILED]: {
			on: {
				PROVIDER_STATUS_REPORTED: providerReport,
			},
		},
		[TransactionStatus.REVERSED]: {
			on: {
				PROVIDER_STATUS_REPORTED: {
					target: TransactionStatus.REVERSED,
					guard: "reportsReversed",
				},
			},
		},
	},
});

export type TransactionEvent =
	| { type: "REVERSE" }
	| {
			type: "PROVIDER_STATUS_REPORTED";
			status:
				| TransactionStatus.COMPLETED
				| TransactionStatus.FAILED
				| TransactionStatus.REVERSED;
	  };
