import { useEffect, useRef, useState } from "react";

export const PENDING_DELAY_MS = 250;

export const PENDING_HOLD_MS = 400;

export const useDeferredPending = (active: boolean): boolean => {
	const [shown, setShown] = useState(false);
	const shownAt = useRef(0);

	useEffect(() => {
		if (active) {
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
