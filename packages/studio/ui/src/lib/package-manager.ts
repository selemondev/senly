import { useState } from "react";

export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

const PACKAGE_MANAGER_KEY = "senly-studio.package-manager";

export const RUNNERS: Record<PackageManager, string> = {
	npm: "npx",
	pnpm: "pnpm dlx",
	yarn: "yarn dlx",
	bun: "bunx",
};

export const DEV_INSTALLERS: Record<PackageManager, string> = {
	npm: "npm install -D",
	pnpm: "pnpm add -D",
	yarn: "yarn add -D",
	bun: "bun add -d",
};

export const isPackageManager = (value: unknown): value is PackageManager =>
	PACKAGE_MANAGERS.some((manager) => manager === value);

export const usePackageManager = (): [
	PackageManager,
	(next: PackageManager) => void,
] => {
	const [manager, setManager] = useState<PackageManager>(() => {
		const stored = window.localStorage.getItem(PACKAGE_MANAGER_KEY);
		return isPackageManager(stored) ? stored : "npm";
	});
	const choose = (next: PackageManager) => {
		window.localStorage.setItem(PACKAGE_MANAGER_KEY, next);
		setManager(next);
	};
	return [manager, choose];
};
