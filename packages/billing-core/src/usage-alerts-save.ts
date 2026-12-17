import { assertEvent, emit, fromPromise, setup } from "xstate";

import type { UsageAlertsValue } from "./usage-alerts";

/** `savedFrom` is the baseline when the save started; `save` is the host's `onSave`. */
export type UsageAlertsSaveRequest = {
	value: UsageAlertsValue;
	savedFrom: UsageAlertsValue;
	save: (value: UsageAlertsValue) => void | Promise<void>;
};

export type UsageAlertsSaveEvent =
	| ({ type: "SAVE" } & UsageAlertsSaveRequest)
	| { type: "EDIT" }
	| { type: "CANCEL" };

/** Sent once `onSave` resolves for a save that was not cancelled meanwhile. */
export type UsageAlertsSavedEvent = {
	type: "saved";
	value: UsageAlertsValue;
	savedFrom: UsageAlertsValue;
};

type UsageAlertsSaveOutput = Omit<UsageAlertsSavedEvent, "type">;

type UsageAlertsSaveMachineTypes = {
	events: UsageAlertsSaveEvent;
	emitted: UsageAlertsSavedEvent;
};

export const usageAlertsSaveMachine = /*#__PURE__*/ setup({
	// SAFETY: XState v5 setup() uses `types` strictly as a compile-time phantom type carrier and never reads it at runtime.
	types: {} as UsageAlertsSaveMachineTypes,
	actors: {
		save: fromPromise<UsageAlertsSaveOutput, UsageAlertsSaveRequest>(
			async ({ input }) => {
				await input.save(input.value);
				return { value: input.value, savedFrom: input.savedFrom };
			},
		),
	},
}).createMachine({
	id: "usageAlertsSave",
	initial: "idle",
	states: {
		idle: {
			on: { SAVE: "saving" },
		},
		saving: {
			invoke: {
				src: "save",
				input: ({ event }) => {
					assertEvent(event, "SAVE");
					return {
						value: event.value,
						savedFrom: event.savedFrom,
						save: event.save,
					};
				},
				onDone: {
					target: "saved",
					actions: emit(({ event }) => ({ type: "saved", ...event.output })),
				},
				onError: "error",
			},
			on: { CANCEL: "idle" },
		},
		saved: {
			on: { SAVE: "saving", EDIT: "idle", CANCEL: "idle" },
		},
		error: {
			on: { SAVE: "saving", EDIT: "idle", CANCEL: "idle" },
		},
	},
});
