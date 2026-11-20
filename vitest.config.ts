import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));

const frameworkProjects =
	resolve(process.cwd()) === resolve(repoRoot)
		? [resolve(repoRoot, "packages/svelte"), resolve(repoRoot, "packages/vue")]
		: [];

const packedProjects =
	process.env.SENLY_PACKED === "1" &&
	resolve(process.cwd()) === resolve(repoRoot)
		? [
				{
					extends: true,
					test: {
						name: "packed",
						include: ["packages/senly/tests/packaging/packed-packages.test.ts"],
						testTimeout: 300_000,
						hookTimeout: 300_000,
					},
				},
			]
		: [];

export default defineConfig({
	resolve: {
		alias: {
			"@senly/billing-core/test-support": fileURLToPath(
				new URL(
					"./packages/billing-core/tests/support/wallet-simulation.ts",
					import.meta.url,
				),
			),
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
					setupFiles: [
						fileURLToPath(
							new URL(
								"./packages/senly/tests/support/load-bullmq.ts",
								import.meta.url,
							),
						),
						fileURLToPath(
							new URL(
								"./packages/senly/tests/support/case-invariants-hook.ts",
								import.meta.url,
							),
						),
					],
					exclude: [
						...configDefaults.exclude,
						"packages/svelte/**",
						"packages/vue/**",
						"**/packed-packages.test.ts",
					],
				},
			},
			...frameworkProjects,
			...packedProjects,
		],
	},
});
