import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

import {
	corePeerImports,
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
	plugins: [nodeBuiltinStubs(), corePeerImports()],
	environments: { client: { keepProcessEnv: true } },
	define: workerDefines(),
	resolve: {
		alias: workerAliases,
		conditions: ["module", "browser", "default"],
	},
	build: {
		outDir: `${DIST}/app/worker`,
		emptyOutDir: true,
		target: "es2022",
		modulePreload: false,
		reportCompressedSize: false,
		rolldownOptions: {
			input: { worker: "src/worker/main.ts" },
			output: {
				format: "es",
				entryFileNames: "[name]-[hash].js",
				chunkFileNames: (chunk) =>
					`chunks/${chunk.name.replace(/^_+/, "")}-[hash].js`,
				assetFileNames: "assets/[name]-[hash][extname]",
			},
		},
	},
});
