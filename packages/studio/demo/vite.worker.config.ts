import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

import {
	DIST,
	nodeBuiltinStubs,
	WORKER_BASE,
	workerAliases,
	workerDefines,
} from "./vite.shared";

export default defineConfig({
	root: fileURLToPath(new URL(".", import.meta.url)),
	base: WORKER_BASE,
	logLevel: "warn",
	plugins: [nodeBuiltinStubs()],
	define: workerDefines(),
	resolve: {
		alias: workerAliases,
		conditions: ["module", "browser", "default"],
	},
	build: {
		outDir: `${DIST}/app/worker`,
		emptyOutDir: true,
		target: "es2022",
		// The preload helper reaches for `document`, which a worker does not have.
		modulePreload: false,
		reportCompressedSize: false,
		rollupOptions: {
			input: { worker: "src/worker/main.ts" },
			output: {
				format: "es",
				entryFileNames: "[name]-[hash].js",
				// Stub modules have `\0`-prefixed ids, which rollup names `_…`; some static hosts skip such files.
				chunkFileNames: (chunk) =>
					`chunks/${chunk.name.replace(/^_+/, "")}-[hash].js`,
				assetFileNames: "assets/[name]-[hash][extname]",
			},
		},
	},
});
