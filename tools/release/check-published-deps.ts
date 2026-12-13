import { $ } from "bun";

import type { Manifest } from "./packages.ts";

export const senlyDependencyEntries = (
	manifest: Manifest,
): Array<[string, string]> => {
	const optional = manifest.peerDependenciesMeta ?? {};
	const peers = Object.entries(manifest.peerDependencies ?? {}).filter(
		([name]) => optional[name]?.optional !== true,
	);
	return [...Object.entries(manifest.dependencies ?? {}), ...peers].filter(
		([name]) => name.startsWith("@senly/") || name.startsWith("@senlys/"),
	);
};

export const senlyDependencyNames = (manifest: Manifest): string[] => [
	...new Set(senlyDependencyEntries(manifest).map(([name]) => name)),
];

export const senlyDependencies = (manifest: Manifest): string[] =>
	senlyDependencyEntries(manifest).map(([name, range]) => `${name}@${range}`);

const main = async (manifestPath: string): Promise<void> => {
	// SAFETY: the file is the package.json that bun pm pack wrote into the tarball.
	const manifest = (await Bun.file(manifestPath).json()) as Manifest;
	const missing: string[] = [];
	for (const dependency of senlyDependencies(manifest)) {
		const found = await $`npm view ${dependency} version`.quiet().nothrow();
		if (found.exitCode !== 0 || found.stdout.toString().trim() === "") {
			missing.push(dependency);
		}
	}
	if (missing.length > 0) {
		for (const dependency of missing) {
			console.error(
				`::error::${manifest.name} depends on ${dependency}, which is not on npm. Publish it first.`,
			);
		}
		process.exit(1);
	}
	console.log(`All Senly dependencies of ${manifest.name} are on npm.`);
};

if (import.meta.main) await main(process.argv[2] ?? "");
