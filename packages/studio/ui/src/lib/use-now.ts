import { useEffect, useState } from "react";

export type VisibilitySource = Pick<
	Document,
	"visibilityState" | "addEventListener" | "removeEventListener"
>;

/** A hidden tab is not woken; it ticks at once on return so text never shows the time it was hidden at. Returns the unsubscribe. */
export const watchClock = (
	intervalMs: number,
	onTick: (now: Date) => void,
	page: VisibilitySource = document,
): (() => void) => {
	let cancel = (): void => {};
	const schedule = (): void => {
		const timer = setTimeout(
			() => {
				onTick(new Date());
				schedule();
			},
			intervalMs - (Date.now() % intervalMs),
		);
		cancel = () => clearTimeout(timer);
	};
	const onVisibility = (): void => {
		cancel();
		if (page.visibilityState === "hidden") return;
		onTick(new Date());
		schedule();
	};
	page.addEventListener("visibilitychange", onVisibility);
	if (page.visibilityState !== "hidden") schedule();
	return () => {
		cancel();
		page.removeEventListener("visibilitychange", onVisibility);
	};
};

export const useNow = (intervalMs = 60_000): Date => {
	const [now, setNow] = useState(() => new Date());
	useEffect(() => watchClock(intervalMs, setNow), [intervalMs]);
	return now;
};
