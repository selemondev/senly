import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@/core": fileURLToPath(
				new URL("./packages/senly/src/core", import.meta.url),
			),
			"@/test-support": fileURLToPath(
				new URL("./packages/senly/tests/support", import.meta.url),
			),
			"@": fileURLToPath(new URL("./packages/schema/src", import.meta.url)),
		},
	},
	test: {
		globals: true,
		passWithNoTests: true,
	},
});
