import { fileURLToPath } from "node:url";

import type { BunPlugin } from "bun";

const root = fileURLToPath(new URL("..", import.meta.url));

const workspaceSource: BunPlugin = {
	name: "workspace-source",
	setup(build) {
		build.onResolve({ filter: /^@senly\// }, (args) => ({
			path: Bun.resolveSync(args.path, args.resolveDir),
		}));
	},
};

const css = await Bun.build({
	entrypoints: [`${root}src/styles.css`],
	outdir: `${root}dist`,
	minify: true,
	plugins: [workspaceSource],
	external: ["@fontsource-variable/*"],
});

if (!css.success) {
	console.error("build: styles.css failed");
	console.error(css.logs);
	process.exit(1);
}
