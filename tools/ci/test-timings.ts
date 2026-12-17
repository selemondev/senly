import { existsSync, readFileSync, writeFileSync } from "node:fs";

interface Timings {
	version: 1;
	files: Record<string, number>;
}

const readTimings = (path: string): Timings["files"] => {
	if (!existsSync(path)) return {};
	// SAFETY: timings files are written by `bun test --update-timings` or by this script.
	const parsed = JSON.parse(readFileSync(path, "utf8")) as Timings;
	if (parsed.version !== 1) {
		throw new Error(`${path} is not a version 1 timings file`);
	}
	return parsed.files;
};

const [target, ...measured] = process.argv.slice(2);
if (!target || measured.length === 0) {
	console.error(
		"Usage: bun tools/ci/test-timings.ts <committed.json> <shard.json>...",
	);
	process.exit(2);
}

const merged = readTimings(target);
for (const path of measured) Object.assign(merged, readTimings(path));

const files = Object.fromEntries(
	Object.entries(merged)
		.filter(([file, ms]) => existsSync(file) && Number.isFinite(ms) && ms >= 0)
		.map(([file, ms]) => [file, Math.round(ms)] as const)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
);
writeFileSync(
	target,
	`${JSON.stringify({ version: 1, files } satisfies Timings, null, "\t")}\n`,
);
console.log(
	`${Object.keys(files).length} files, ${Math.round(Object.values(files).reduce((sum, ms) => sum + ms, 0) / 1000)}s recorded`,
);
