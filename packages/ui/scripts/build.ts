import { fileURLToPath } from "node:url";

import { type BuildOutput, Glob } from "bun";

const root = fileURLToPath(new URL("..", import.meta.url));

if (process.env.NODE_ENV !== "production") {
	console.error(
		"build: run with NODE_ENV=production (see the package's build:assets script); otherwise the bundle ships React's development JSX runtime.",
	);
	process.exit(1);
}

const fail = (label: string, logs: BuildOutput["logs"]): never => {
	console.error(`build: ${label} failed`);
	console.error(logs);
	process.exit(1);
};

const barrels: string[] = [];
for (const file of new Glob("*.ts").scanSync({ cwd: `${root}src` })) {
	if (file === "index.ts" || file.endsWith(".d.ts")) continue;
	barrels.push(`${root}src/${file}`);
}

// Svelte package output retains the relative import from its copy components.
barrels.push(`${root}src/lib/clipboard.ts`, `${root}src/lib/tabs-indicator.ts`);

const js = await Bun.build({
	entrypoints: [`${root}src/index.ts`, ...barrels],
	outdir: `${root}dist`,
	root: `${root}src`,
	target: "browser",
	format: "esm",
	splitting: true,
	sourcemap: "linked",
	minify: true,
	packages: "external",
	external: ["*.css"],
});
if (!js.success) fail("js", js.logs);

const componentCss: string[] = [];
for (const file of new Glob("*.css").scanSync({
	cwd: `${root}src/components`,
})) {
	componentCss.push(`${root}src/components/${file}`);
}

const css = await Bun.build({
	entrypoints: componentCss,
	outdir: `${root}dist/components`,
	root: `${root}src/components`,
	minify: true,
});
if (!css.success) fail("component css", css.logs);

const tokens = await Bun.build({
	entrypoints: [`${root}src/styles/tokens.css`],
	outdir: `${root}dist`,
	minify: true,
	external: ["@fontsource-variable/*"],
});
if (!tokens.success) fail("tokens css", tokens.logs);

console.log(
	`build: ${1 + barrels.length} js entries, ${componentCss.length} component css, tokens.css`,
);
