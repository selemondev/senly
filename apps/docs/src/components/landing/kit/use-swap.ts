"use client";

import { useEffect, useRef, useState } from "react";

import { usePrefersReducedMotion } from "./use-playback";

const OUT_MS = 160;

export type SwapPhase = "idle" | "out" | "in";

export interface SwapState<T> {
	shown: T;
	leaving: T | undefined;
	phase: SwapPhase;
	reduced: boolean;
}

export interface SwapOptions {
	mustHide?: () => boolean;
	onSwap?: () => void;
}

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
		if (!pending) {
			// Returning to the starting tab can cancel a scheduled fade-out.
			setPhase((value) => (value === "out" ? "idle" : value));
			return;
		}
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
