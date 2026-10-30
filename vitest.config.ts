import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));

const frameworkProjects =
	resolve(process.cwd()) === resolve(repoRoot)
		? [resolve(repoRoot, "packages/svelte"), resolve(repoRoot, "packages/vue")]
		: [];

export default defineConfig({
	resolve: {
		alias: {
			"@/core": fileURLToPath(new URL("./packages/senly/src", import.meta.url)),
			"@/test-support": fileURLToPath(
				new URL("./packages/senly/tests/support", import.meta.url),
			),
			"@": fileURLToPath(new URL("./packages/schema/src", import.meta.url)),
		},
	},
	test: {
		globals: true,
		passWithNoTests: true,
		projects: [
			{
				test: {
					name: "root",
					exclude: [
						...configDefaults.exclude,
						"packages/svelte/**",
						"packages/vue/**",
					],
				},
			},
			...frameworkProjects,
		],
	},
});
