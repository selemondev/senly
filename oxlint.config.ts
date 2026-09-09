import { defineConfig } from "oxlint";

// Ported from the retired biome.json configuration, plus the vendored
// anti-slop plugin (tools/oxlint/anti-slop, from dmmulroy/anti-slop).
export default defineConfig({
	ignorePatterns: [
		"**/dist/**",
		"**/coverage/**",
		"**/build/**",
		"**/.next/**",
		"**/.svelte-kit/**",
		"**/.contentlayer/**",
		"**/.turbo/**",
		"**/.nuxt/**",
		"**/.source/**",
		"**/routeTree.gen.ts",
		"**/.cache/**",
		"**/.tsc/**",
		"**/playwright-report/**",
		"tools/oxlint/anti-slop/**",
	],
	jsPlugins: [
		{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
	],
	rules: {
		// anti-slop: reject low-evidence TypeScript patterns.
		//
		// Migration state: the evidence-hygiene rules marked "warn" flag
		// ~2,200 sites across the codebase (1,229 unannotated assertions
		// alone). They are active and visible, but advisory until each
		// category is refactored; the rest enforce as errors today.
		"anti-slop/no-array-filter-map": "error",
		"anti-slop/no-reduce-accumulator-copy": "error",
		"anti-slop/no-chained-type-assertions": "warn",
		"anti-slop/no-conditional-empty-object-spread": "warn",
		"anti-slop/no-known-value-widening": "warn",
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-object-parameters": "error",
		"anti-slop/no-reflect-apply": "error",
		"anti-slop/no-reflect-get": "error",
		"anti-slop/no-runtime-typeof": "warn",
		"anti-slop/no-shape-in-symbol-names": "warn",
		"anti-slop/no-unknown-parameters": "warn",
		"anti-slop/no-unknown-returns": "warn",
		"anti-slop/no-unknown-type-aliases": "error",
		"anti-slop/no-unsafe-dictionary-type": "warn",
		"anti-slop/no-widen-then-assert": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "warn",

		// Ported biome style rules.
		"typescript/consistent-type-imports": [
			"error",
			{ fixStyle: "separate-type-imports" },
		],
		"unicorn/prefer-node-protocol": "error",
		"eslint/prefer-const": "error",

		// Ported biome suspicious rules.
		"eslint/no-dupe-keys": "error",
		"typescript/ban-ts-comment": "error",
		"eslint/no-debugger": "error",

		// Ported biome performance/complexity rules.
		"unicorn/no-...": undefined,
		"unicorn/prefer-date-now": "error",
		"unicorn/no-useless-switch-case": "error",
		"typescript/no-unnecessary-type-constraint": "error",

		// Ported biome correctness rules.
		"typescript/no-unused-vars": "warn",
	},
	overrides: [
		{
			// The Buffer restriction applies to shipped source, not tests.
			files: ["packages/**/src/**/*.ts", "packages/**/src/**/*.tsx"],
			plugins: ["eslint", "typescript"],
			rules: {
				"eslint/no-restricted-globals": [
					"error",
					{
						Buffer: "Buffer is deprecated. Use `Uint8Array` instead.",
					},
				],
				"typescript/no-restricted-types": [
					"error",
					{
						types: {
							Buffer: {
								message: "Buffer is deprecated. Use `Uint8Array` instead.",
							},
						},
					},
				],
			},
		},
		{
			files: [
				"**/*.test.ts",
				"**/*.test.tsx",
				"**/*.spec.ts",
				"**/tests/**",
				"**/__tests__/**",
			],
			rules: {
				"eslint/no-restricted-globals": "off",
				"typescript/no-restricted-types": "off",
				"typescript/no-unused-vars": "off",
			},
		},
	],
});
