import { fileURLToPath } from "node:url";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { defaultClientConditions } from "vite";
import { defineProject } from "vitest/config";

export default defineProject({
	root: fileURLToPath(new URL(".", import.meta.url)),
	plugins: [svelte(), svelteTesting()],
	resolve: {
		conditions: ["dev-source", ...defaultClientConditions],
		alias: {
			"@senly/billing-core/test-support": fileURLToPath(
				new URL(
					"../billing-core/tests/support/wallet-simulation.ts",
					import.meta.url,
				),
			),
		},
	},
	test: {
		name: "svelte",
		environment: "happy-dom",
		include: ["tests/**/*.test.ts"],
		globals: true,
		testTimeout: 30_000,
	},
});
