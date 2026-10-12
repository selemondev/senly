export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Recharts' defaults, so all three renderers time the entry the same way. */
export const USAGE_CHART_ANIMATION = {
	area: { duration: 1500, easing: "ease" },
	bar: { duration: 400, easing: "ease" },
} as const;

function media(): MediaQueryList | undefined {
	if (!("matchMedia" in globalThis)) return undefined;
	return globalThis.matchMedia(REDUCED_MOTION_QUERY);
}

// Without a window (SSR) report reduced motion so the server render never
// starts an entry animation the client would then replay.
export function isReducedMotion(): boolean {
	return media()?.matches ?? true;
}

export function watchReducedMotion(
	onChange: (reduced: boolean) => void,
): () => void {
	const query = media();
	if (!query) return () => {};
	const listener = (event: MediaQueryListEvent) => onChange(event.matches);
	query.addEventListener("change", listener);
	return () => query.removeEventListener("change", listener);
}
