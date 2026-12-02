export function openState(open: boolean) {
	return {
		"data-open": open ? "" : undefined,
		"data-closed": open ? undefined : "",
	};
}

export function popupOpen<State>(state: State): string | undefined {
	return state === "open" ||
		state === "delayed-open" ||
		state === "instant-open"
		? ""
		: undefined;
}

export const FLOATING_VARS =
	"--transform-origin: var(--bits-floating-transform-origin); --available-width: var(--bits-floating-available-width); --available-height: var(--bits-floating-available-height); --anchor-width: var(--bits-floating-anchor-width); --anchor-height: var(--bits-floating-anchor-height);";

export function floatingStyle<Style>(style: Style): string {
	return style !== undefined && style !== null && style !== ""
		? `${FLOATING_VARS} ${style}`
		: FLOATING_VARS;
}
