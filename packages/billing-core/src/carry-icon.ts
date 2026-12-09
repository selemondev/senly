export type IconRect = Pick<DOMRect, "left" | "top" | "width" | "height">;

const CARRY_MS = 420;
const CARRY_EASE = "cubic-bezier(0.23, 1, 0.32, 1)";

/** Animates `target` from where the `from` box sat on screen to its own place; null under reduced motion or without the Web Animations API. */
export function carryIcon(
	target: HTMLElement,
	from: IconRect | null,
): Animation | null {
	if (
		!from ||
		Object.prototype.toString.call(target.animate) !== "[object Function]"
	) {
		return null;
	}
	if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
		return null;
	const to = target.getBoundingClientRect();
	if (to.width === 0 || from.width === 0) return null;
	const dx = from.left + from.width / 2 - (to.left + to.width / 2);
	const dy = from.top + from.height / 2 - (to.top + to.height / 2);
	const scale = from.width / to.width;
	return target.animate(
		[
			{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
			{ transform: "none" },
		],
		{ duration: CARRY_MS, easing: CARRY_EASE },
	);
}
