"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { createParticleField } from "./ecosystem-particles";

const HOVER_QUERY = "(hover: hover) and (pointer: fine)";
const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Wraps a grid of `[data-tile]` links and fills the hovered or keyboard-focused tile with dots
 * in that tile's `data-palette` colours. Touch screens and reduced motion get no dots.
 */
export function EcosystemTileGrid({ children }: { children: ReactNode }) {
	const rootRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);

	useEffect(() => {
		const root = rootRef.current;
		const canvas = canvasRef.current;
		if (!root || !canvas) return;

		const hoverQuery = window.matchMedia(HOVER_QUERY);
		const reducedQuery = window.matchMedia(REDUCED_QUERY);
		const field = createParticleField(root, canvas);
		let hovered: HTMLElement | null = null;
		let focused: HTMLElement | null = null;

		function sync(previous: HTMLElement | null) {
			if (!hoverQuery.matches || reducedQuery.matches) return;
			if (previous && previous !== hovered && previous !== focused) {
				field.deactivate(previous);
			}
			if (hovered) field.activate(hovered);
			if (focused) field.activate(focused);
		}

		function onPointerOver(event: PointerEvent) {
			const tile =
				event.target instanceof Element
					? event.target.closest<HTMLElement>("[data-tile]")
					: null;
			if (tile === hovered) return;
			const previous = hovered;
			hovered = tile;
			sync(previous);
		}

		function onPointerLeave() {
			const previous = hovered;
			hovered = null;
			sync(previous);
		}

		function onFocusIn(event: FocusEvent) {
			const tile =
				event.target instanceof HTMLElement &&
				event.target.dataset.tile !== undefined
					? event.target
					: null;
			const previous = focused;
			focused = tile?.matches(":focus-visible") ? tile : null;
			sync(previous);
		}

		function onFocusOut() {
			const previous = focused;
			focused = null;
			sync(previous);
		}

		function onPreferenceChange() {
			if (!hoverQuery.matches || reducedQuery.matches) field.clear();
			else sync(null);
		}

		root.addEventListener("pointerover", onPointerOver);
		root.addEventListener("pointerleave", onPointerLeave);
		root.addEventListener("focusin", onFocusIn);
		root.addEventListener("focusout", onFocusOut);
		hoverQuery.addEventListener("change", onPreferenceChange);
		reducedQuery.addEventListener("change", onPreferenceChange);
		return () => {
			root.removeEventListener("pointerover", onPointerOver);
			root.removeEventListener("pointerleave", onPointerLeave);
			root.removeEventListener("focusin", onFocusIn);
			root.removeEventListener("focusout", onFocusOut);
			hoverQuery.removeEventListener("change", onPreferenceChange);
			reducedQuery.removeEventListener("change", onPreferenceChange);
			field.dispose();
		};
	}, []);

	return (
		<div ref={rootRef} className="relative">
			<canvas
				ref={canvasRef}
				aria-hidden="true"
				className="pointer-events-none absolute inset-0 size-full"
			/>
			{children}
		</div>
	);
}
