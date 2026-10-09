"use client";

import { useSyncExternalStore } from "react";

import {
	PACKAGE_MANAGER_STORAGE_KEY as STORAGE_KEY,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "./install-command";

export {
	installCommand,
	PACKAGE_MANAGERS,
	type PackageManager,
} from "./install-command";

const CHANGE_EVENT = "senly-pm-change";
export const DEFAULT_MANAGER: PackageManager = "npm";

function isPackageManager(value: unknown): value is PackageManager {
	return PACKAGE_MANAGERS.includes(value as PackageManager);
}

/** The visitor's saved choice, or null when they haven't picked one (or storage is blocked). */
function readStored(): PackageManager | null {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return isPackageManager(stored) ? stored : null;
	} catch {
		return null;
	}
}

function subscribe(listener: () => void) {
	window.addEventListener("storage", listener);
	window.addEventListener(CHANGE_EVENT, listener);
	return () => {
		window.removeEventListener("storage", listener);
		window.removeEventListener(CHANGE_EVENT, listener);
	};
}

function write(manager: PackageManager) {
	try {
		localStorage.setItem(STORAGE_KEY, manager);
		// Docs code tabs read sessionStorage before localStorage, so a stale tab choice would win.
		sessionStorage.setItem(STORAGE_KEY, manager);
	} catch {}
	// `storage` only fires in other tabs, so same-tab readers listen for this event.
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * The visitor's package manager; `fallback` stands in until they pick one. `settled` is false while
 * hydrating, when `manager` is still the fallback the server rendered; it flips together with
 * `manager` so callers can render every manager's markup until then and let CSS pick one.
 */
export function usePackageManager(
	fallback: PackageManager = DEFAULT_MANAGER,
): [
	manager: PackageManager,
	setManager: (manager: PackageManager) => void,
	settled: boolean,
] {
	const stored = useSyncExternalStore(
		subscribe,
		() => readStored() ?? fallback,
		() => null,
	);
	return [stored ?? fallback, write, stored !== null];
}
