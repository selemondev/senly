import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildLifecycleReference } from "./lifecycle-reference";

const contentDir = resolve(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"content",
);
const files = buildLifecycleReference();

await rm(join(contentDir, "docs", "lifecycles"), {
	recursive: true,
	force: true,
});
for (const file of files) {
	const target = join(contentDir, file.path);
	await mkdir(dirname(target), { recursive: true });
	await writeFile(target, file.content);
}

console.log(
	`Wrote ${files.length} lifecycle reference files to content/docs/lifecycles.`,
);
