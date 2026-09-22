import type { StreamState } from "../../lib/queries";

/**
 * A live tail's connection state in the words its strip shows beside the
 * Live toggle — shared by the events strip and the webhooks queue so the two
 * live surfaces say the same thing. A paused tail reads "Paused".
 */
export const LIVE_STATE_LABEL = {
	connecting: "Connecting…",
	open: "Live",
	reconnecting: "Reconnecting…",
} as const satisfies Record<StreamState, string>;
