import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": fileURLToPath(new URL("./packages/schema/src", import.meta.url)),
		},
	},
	test: {
		globals: true,
		passWithNoTests: true,
	},
});
