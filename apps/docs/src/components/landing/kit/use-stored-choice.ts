"use client";

import { useSyncExternalStore } from "react";

import type { StoredChoice } from "./stored-choice";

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
			sessionStorage.setItem(choice.key, value);
		} catch {}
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
