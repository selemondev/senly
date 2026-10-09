import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * This package's root, found as the nearest folder above this module holding a package.json. Walking up
 * rather than a fixed `../..` keeps it right both in `src/server/` and in the bundled `dist/` chunks.
 */
export const studioPackageDir = (): string => {
	let dir = dirname(fileURLToPath(import.meta.url));
	while (!existsSync(join(dir, "package.json"))) {
		const parent = dirname(dir);
		if (parent === dir) {
			throw new Error(
				`@senly/studio could not find its package.json above ${fileURLToPath(import.meta.url)}.`,
			);
		}
		dir = parent;
	}
	return dir;
};
