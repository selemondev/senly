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
		// Migration state: the evidence-hygiene rules marked "warn" flag 2,359
		// sites across the codebase (1,222 unannotated assertions alone). They
		// are active and visible, but advisory until each category is
		// refactored; the rest enforce as errors today.
		//
		// Cleared: `no-shape-in-symbol-names`, which now errors. The webhook
		// event-shape contract is exempted per-file at the bottom of this file;
		// every other site was renamed for its domain role.
		//
		// In progress, `no-unknown-parameters`: 174 -> 124. Every caught
		// throwable now uses the rule's sanctioned `cause` name. What is left
		// is a long tail needing per-site judgement, and it includes two shapes
		// the rule cannot currently tell apart from slop: a boundary decoder
		// whose first statement is `schema.parse(param)` — which is exactly
		// what the message asks for — and a structural primitive whose contract
		// really is "any value" (deep clone, deep equal, stable hashing). Those
		// need either a rule that recognises them or a justified override, not
		// a fake type.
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
		{
			// `event_shape` is the wire field, the Postgres column and the
			// `webhook_event_shape` enum; `WebhookEventShape` is the exported
			// constant callers switch on. "Shape" is the domain word here — it
			// names which payload a subscriber receives (snapshot or thin), the
			// way Stripe's thin events do — so `no-shape-in-symbol-names` cannot
			// be satisfied without a breaking API change and a migration.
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
			],
			rules: {
				"anti-slop/no-shape-in-symbol-names": "off",
			},
		},
	],
});
