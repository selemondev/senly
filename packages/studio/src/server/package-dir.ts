import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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
