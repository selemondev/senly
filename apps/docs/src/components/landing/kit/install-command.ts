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

const RUN_COMMAND: Record<PackageManager, string> = {
	npm: "npx",
	pnpm: "pnpm dlx",
	yarn: "yarn dlx",
	bun: "bunx",
};

/** Runs a package's binary without installing it, e.g. `npx @senly/cli init`. */
export function runCommand(
	manager: PackageManager,
	pkg: string,
	...args: string[]
): string {
	return [RUN_COMMAND[manager], pkg, ...args].join(" ");
}
