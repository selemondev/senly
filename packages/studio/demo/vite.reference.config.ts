import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { DIST, workerUrlDefine } from "./vite.shared";

export default defineConfig({
	root: fileURLToPath(new URL("./reference", import.meta.url)),
	base: "/studio/reference/",
	plugins: [react(), tailwindcss()],
	define: workerUrlDefine(),
	build: {
		outDir: `${DIST}/reference`,
		emptyOutDir: true,
		reportCompressedSize: false,
	},
});
