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
	/**
	 * Called once per finished cycle, after its end state has held on screen for its beat. The
	 * stage moves to the next tab on it, so a scene must reach it while `active` with no visitor
	 * input.
	 */
	onDone?: () => void;
}

/**
 * Index of the scene's current step. Loops through `durations` from the first step while
 * `active`, calling `onDone` each time the last step's beat ends; otherwise, and under reduced
 * motion, it rests on the last step.
 */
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

/** Inline custom properties, which `CSSProperties` does not type. */
export function cssVars(vars: Record<`--${string}`, number>): CSSProperties {
	// SAFETY: custom property names are valid style keys; React passes them through setProperty.
	return vars as CSSProperties;
}
