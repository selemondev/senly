import { setup } from "xstate";

/** The `provider_event_records.status` values the server writes. */
export const ProviderEventRecordStatus = {
	PROCESSING: "processing",
	PROCESSED: "processed",
	IGNORED: "ignored",
} as const;

export type ProviderEventRecordStatus =
	(typeof ProviderEventRecordStatus)[keyof typeof ProviderEventRecordStatus];

export const providerEventRecordMachine = setup({
	types: {} as { events: ProviderEventRecordEvent },
}).createMachine({
	id: "providerEventRecord",
	initial: ProviderEventRecordStatus.PROCESSING,
	states: {
		[ProviderEventRecordStatus.PROCESSING]: {
			on: {
				PROCESS: ProviderEventRecordStatus.PROCESSED,
				IGNORE: ProviderEventRecordStatus.IGNORED,
			},
		},
		[ProviderEventRecordStatus.PROCESSED]: { type: "final" },
		[ProviderEventRecordStatus.IGNORED]: { type: "final" },
	},
});

export type ProviderEventRecordEvent = { type: "PROCESS" } | { type: "IGNORE" };
