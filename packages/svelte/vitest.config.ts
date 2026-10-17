import { fileURLToPath } from "node:url";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from "@testing-library/svelte/vite";
import { defaultClientConditions } from "vite";
import { defineProject } from "vitest/config";

export default defineProject({
	// The component plugin reads the root before the project root is applied, and it finds the
	// component libraries to compile from this package's dependencies.
	root: fileURLToPath(new URL(".", import.meta.url)),
	plugins: [svelte(), svelteTesting()],
	resolve: {
		conditions: ["dev-source", ...defaultClientConditions],
	},
	test: {
		name: "svelte",
		environment: "happy-dom",
		include: ["tests/**/*.test.ts"],
		globals: true,
	},
});
