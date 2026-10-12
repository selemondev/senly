import { fileURLToPath } from "node:url";

import type { BunPlugin } from "bun";

const root = fileURLToPath(new URL("..", import.meta.url));

// Bun's CSS bundler ignores `conditions`, so workspace CSS is resolved here with the
// runtime resolver, which honours `--conditions=dev-source` from the build:css script.
const workspaceSource: BunPlugin = {
	name: "workspace-source",
	setup(build) {
		build.onResolve({ filter: /^@senly\// }, (args) => ({
			path: Bun.resolveSync(args.path, args.resolveDir),
		}));
	},
};

// @senly/ui is a devDependency only, so its CSS is inlined here and Svelte consumers never install the React package.
const css = await Bun.build({
	entrypoints: [`${root}src/styles.css`],
	outdir: `${root}dist`,
	minify: true,
	plugins: [workspaceSource],
	// The font stays a bare specifier so the consumer's bundler resolves the woff2 files from node_modules.
	external: ["@fontsource-variable/*"],
});

if (!css.success) {
	console.error("build: styles.css failed");
	console.error(css.logs);
	process.exit(1);
}
