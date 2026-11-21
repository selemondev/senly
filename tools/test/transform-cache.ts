import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = join(import.meta.dir, "../../node_modules/.cache/senly-test");
mkdirSync(directory, { recursive: true });

export const cachedTransform = (
	key: string,
	transform: () => string,
): string => {
	const file = join(directory, `${Bun.hash(key).toString(16)}.js`);
	try {
		return readFileSync(file, "utf8");
	} catch {
		const output = transform();
		const partial = `${file}.${process.pid}`;
		writeFileSync(partial, output);
		renameSync(partial, file);
		return output;
	}
};
