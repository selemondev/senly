"use client";

import { useEffect, useRef, useState } from "react";

import { usePrefersReducedMotion } from "./use-playback";

/** Matches the outgoing fades (`code-out`, `[data-phase="out"]`) in app.css. */
const OUT_MS = 160;

export type SwapPhase = "idle" | "out" | "in";

export interface SwapState<T> {
	/** What the live layer shows. */
	shown: T;
	/** The previous content, still fading out on top of the new one; render it in the same cell. */
	leaving: T | undefined;
	phase: SwapPhase;
	reduced: boolean;
}

export interface SwapOptions {
	/** True when the old content must fade out before the new one appears, e.g. a scrolled pane. */
	mustHide?: () => boolean;
	/** Runs while the old content is invisible or about to be, e.g. to reset scroll. */
	onSwap?: () => void;
}

/**
 * Swaps content in place without remounting what renders it. Normally the new content rises in
 * while the old one fades out over it; when `mustHide` says so, the old one fades out first.
 * Reduced motion swaps at once.
 */
export function useSwap<T>(
	target: T,
	isSame: (a: T, b: T) => boolean,
	options: SwapOptions = {},
): SwapState<T> {
	const reduced = usePrefersReducedMotion();
	const [shown, setShown] = useState(target);
	const [leaving, setLeaving] = useState<T | undefined>(undefined);
	const [phase, setPhase] = useState<SwapPhase>("idle");
	const latest = useRef({ target, shown, options });
	latest.current = { target, shown, options };
	const pending = !isSame(shown, target);

	useEffect(() => {
		if (!pending) return;
		const { options: opts } = latest.current;
		const swap = (overlap: boolean) => {
			opts.onSwap?.();
			setLeaving(overlap ? latest.current.shown : undefined);
			setShown(latest.current.target);
			setPhase(reduced ? "idle" : "in");
		};
		if (reduced) {
			swap(false);
			return;
		}
		if (opts.mustHide?.()) {
			setPhase("out");
			const timer = setTimeout(() => swap(false), OUT_MS);
			return () => clearTimeout(timer);
		}
		swap(true);
	}, [pending, reduced]);

	useEffect(() => {
		if (leaving === undefined) return;
		const timer = setTimeout(() => setLeaving(undefined), OUT_MS);
		return () => clearTimeout(timer);
	}, [leaving]);

	return { shown, leaving, phase, reduced };
}
