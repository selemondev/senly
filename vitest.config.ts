import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));

// Package test scripts reuse this config from their own directory; they only want their own tests,
// so the Svelte and Vue projects join only when vitest runs from the repo root.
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
		// The Svelte and Vue packages compile components with their framework's Vite plugin, so
		// they run as their own projects and the root project skips them.
		projects: [
			{
				extends: true,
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
