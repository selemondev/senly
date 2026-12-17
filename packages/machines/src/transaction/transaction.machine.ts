import { TransactionStatus } from "@senly/shared";
import { setup } from "xstate";

const REPORTED_COMPLETED =
	"an M-PESA Transaction Status result reports the receipt Completed";
const REPORTED_FAILED =
	"an M-PESA Transaction Status result reports the receipt Cancelled, Declined or Expired";
const REPORTED_REVERSED =
	"an M-PESA Transaction Status result reports the receipt Reversed";

const reportedCompleted = {
	target: TransactionStatus.COMPLETED,
	guard: "reportsCompleted",
	description: REPORTED_COMPLETED,
} as const;
const reportedFailed = {
	target: TransactionStatus.FAILED,
	guard: "reportsFailed",
	description: REPORTED_FAILED,
} as const;
const reportedReversed = {
	target: TransactionStatus.REVERSED,
	guard: "reportsReversed",
	description: REPORTED_REVERSED,
} as const;

const providerReport = [
	reportedCompleted,
	reportedFailed,
	reportedReversed,
] as const;

interface TransactionMachineTypes {
	events?: TransactionEvent;
}

const transactionMachineTypes: TransactionMachineTypes = {};

export const transactionMachine = setup({
	types: transactionMachineTypes,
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
				REVERSE: {
					target: TransactionStatus.REVERSED,
					description:
						"a reversal made outside the app brings the payment intent's reversals to the full amount",
				},
				PROVIDER_STATUS_REPORTED: [reportedCompleted, reportedReversed],
			},
		},
		[TransactionStatus.FAILED]: {
			on: {
				PROVIDER_STATUS_REPORTED: providerReport,
			},
		},
		[TransactionStatus.REVERSED]: {
			on: {
				PROVIDER_STATUS_REPORTED: reportedReversed,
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
