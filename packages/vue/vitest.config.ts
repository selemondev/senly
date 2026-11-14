import vue from "@vitejs/plugin-vue";
import { defaultClientConditions } from "vite";
import { defineProject } from "vitest/config";

export default defineProject({
	plugins: [vue()],
	resolve: {
		conditions: ["dev-source", ...defaultClientConditions],
	},
	test: {
		name: "vue",
		environment: "happy-dom",
		include: ["tests/**/*.test.ts"],
		globals: true,
		testTimeout: 30_000,
	},
});
