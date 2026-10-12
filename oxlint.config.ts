import { defineConfig } from "oxlint";

// anti-slop is vendored from dmmulroy/anti-slop; local changes are listed in tools/oxlint/anti-slop/LOCAL-PATCHES.md.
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
		// Vendored upstream number-flow source; kept close to upstream.
		"packages/react/src/vendor/**",
		"packages/billing-core/src/vendor/**",
	],
	jsPlugins: [
		{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
		{ name: "senly", specifier: "./tools/oxlint/senly/index.ts" },
		// Registered only; no shadcn/* rules are enabled.
		"@shadcn/lint",
	],
	// Lets shadcn/* rules recognize @senly/ui imports; it enables no rule by itself.
	settings: {
		shadcn: {
			ui: "@senly/ui",
		},
	},
	rules: {
		// Rules set to "warn" still have too many existing findings to enforce as errors.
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
		"anti-slop/no-shape-in-symbol-names": "error",
		"anti-slop/no-unknown-parameters": "warn",
		"anti-slop/no-unknown-returns": "warn",
		"anti-slop/no-unknown-type-aliases": "error",
		"anti-slop/no-unsafe-dictionary-type": "warn",
		"anti-slop/no-widen-then-assert": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "warn",

		"typescript/consistent-type-imports": [
			"error",
			{ fixStyle: "separate-type-imports" },
		],
		"unicorn/prefer-node-protocol": "error",
		"eslint/prefer-const": "error",

		"eslint/no-dupe-keys": "error",
		"typescript/ban-ts-comment": "error",
		"eslint/no-debugger": "error",

		"unicorn/no-...": undefined,
		"unicorn/prefer-date-now": "error",
		"unicorn/no-useless-switch-case": "error",
		"typescript/no-unnecessary-type-constraint": "error",

		"typescript/no-unused-vars": "warn",
	},
	overrides: [
		{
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
			// Test clocks only move time that is read through context/clock.
			files: ["packages/senly/src/**/*.ts"],
			rules: {
				"senly/no-direct-time-read": "error",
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
				"senly/no-direct-time-read": "off",
				"eslint/no-restricted-imports": [
					"error",
					{
						paths: [
							{
								name: "node:test",
								message:
									"CI runs vitest, which registers zero tests from node:test files. Import describe/it/beforeAll/afterAll from vitest.",
							},
						],
					},
				],
			},
		},
		{
			// "Shape" is the domain word for webhook event_shape (wire field, column, enum);
			// renaming it would break the API and need a migration.
			files: [
				"packages/shared/src/constants.ts",
				"packages/shared/tests/constants.test.ts",
				"packages/senly/src/api/routes/webhooks/index.ts",
				"packages/senly/src/db/adapters/internal-adapter.ts",
				"packages/senly/src/db/get-tables.ts",
				"packages/senly/src/schema-registry/versions/*/tables/webhook-endpoints.ts",
				"packages/senly/src/schemas/versions/*/api/webHook.schema.ts",
				"packages/senly/tests/schemas/versions/*/api/webhook.schema.test.ts",
				"apps/studio-fixture/src/seed.ts",
				"packages/studio/src/lanes/domain/contract.ts",
				"packages/studio/src/lanes/domain/read.ts",
			],
			rules: {
				"anti-slop/no-shape-in-symbol-names": "off",
			},
		},
	],
});
