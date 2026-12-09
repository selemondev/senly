"use client";

import type { AnimatedNumberFormat } from "@senly/react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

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

export interface SceneProps {
	active: boolean;
	onDone?: () => void;
}

export function useSceneStep(
	active: boolean,
	durations: readonly number[],
	onDone?: () => void,
): number {
	const reduced = usePrefersReducedMotion();
	const last = durations.length - 1;
	const playing = active && !reduced;
	const [step, setStep] = useState(last);
	const done = useRef(onDone);
	done.current = onDone;

	useEffect(() => {
		if (playing) setStep(0);
	}, [playing]);

	useEffect(() => {
		if (!playing) return;
		const timer = window.setTimeout(() => {
			if (step === last) done.current?.();
			setStep((value) => (value + 1) % durations.length);
		}, durations[step]);
		return () => window.clearTimeout(timer);
	}, [durations, last, playing, step]);

	return playing ? step : last;
}

export function cssVars(vars: Record<`--${string}`, number>): CSSProperties {
	// SAFETY: React's CSSProperties omits CSS custom property index signatures even though inline custom properties are valid styles.
	return vars as CSSProperties;
}
