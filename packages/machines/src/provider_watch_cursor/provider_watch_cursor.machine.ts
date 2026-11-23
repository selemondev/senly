import { setup } from "xstate";

/** The `provider_watch_cursors.status` values core writes. */
export const ProviderWatchCursorStatus = {
	ACTIVE: "ACTIVE",
	PAUSED: "PAUSED",
	FAILING: "FAILING",
} as const;

export type ProviderWatchCursorStatus =
	(typeof ProviderWatchCursorStatus)[keyof typeof ProviderWatchCursorStatus];

export type ProviderWatchCursorEvent =
	| { type: "PAUSE" }
	| { type: "RESUME" }
	| { type: "FAIL" }
	| { type: "RECOVER" };

interface ProviderWatchCursorTypes {
	events: ProviderWatchCursorEvent;
}

export const providerWatchCursorMachine = setup({
	// SAFETY: xstate reads `types` only at the type level and never reads this value.
	types: {} as ProviderWatchCursorTypes,
}).createMachine({
	id: "provider_watch_cursor",
	initial: ProviderWatchCursorStatus.ACTIVE,
	states: {
		[ProviderWatchCursorStatus.ACTIVE]: {
			on: {
				PAUSE: {
					target: ProviderWatchCursorStatus.PAUSED,
					description: "core stops reading the stream",
				},
				FAIL: {
					target: ProviderWatchCursorStatus.FAILING,
					description: "a read of the stream fails",
				},
			},
		},
		[ProviderWatchCursorStatus.FAILING]: {
			on: {
				RECOVER: {
					target: ProviderWatchCursorStatus.ACTIVE,
					description: "a read of the stream succeeds again",
				},
				PAUSE: {
					target: ProviderWatchCursorStatus.PAUSED,
					description: "core stops reading the stream",
				},
			},
		},
		[ProviderWatchCursorStatus.PAUSED]: {
			on: {
				RESUME: {
					target: ProviderWatchCursorStatus.ACTIVE,
					description: "core starts reading the stream again",
				},
			},
		},
	},
});
