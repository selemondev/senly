/**
 * When to *show* that a run is in flight, as opposed to when one is.
 *
 * A fixture query answers in single-digit milliseconds, so a surface wired
 * straight to `isPending` mounts its pending state and tears it down inside
 * one frame pair: the toolbar's action swaps to Cancel and back, and the
 * results skeleton appears and vanishes. The flash reads as a glitch rather
 * than as feedback, and it is worse the faster the database is.
 *
 * Two thresholds fix it, and they fix different halves. The delay keeps the
 * pending state off screen for a run that will beat it — nothing changes at
 * all, which is the correct feedback for "instant". The hold keeps it on
 * screen long enough to be read once it has been shown, so a run that
 * crosses the delay by a millisecond does not flicker on the way out.
 */
import { useEffect, useRef, useState } from "react";

/**
 * Long enough that the fixture's own queries (1-20ms) and a warm local
 * connector never reach it, short enough to stay under the ~400ms a reader
 * waits before suspecting nothing happened.
 */
export const PENDING_DELAY_MS = 250;

/** Roughly two spinner-legible frames: enough to register as a state. */
export const PENDING_HOLD_MS = 400;

/**
 * `active` is the truth about the run; the return value is what the UI
 * should draw. Behaviour is intentionally asymmetric: entering is delayed,
 * leaving is held, and a run starting again while the previous hold is
 * still running keeps the state up rather than restarting the delay.
 */
export const useDeferredPending = (active: boolean): boolean => {
	const [shown, setShown] = useState(false);
	const shownAt = useRef(0);

	useEffect(() => {
		if (active) {
			// Already up: a second run inherits it rather than blinking
			// through idle and waiting out the delay again.
			if (shown) return;
			const timer = window.setTimeout(() => {
				shownAt.current = Date.now();
				setShown(true);
			}, PENDING_DELAY_MS);
			return () => window.clearTimeout(timer);
		}
		if (!shown) return;
		const held = Date.now() - shownAt.current;
		if (held >= PENDING_HOLD_MS) {
			setShown(false);
			return;
		}
		const timer = window.setTimeout(
			() => setShown(false),
			PENDING_HOLD_MS - held,
		);
		return () => window.clearTimeout(timer);
	}, [active, shown]);

	return shown;
};
