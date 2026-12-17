import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const vueDir = fileURLToPath(new URL("./src/vue/", import.meta.url));

const entries = Object.fromEntries(
	readdirSync(vueDir)
		.filter((file) => file.endsWith(".ts"))
		.map((file) => [file.slice(0, -3), `${vueDir}${file}`]),
);

export default defineConfig({
	plugins: [vue()],
	build: {
		target: "esnext",
		sourcemap: true,
		emptyOutDir: false,
		outDir: "dist/vue",
		lib: {
			entry: entries,
			formats: ["es"],
			fileName: (_format, name) => `${name}.js`,
		},
		rollupOptions: {
			external: (id) =>
				id.endsWith(".css") || (!id.startsWith(".") && !id.startsWith("/")),
		},
	},
});
