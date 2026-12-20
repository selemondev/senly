import { setup } from "xstate";

/** The `provider_event_records.status` values the server writes. */
export const ProviderEventRecordStatus = {
	PROCESSING: "processing",
	PROCESSED: "processed",
	IGNORED: "ignored",
} as const;

export type ProviderEventRecordStatus =
	(typeof ProviderEventRecordStatus)[keyof typeof ProviderEventRecordStatus];

interface ProviderEventRecordMachineTypes {
	events?: ProviderEventRecordEvent;
}

const providerEventRecordMachineTypes: ProviderEventRecordMachineTypes = {};

export const providerEventRecordMachine = setup({
	types: providerEventRecordMachineTypes,
}).createMachine({
	id: "provider_event_record",
	initial: ProviderEventRecordStatus.PROCESSING,
	states: {
		[ProviderEventRecordStatus.PROCESSING]: {
			on: {
				PROCESS: {
					target: ProviderEventRecordStatus.PROCESSED,
					description:
						"the provider event is handled and its effect is recorded",
				},
				IGNORE: {
					target: ProviderEventRecordStatus.IGNORED,
					description:
						"the provider event is recorded as ignored without applying side effects",
				},
			},
		},
		[ProviderEventRecordStatus.PROCESSED]: { type: "final" },
		[ProviderEventRecordStatus.IGNORED]: { type: "final" },
	},
});

export type ProviderEventRecordEvent = { type: "PROCESS" } | { type: "IGNORE" };
