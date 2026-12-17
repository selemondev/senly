export type HoldState = "idle" | "holding" | "pending";

export type HoldToConfirmOptions = {
	durationMs: number;
	undoMs: number;
	onConfirm: () => void;
	onUndo?: (() => void) | undefined;
	onChange: (state: HoldState) => void;
};

export type HoldToConfirmMachine = {
	readonly state: HoldState;
	/** Replaces callbacks and timings; a running timer keeps the duration it started with. */
	configure(options: Partial<HoldToConfirmOptions>): void;
	start(): void;
	stop(): void;
	undo(): void;
	/** Clears timers; a hold already confirmed but still undoable commits now. */
	destroy(): void;
};

export const HOLD_DEFAULTS = {
	durationMs: 1200,
	undoMs: 4000,
	undoLabel: "Undo",
	hint: "Press and hold to confirm",
	pendingAnnouncement: "Confirmed. Press Undo to take it back.",
} as const;

type Timer = ReturnType<typeof setTimeout> | undefined;

export function createHoldToConfirm(
	initial: HoldToConfirmOptions,
): HoldToConfirmMachine {
	const options = { ...initial };
	let state: HoldState = "idle";
	let holdTimer: Timer;
	let undoTimer: Timer;

	const set = (next: HoldState) => {
		state = next;
		options.onChange(next);
	};

	const commit = () => {
		options.onConfirm();
	};

	const complete = () => {
		holdTimer = undefined;
		if (options.undoMs <= 0) {
			set("idle");
			commit();
			return;
		}
		set("pending");
		undoTimer = setTimeout(() => {
			undoTimer = undefined;
			set("idle");
			commit();
		}, options.undoMs);
	};

	return {
		get state() {
			return state;
		},
		configure(next) {
			Object.assign(options, next);
		},
		start() {
			if (state !== "idle" || holdTimer) return;
			set("holding");
			holdTimer = setTimeout(complete, options.durationMs);
		},
		stop() {
			if (!holdTimer) return;
			clearTimeout(holdTimer);
			holdTimer = undefined;
			set("idle");
		},
		undo() {
			if (state !== "pending") return;
			clearTimeout(undoTimer);
			undoTimer = undefined;
			set("idle");
			options.onUndo?.();
		},
		destroy() {
			clearTimeout(holdTimer);
			clearTimeout(undoTimer);
			holdTimer = undefined;
			undoTimer = undefined;
			const wasPending = state === "pending";
			state = "idle";
			if (wasPending) commit();
		},
	};
}
