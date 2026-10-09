import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { DIST, workerUrlDefine } from "./vite.shared";

export default defineConfig({
	root: fileURLToPath(new URL("./app", import.meta.url)),
	base: "/studio/app/",
	plugins: [react()],
	define: {
		...workerUrlDefine(),
		"import.meta.env.VITE_STUDIO_BASEPATH": JSON.stringify("/"),
		"import.meta.env.VITE_STUDIO_HISTORY": JSON.stringify("hash"),
		"import.meta.env.VITE_STUDIO_REFERENCE_URL":
			JSON.stringify("/studio/reference/"),
		"import.meta.env.VITE_STUDIO_DEMO": JSON.stringify("1"),
	},
	resolve: {
		// The UI's own build conditions, so it bundles exactly as the shipped Studio does.
		conditions: ["module", "browser", "default"],
		alias: {
			"@/core": fileURLToPath(new URL("../../senly/src", import.meta.url)),
		},
	},
	build: {
		outDir: `${DIST}/app`,
		// The worker is already inside; `scripts/build.ts` clears the directory before building it.
		emptyOutDir: false,
		reportCompressedSize: false,
	},
});
