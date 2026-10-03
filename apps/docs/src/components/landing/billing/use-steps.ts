"use client";

import { useEffect, useRef, useState } from "react";

import { usePlayback } from "@/components/landing/kit/client";

/**
 * Steps through `durations.length` states while the enclosing section is the active
 * playback scope, looping back to 0. Under reduced motion it holds the last state.
 */
export function useSteps(durations: readonly number[]) {
	const ref = useRef<HTMLDivElement>(null);
	const { active, reduced } = usePlayback(ref);
	const [step, setStep] = useState(0);
	const last = durations.length - 1;
	const playing = active && !reduced;

	useEffect(() => {
		if (!playing) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value >= last ? 0 : value + 1)),
			durations[step] ?? 0,
		);
		return () => window.clearTimeout(timer);
	}, [playing, step, last, durations]);

	return { ref, step: reduced ? last : step, playing, reduced };
}
