// No "use client": server components build and highlight these commands too.

export const PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

const ADD_COMMAND: Record<PackageManager, string> = {
	npm: "npm install",
	pnpm: "pnpm add",
	yarn: "yarn add",
	bun: "bun add",
};

export function installCommand(manager: PackageManager, pkg: string): string {
	return `${ADD_COMMAND[manager]} ${pkg}`;
}
