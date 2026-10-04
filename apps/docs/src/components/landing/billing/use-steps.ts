"use client";

import { useEffect, useRef, useState } from "react";

import { usePlayback } from "@/components/landing/kit/client";

export const EASE = [0.33, 1, 0.68, 1] as const;

/**
 * Loops through `durations.length` states, holding each for its duration, while the enclosing
 * section is the active playback scope and `paused` is false. Reduced motion holds the last state.
 */
export function useSteps(durations: readonly number[], paused: boolean) {
	const ref = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(ref);
	const [step, setStep] = useState(0);
	const playing = active && !reduced && !paused;

	useEffect(() => {
		if (!playing) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value + 1) % durations.length),
			durations[step] ?? 0,
		);
		return () => window.clearTimeout(timer);
	}, [playing, step, durations]);

	return {
		ref,
		step: reduced ? durations.length - 1 : step,
		animate: !reduced,
	};
}
