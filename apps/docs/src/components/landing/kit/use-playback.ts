"use client";

import {
	useEffect,
	useState,
	useSyncExternalStore,
	type RefObject,
} from "react";

const THRESHOLDS = Array.from({ length: 21 }, (_, index) => index / 20);
const visiblePx = new Map<Element, number>();
const refCounts = new Map<Element, number>();
const listeners = new Set<() => void>();
let activeScope: Element | null = null;
let observer: IntersectionObserver | undefined;

function recompute() {
	let best: Element | null = null;
	let bestPx = 0;
	for (const [scope, px] of visiblePx) {
		if (px > bestPx) {
			best = scope;
			bestPx = px;
		}
	}
	if (best === activeScope) return;
	activeScope = best;
	for (const listener of listeners) listener();
}

function getObserver(): IntersectionObserver {
	if (observer) return observer;
	const created = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				visiblePx.set(
					entry.target,
					entry.isIntersecting ? entry.intersectionRect.height : 0,
				);
			}
			recompute();
		},
		{ threshold: THRESHOLDS },
	);
	observer = created;
	// Every scope on the page competes, including sections with nothing to play, so a
	// half-visible animated section stays idle while a static one fills the screen.
	for (const scope of document.querySelectorAll("[data-playback-scope]"))
		observe(scope);
	return created;
}

function observe(scope: Element) {
	const io = getObserver();
	if (visiblePx.has(scope)) return;
	visiblePx.set(scope, 0);
	io.observe(scope);
}

function register(scope: Element) {
	refCounts.set(scope, (refCounts.get(scope) ?? 0) + 1);
	observe(scope);
}

function unregister(scope: Element) {
	const count = (refCounts.get(scope) ?? 1) - 1;
	if (count > 0) {
		refCounts.set(scope, count);
		return;
	}
	refCounts.delete(scope);
	if (scope.isConnected && scope.matches("[data-playback-scope]")) return;
	visiblePx.delete(scope);
	observer?.unobserve(scope);
	recompute();
}

function subscribeActive(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduced(listener: () => void) {
	const query = window.matchMedia(REDUCED_QUERY);
	query.addEventListener("change", listener);
	return () => query.removeEventListener("change", listener);
}

export function usePrefersReducedMotion(): boolean {
	return useSyncExternalStore(
		subscribeReduced,
		() => window.matchMedia(REDUCED_QUERY).matches,
		() => false,
	);
}

export function usePlayback(ref: RefObject<Element | null>): {
	active: boolean;
	reduced: boolean;
} {
	const [scope, setScope] = useState<Element | null>(null);

	useEffect(() => {
		const element = ref.current;
		if (!element) return;
		const next = element.closest("[data-playback-scope]") ?? element;
		setScope(next);
		register(next);
		return () => unregister(next);
	}, [ref]);

	const active = useSyncExternalStore(
		subscribeActive,
		() => scope !== null && activeScope === scope,
		() => false,
	);
	const reduced = usePrefersReducedMotion();
	return { active, reduced };
}
