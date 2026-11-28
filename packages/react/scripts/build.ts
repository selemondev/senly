import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

if (process.env.NODE_ENV !== "production") {
	console.error(
		"build: run with NODE_ENV=production (see the build:assets script).",
	);
	process.exit(1);
}

const fail = (label: string, logs: Bun.BuildOutput["logs"]) => {
	console.error(`build: ${label} failed`);
	console.error(logs);
	process.exit(1);
};

const js = await Bun.build({
	entrypoints: [
		`${root}src/index.ts`,
		`${root}src/wallets/evm.ts`,
		`${root}src/wallets/walletconnect.ts`,
		`${root}src/wallets/solana.ts`,
		`${root}src/wallets/tron.ts`,
	],
	outdir: `${root}dist`,
	root: `${root}src`,
	target: "browser",
	format: "esm",
	sourcemap: "linked",
	minify: true,
	packages: "external",
	external: ["*.css"],
});
if (!js.success) fail("js", js.logs);

const coreStyles = `${dirname(Bun.resolveSync("@senly/billing-core/package.json", root))}/src/styles.css`;

// Bundles billing-core CSS from source: re-minifying its lowered dist output duplicates the vendor-prefixed fallbacks.
const css = await Bun.build({
	entrypoints: [`${root}src/styles.css`],
	outdir: `${root}dist`,
	minify: true,
	external: ["@fontsource-variable/*"],
	plugins: [
		{
			name: "billing-core-styles-source",
			setup(build) {
				build.onResolve(
					{ filter: /^@senly\/billing-core\/styles\.css$/ },
					() => ({ path: coreStyles }),
				);
			},
		},
	],
});
if (!css.success) fail("css", css.logs);
