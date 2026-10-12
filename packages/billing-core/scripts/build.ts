import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

const fail = (label: string, logs: Bun.BuildOutput["logs"]) => {
	console.error(`build: ${label} failed`);
	console.error(logs);
	process.exit(1);
};

const js = await Bun.build({
	entrypoints: [
		`${root}src/index.ts`,
		`${root}src/number-flow.ts`,
		`${root}src/chart/index.ts`,
	],
	outdir: `${root}dist`,
	root: `${root}src`,
	target: "browser",
	format: "esm",
	sourcemap: "linked",
	minify: true,
	packages: "external",
});
if (!js.success) fail("js", js.logs);

// Bun has emitted entries whose export lists name bindings it dropped; load each one so that fails here.
for (const output of js.outputs) {
	if (output.kind !== "entry-point") continue;
	try {
		await import(output.path);
	} catch (error) {
		console.error(`build: ${output.path} does not load`);
		console.error(error);
		process.exit(1);
	}
}

const css = await Bun.build({
	entrypoints: [`${root}src/styles.css`],
	outdir: `${root}dist`,
	minify: true,
});
if (!css.success) fail("css", css.logs);
