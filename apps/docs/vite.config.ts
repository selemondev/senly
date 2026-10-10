import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import press from "fumapress/vite";
import { defineConfig } from "vite";

export default defineConfig({
	resolve: {
		alias: {
			"@/": fileURLToPath(new URL("./src/", import.meta.url)),
			"@snippets/": fileURLToPath(new URL("./snippets/", import.meta.url)),
		},
	},
	environments: {
		// The schema page's media run PGlite and twoslash while rendering. Bundled, PGlite and TypeScript
		// lose the wasm, data and compiler files they load from their own package folders.
		rsc: {
			resolve: { external: ["@electric-sql/pglite", "typescript"] },
		},
	},
	plugins: [press(), fumadocsMdx(), tailwindcss()],
});
