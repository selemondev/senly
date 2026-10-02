/* Fast queries finish within a frame, so wiring the UI straight to `isPending` flashes; delay the show and hold the hide. */
import { useEffect, useRef, useState } from "react";

/** Past a warm local query (1-20ms), under the ~400ms a reader waits before suspecting nothing happened. */
export const PENDING_DELAY_MS = 250;

/** Long enough for the pending state to register once shown. */
export const PENDING_HOLD_MS = 400;

/** What the UI should draw for a run: entering is delayed, leaving is held. */
export const useDeferredPending = (active: boolean): boolean => {
	const [shown, setShown] = useState(false);
	const shownAt = useRef(0);

	useEffect(() => {
		if (active) {
			// Already shown: a new run keeps it up instead of blinking through idle.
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
