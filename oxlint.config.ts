import { defineConfig } from "oxlint";

import cli from "./packages/cli/package.json" with { type: "json" };

const cliDevOnly = Object.keys(cli.devDependencies).filter(
	(name) =>
		!Object.hasOwn(cli.dependencies, name) &&
		!Object.hasOwn(cli.peerDependencies, name),
);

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
		"packages/react/src/vendor/**",
		"packages/billing-core/src/vendor/**",
	],
	jsPlugins: [
		{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
		{ name: "senly", specifier: "./tools/oxlint/senly/index.ts" },
		"@shadcn/lint",
	],
	settings: {
		shadcn: {
			ui: "@senly/ui/react",
		},
	},
	rules: {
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
			files: ["packages/{senly,provider}/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
			rules: { "senly/optional-peer-import": "error" },
		},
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
			files: ["packages/cli/src/**/*.ts"],
			rules: {
				"senly/no-direct-terminal-detection": "error",
				"eslint/no-restricted-imports": [
					"error",
					{
						patterns: [
							{
								group: cliDevOnly.flatMap((name) => [name, `${name}/**`]),
								allowTypeImports: true,
								message:
									"Declare packages imported at runtime in the CLI dependencies.",
							},
						],
					},
				],
			},
		},
		{
			files: ["packages/cli/src/core/mode.ts"],
			rules: {
				"senly/no-direct-terminal-detection": "off",
			},
		},
		{
			files: ["packages/senly/src/**/*.ts"],
			rules: {
				"senly/no-direct-time-read": "error",
			},
		},
		{
			files: ["packages/senly/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}"],
			rules: {
				"senly/provider-import-boundary": "error",
				"senly/no-test-code-in-source": "error",
			},
		},
		{
			files: [
				"packages/react/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}",
				"packages/vue/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs,vue}",
				"packages/svelte/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs,svelte}",
				"packages/billing-core/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}",
				"packages/ui/src/**/*.{ts,tsx,mts,cts,js,mjs,cjs}",
			],
			rules: {
				"senly/no-core-in-client-entry": "error",
			},
		},
		{
			files: [
				"packages/senly/src/**/*.ts",
				"packages/shared/src/**/*.ts",
				"packages/errors/src/**/*.ts",
				"packages/studio/src/**/*.{ts,tsx}",
				"packages/studio/ui/src/**/*.{ts,tsx}",
			],
			rules: {
				"senly/currency-boundary": "error",
				"senly/provider-names": "error",
			},
		},
		{
			files: ["packages/email/src/**/*.ts"],
			rules: {
				"senly/provider-names": "error",
			},
		},
		{
			files: ["packages/senly/src/**/*.ts"],
			rules: {
				"eslint/no-restricted-properties": [
					"error",
					{
						object: "process",
						property: "env",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
					{
						object: "globalThis",
						property: "process",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
					{
						object: "global",
						property: "process",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
					{
						object: "self",
						property: "process",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
					{
						object: "Bun",
						property: "env",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
					{
						object: "Deno",
						property: "env",
						message:
							"Read environment variables through getEnvVar from @senly/std-env.",
					},
				],
				"eslint/no-restricted-imports": [
					"error",
					{
						paths: [
							{
								name: "node:process",
								importNames: ["env", "default"],
								message:
									"Read environment variables through getEnvVar from @senly/std-env.",
							},
							{
								name: "process",
								importNames: ["env", "default"],
								message:
									"Read environment variables through getEnvVar from @senly/std-env.",
							},
							{
								name: "@senly/std-env",
								importNames: ["env"],
								message:
									"Read environment variables through getEnvVar from @senly/std-env.",
							},
						],
						patterns: [
							{
								group: ["@dotenvx/**"],
								message:
									"The launcher decrypts dotenvx files; Senly source never imports @dotenvx.",
							},
						],
					},
				],
			},
		},
		{
			files: ["packages/std-env/src/**/*.ts"],
			rules: {
				"eslint/no-restricted-imports": [
					"error",
					{
						patterns: [
							{
								group: ["@dotenvx/**"],
								message:
									"The launcher decrypts dotenvx files; std-env never imports @dotenvx.",
							},
						],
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
				"senly/no-direct-time-read": "off",
				"eslint/no-restricted-imports": [
					"error",
					{
						paths: [
							{
								name: "node:test",
								message:
									"bun test registers zero tests from node:test files. Import describe/it/beforeAll/afterAll from vitest or bun:test.",
							},
						],
					},
				],
			},
		},
		{
			files: ["tools/oxlint/**/*.test.ts", "tools/unread-metadata/*.test.ts"],
			rules: {
				"eslint/no-restricted-imports": "off",
			},
		},
		{
			files: [
				"packages/shared/src/constants.ts",
				"packages/shared/tests/constants.test.ts",
				"packages/senly/src/api/routes/webhooks/index.ts",
				"packages/senly/src/db/adapters/internal/events.ts",
				"packages/senly/src/db/adapters/internal/null.ts",
				"packages/senly/src/db/adapters/internal/responses/delivery.ts",
				"packages/senly/src/db/get-tables.ts",
				"packages/senly/src/schema-registry/versions/*/tables/webhook-endpoints.ts",
				"packages/senly/src/schemas/versions/*/api/webHook.schema.ts",
				"packages/senly/tests/schemas/versions/*/api/webhook.schema.test.ts",
				"packages/senly/tests/api/routes/webhook-endpoints/event-shape.integration.test.ts",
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
