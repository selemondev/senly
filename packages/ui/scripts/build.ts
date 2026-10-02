import { fileURLToPath } from "node:url";

import { Glob } from "bun";

// *.css imports and node packages stay external so the consumer's bundler owns them.

const root = fileURLToPath(new URL("..", import.meta.url));

// Bun picks the JSX runtime from NODE_ENV at startup, and anything but production emits jsxDEV, which production React lacks.
if (process.env.NODE_ENV !== "production") {
	console.error(
		"build: run with NODE_ENV=production (see the package's build:assets script); otherwise the bundle ships React's development JSX runtime.",
	);
	process.exit(1);
}

const fail = (label: string, logs: unknown) => {
	console.error(`build: ${label} failed`);
	console.error(logs);
	process.exit(1);
};

const barrels: string[] = [];
for (const file of new Glob("*.ts").scanSync({ cwd: `${root}src` })) {
	if (file === "index.ts" || file.endsWith(".d.ts")) continue;
	barrels.push(`${root}src/${file}`);
}

const js = await Bun.build({
	entrypoints: [`${root}src/index.ts`, ...barrels],
	outdir: `${root}dist`,
	// Without a pinned root, Bun mirrors the entrypoints' common ancestor and writes dist/src/button.js.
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

// The font `@import` stays a bare specifier so the consumer's bundler resolves
// the woff2 files from node_modules instead of inlining broken relative URLs.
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
