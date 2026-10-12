"use client";

import { useSyncExternalStore } from "react";

import type { StoredChoice } from "./stored-choice";

/**
 * The hook for one stored choice; `fallback` stands in until the visitor picks one. `settled` is false
 * while hydrating, when the value is still the fallback the server rendered; it flips together with
 * the value so callers can render every variant until then and let the head styles pick one.
 */
export function createStoredChoiceHook<T extends string>(
	choice: StoredChoice<T>,
	defaultValue: T,
) {
	const changeEvent = `${choice.key}-change`;

	function readStored(): T | null {
		try {
			const stored = localStorage.getItem(choice.key);
			return choice.is(stored) ? stored : null;
		} catch {
			return null;
		}
	}

	function subscribe(listener: () => void) {
		window.addEventListener("storage", listener);
		window.addEventListener(changeEvent, listener);
		return () => {
			window.removeEventListener("storage", listener);
			window.removeEventListener(changeEvent, listener);
		};
	}

	function write(value: T) {
		try {
			localStorage.setItem(choice.key, value);
			// Docs code tabs read sessionStorage before localStorage, so a stale tab choice would win.
			sessionStorage.setItem(choice.key, value);
		} catch {}
		// `storage` only fires in other tabs, so same-tab readers listen for this event.
		window.dispatchEvent(new Event(changeEvent));
	}

	return function useStoredChoice(
		fallback: T = defaultValue,
	): [value: T, setValue: (value: T) => void, settled: boolean] {
		const stored = useSyncExternalStore(
			subscribe,
			() => readStored() ?? fallback,
			() => null,
		);
		return [stored ?? fallback, write, stored !== null];
	};
}
