import { fileURLToPath } from "node:url";

import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [vue()],
	build: {
		target: "esnext",
		sourcemap: true,
		emptyOutDir: false,
		lib: {
			entry: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
			formats: ["es"],
			fileName: "index",
		},
		rollupOptions: {
			// Every bare import stays external so the consumer's bundler dedupes vue and reka-ui.
			external: (id) => !id.startsWith(".") && !id.startsWith("/"),
		},
	},
});
