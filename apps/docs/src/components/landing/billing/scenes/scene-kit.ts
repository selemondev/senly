"use client";

import type { AnimatedNumberFormat } from "@senly/react";
import { useEffect, useState, type CSSProperties } from "react";

import { usePrefersReducedMotion } from "../../kit/use-playback";

import "./scenes.css";

export const KES: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

export const KES_CENTS: AnimatedNumberFormat = {
	...KES,
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
};

export const LOCALE = "en-KE";

/**
 * Index of the scene's current step. Loops through `durations` from the first step while
 * `active`; otherwise, and under reduced motion, it rests on the last step.
 */
export function useSceneStep(
	active: boolean,
	durations: readonly number[],
): number {
	const reduced = usePrefersReducedMotion();
	const last = durations.length - 1;
	const playing = active && !reduced;
	const [step, setStep] = useState(last);

	useEffect(() => {
		if (playing) setStep(0);
	}, [playing]);

	useEffect(() => {
		if (!playing) return;
		const timer = window.setTimeout(
			() => setStep((value) => (value + 1) % durations.length),
			durations[step],
		);
		return () => window.clearTimeout(timer);
	}, [durations, playing, step]);

	return playing ? step : last;
}

/** Inline custom properties, which `CSSProperties` does not type. */
export function cssVars(vars: Record<`--${string}`, number>): CSSProperties {
	// SAFETY: custom property names are valid style keys; React passes them through setProperty.
	return vars as CSSProperties;
}
