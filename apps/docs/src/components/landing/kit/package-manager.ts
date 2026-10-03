"use client";

import { useSyncExternalStore } from "react";

export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

const STORAGE_KEY = "senly-pm";
const CHANGE_EVENT = "senly-pm-change";
const DEFAULT_MANAGER: PackageManager = "npm";

const ADD_COMMAND: Record<PackageManager, string> = {
	npm: "npm install",
	pnpm: "pnpm add",
	yarn: "yarn add",
	bun: "bun add",
};

export function installCommand(manager: PackageManager, pkg: string): string {
	return `${ADD_COMMAND[manager]} ${pkg}`;
}

function isPackageManager(value: unknown): value is PackageManager {
	return PACKAGE_MANAGERS.includes(value as PackageManager);
}

function read(): PackageManager {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		return isPackageManager(stored) ? stored : DEFAULT_MANAGER;
	} catch {
		return DEFAULT_MANAGER;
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
	} catch {}
	// `storage` only fires in other tabs, so same-tab readers listen for this event.
	window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function usePackageManager(): [
	PackageManager,
	(manager: PackageManager) => void,
] {
	const manager = useSyncExternalStore(subscribe, read, () => DEFAULT_MANAGER);
	return [manager, write];
}
