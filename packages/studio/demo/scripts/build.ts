// Builds dist/data (the fixture snapshot), then the shared worker, then the Studio UI and the API Reference.
// The worker goes first because both apps embed its hashed file name.
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { build } from "vite";
import type { Rollup } from "vite";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const config = (name: string): string => `${packageDir}vite.${name}.config.ts`;

const timed = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
	const started = performance.now();
	const result = await run();
	console.log(
		`${label}: ${((performance.now() - started) / 1000).toFixed(1)} s`,
	);
	return result;
};

type BuildOutput =
	| Rollup.RollupOutput
	| Rollup.RollupOutput[]
	| Rollup.RollupWatcher;

const entryFileName = (output: BuildOutput): string => {
	if (!Array.isArray(output) && !("output" in output))
		throw new Error("The worker build ran in watch mode.");
	for (const { output: files } of Array.isArray(output) ? output : [output]) {
		for (const file of files)
			if (file.type === "chunk" && file.isEntry) return file.fileName;
	}
	throw new Error("The worker build produced no entry chunk.");
};

await timed("data", async () => {
	const child = Bun.spawn(["bun", "scripts/build-data.ts"], {
		cwd: packageDir,
		stdio: ["inherit", "inherit", "inherit"],
	});
	if ((await child.exited) !== 0)
		throw new Error("scripts/build-data.ts failed.");
});

await rm(`${packageDir}dist/app`, { recursive: true, force: true });

const workerOutput = await timed("worker", () =>
	build({ configFile: config("worker") }),
);
process.env.STUDIO_DEMO_WORKER_FILE = entryFileName(workerOutput);

await timed("app", () =>
	build({ configFile: config("app"), logLevel: "warn" }),
);
await timed("reference", () =>
	build({ configFile: config("reference"), logLevel: "warn" }),
);
